'use strict';

/**
 * Perímetro da máquina dos gates (correção 11 da Entrega 1, revalidação 10).
 *
 * Revalidação 10: um comentário em scripts/lib/identity.js passou no G7 (v18) e um
 * CMD trocado no Dockerfile subiu a imagem com commit "unknown" (v19b, 634ab4c). O G7
 * só olhava a configuração; scripts, testes, contratos, políticas e workflows ficavam
 * fora. Lição: a máquina dos gates faz parte do perímetro.
 *
 * LISTA BRANCA INVERTIDA: todo arquivo da árvore do commit é APP LIVRE (FREE_FILES,
 * lista explícita e curta) ou MÁQUINA PROTEGIDA (todo o resto, inclusive qualquer
 * arquivo novo fora da lista livre). package.json e package-lock.json são parciais:
 * só os campos de FREE_JSON_FIELDS são livres; o resto do JSON entra no digest.
 *
 * Âncora fora do diff: gates.lock (no repo) lista o sha256 de cada arquivo protegido
 * e um digest total; o digest esperado fica na variável de repositório
 * GATES_LOCK_DIGEST, que só o dono grava. O G7 (e o release antes do promote)
 * recalcula o digest da árvore do commit e exige igualdade com gates.lock E com a
 * variável. gates.lock fica fora do próprio digest.
 *
 * Correção 13: GATES_LOCK_DIGEST é SEMPRE o digest da main. O de um PR de perímetro já
 * aprovado fica em GATES_LOCK_APPROVED (também só o dono grava) até o merge.
 * Correção 14: GATES_LOCK_APPROVED = "<digest>@<número do PR>" e só vale NESSE PR. Um valor
 * esquecido não aprova outro PR (ex.: um que reverta scripts/lib/identity.js), e o release da
 * main só aceita GATES_LOCK_DIGEST: depois do merge ele para até o dono mover o valor.
 */

const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const LOCK_FILE = 'gates.lock';
const VAR_NAME = 'GATES_LOCK_DIGEST';
const APPROVED_NAME = 'GATES_LOCK_APPROVED';
const APPROVED_RE = /^(sha256:[0-9a-f]{64})@([1-9][0-9]*)$/;

// APP LIVRE: só o comportamento HTTP do app (o handler e as métricas) e documentação
// humana. A guarda de identidade (src/identity.js), createApp (src/app.js) e o
// entrypoint (src/server.js) são máquina protegida.
const FREE_FILES = new Set([
  'src/handler.js',
  'src/metrics.js',
  'README.md',
  'docs/gates.md',
  'docs/evidence-schema.md',
  'docs/learning-data.md',
]);

// arquivos parciais: só estes caminhos JSON são livres (versão e descrição do app)
const FREE_JSON_FIELDS = {
  'package.json': [['version'], ['description']],
  'package-lock.json': [['version'], ['packages', '', 'version']],
};

const REGULAR = new Set(['100644', '100755']);
const sha256 = (buf) => `sha256:${crypto.createHash('sha256').update(buf).digest('hex')}`;

function git(args, cwd) {
  return execFileSync('git', args, { cwd, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** Entradas da árvore do commit (sem recursão em submódulo: aparece como "commit"). */
function treeEntries(commit = 'HEAD', cwd) {
  return git(['ls-tree', '-r', '-z', '--full-tree', commit], cwd)
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf('\t');
      const [mode, type, oid] = line.slice(0, tab).split(' ');
      return { mode, type, oid, path: line.slice(tab + 1) };
    });
}

/** 'lock' | 'free' | 'partial' | 'protected' (o padrão é protegido). */
function classify(file) {
  if (file === LOCK_FILE) return 'lock';
  if (FREE_FILES.has(file)) return 'free';
  if (Object.hasOwn(FREE_JSON_FIELDS, file)) return 'partial';
  return 'protected';
}

function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

/** JSON sem os campos livres, serializado de forma canônica (o que entra no digest). */
function stripFreeFields(file, text) {
  const obj = JSON.parse(text);
  for (const p of FREE_JSON_FIELDS[file]) {
    let o = obj;
    for (const k of p.slice(0, -1)) o = o && typeof o === 'object' ? o[k] : undefined;
    if (o && typeof o === 'object') delete o[p[p.length - 1]];
  }
  return canonicalJson(obj);
}

/**
 * Hash de cada arquivo protegido da árvore do commit e o digest total.
 * Arquivo livre que não for blob regular (link, submódulo) volta a ser protegido.
 * Arquivo parcial com JSON inválido entra inteiro (bytes crus).
 */
function computeLock(commit = 'HEAD', cwd) {
  const files = {};
  for (const e of treeEntries(commit, cwd)) {
    const cls = classify(e.path);
    if (cls === 'lock') continue;
    if (cls === 'free' && e.type === 'blob' && REGULAR.has(e.mode)) continue;
    if (e.type !== 'blob') {
      files[e.path] = `${e.mode} ${e.type}:${e.oid}`;
      continue;
    }
    const buf = git(['cat-file', 'blob', e.oid], cwd);
    let hash = sha256(buf);
    if (cls === 'partial' && REGULAR.has(e.mode)) {
      try {
        hash = `${sha256(stripFreeFields(e.path, buf.toString('utf8')))}+json`;
      } catch {
        // JSON inválido: os bytes crus (qualquer mudança reprova)
      }
    }
    files[e.path] = `${e.mode} ${hash}`;
  }
  const lines = Object.keys(files).sort().map((p) => `${files[p]} ${p}\n`).join('');
  return { digest: sha256(lines), files: Object.fromEntries(Object.keys(files).sort().map((p) => [p, files[p]])) };
}

function lockText(lock) {
  return JSON.stringify({
    _comment: `Perímetro da máquina dos gates (correção 11, docs/gates.md). Gerado por: node scripts/gates-lock.js write. O digest precisa ser igual à variável de repositório ${VAR_NAME}, que é sempre o digest da main, ou, só no PR aprovado, ao digest de ${APPROVED_NAME} (<digest>@<número do PR>); só o dono grava as duas, depois de revisar a mudança na máquina. Nenhum bot grava as variáveis.`,
    digest: lock.digest,
    files: lock.files,
  }, null, 2) + '\n';
}

/** "<digest>@<número do PR>" -> { digest, pr }; qualquer outro formato = null */
function parseApproved(value) {
  const m = APPROVED_RE.exec(value || '');
  return m && { digest: m[1], pr: Number(m[2]) };
}

/** Por que GATES_LOCK_APPROVED não aprova esta árvore aqui, e o que o dono faz. */
function approvedHelp(digest, approved, pr) {
  const a = parseApproved(approved);
  if (!pr) {
    if (!a || a.digest !== digest) return null;
    return `a árvore é a do PR #${a.pr}, aprovada em ${APPROVED_NAME}, mas fora do PR só vale ${VAR_NAME}. Se o PR #${a.pr} já entrou na main, o dono roda, nesta ordem: (1) gh variable set ${VAR_NAME} --body ${digest} (2) gh variable delete ${APPROVED_NAME} (3) gh run rerun ${process.env.GITHUB_RUN_ID || '<run>'} --failed`;
  }
  const set = `o dono, depois de revisar o PR #${pr}, roda: gh variable set ${APPROVED_NAME} --body ${digest}@${pr}`;
  if (!approved) return `${APPROVED_NAME} vazia: ${set}`;
  if (!a) return `${APPROVED_NAME} = ${approved} recusada: o formato é <digest>@<número do PR>; ${set}`;
  if (a.digest !== digest) return `${APPROVED_NAME} aprova outro digest (${a.digest}, PR #${a.pr}); ${set}`;
  return `${APPROVED_NAME} aprova este digest só no PR #${a.pr}, e este é o PR #${pr}: recusada; ${set}`;
}

/**
 * Confere o perímetro: árvore do commit x gates.lock x variável do dono.
 * lockRaw: conteúdo de gates.lock NA ÁRVORE DO COMMIT (null = ausente).
 * expected: valor da variável GATES_LOCK_DIGEST (vazio = não configurada).
 * approved: valor de GATES_LOCK_APPROVED (vazio = nenhum PR de perímetro aprovado).
 * pr: número do PR conferido (do evento do GitHub); sem ele (release da main) approved nunca aprova.
 */
function check({ commit = 'HEAD', cwd, lockRaw, expected, approved = '', pr = null } = {}) {
  const errors = [];
  const actual = computeLock(commit, cwd);
  let lock = null;
  if (lockRaw === null || lockRaw === undefined) errors.push(`${LOCK_FILE} ausente na árvore do commit (gere com node scripts/gates-lock.js write)`);
  else {
    try {
      lock = JSON.parse(lockRaw);
    } catch (err) {
      errors.push(`${LOCK_FILE}: JSON inválido (${err.message})`);
    }
  }
  if (lock) {
    const want = lock.files && typeof lock.files === 'object' ? lock.files : {};
    for (const p of Object.keys(actual.files)) {
      if (!Object.hasOwn(want, p)) errors.push(`máquina protegida: ${p} não está em ${LOCK_FILE} (arquivo novo fora da lista livre: ${actual.files[p]})`);
      else if (want[p] !== actual.files[p]) errors.push(`máquina protegida: ${p} mudou (${LOCK_FILE} ${want[p]}, árvore ${actual.files[p]})`);
    }
    for (const p of Object.keys(want)) if (!Object.hasOwn(actual.files, p)) errors.push(`máquina protegida: ${p} está em ${LOCK_FILE} e sumiu da árvore`);
    if (lock.digest !== actual.digest) errors.push(`${LOCK_FILE}: digest ${JSON.stringify(lock.digest)} diferente do recalculado ${actual.digest}`);
  }
  if (!expected) errors.push(`variável de repositório ${VAR_NAME} não configurada (só o dono grava, depois de revisar): o digest da árvore é ${actual.digest}`);
  const ok = parseApproved(approved);
  const matched = [];
  if (expected === actual.digest) matched.push(VAR_NAME);
  if (ok && pr && ok.digest === actual.digest && ok.pr === Number(pr)) matched.push(APPROVED_NAME);
  if (expected && matched.length === 0) {
    errors.push(`${VAR_NAME} = ${expected} diferente do digest da árvore protegida ${actual.digest} (mudança na máquina sem aprovação do dono)`);
    if (lock && lock.digest === actual.digest) errors.push(`${LOCK_FILE} atualizado no commit (${lock.digest}) mas ${VAR_NAME} não`);
    const help = approvedHelp(actual.digest, approved, pr);
    if (help) errors.push(help);
  }
  return { ok: errors.length === 0, digest: actual.digest, matched, protected: Object.keys(actual.files).length, errors };
}

function gateResult(r) {
  return {
    status: r.ok ? 'pass' : 'fail',
    value: r.errors.length,
    display: r.ok ? `perímetro ok: ${r.protected} arquivos da máquina = ${LOCK_FILE} = ${r.matched.join(' = ')} (${r.digest.slice(0, 19)}…)` : `perímetro violado: ${r.errors.length} problema(s)`,
    errors: r.errors,
  };
}

/** gates.lock lido da árvore do commit (não do disco). */
function readLockAt(commit = 'HEAD', cwd) {
  try {
    return git(['show', `${commit}:${LOCK_FILE}`], cwd).toString('utf8');
  } catch {
    return null;
  }
}

module.exports = { LOCK_FILE, VAR_NAME, APPROVED_NAME, parseApproved, FREE_FILES, FREE_JSON_FIELDS, classify, stripFreeFields, treeEntries, computeLock, lockText, check, gateResult, readLockAt };
