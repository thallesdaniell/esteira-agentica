'use strict';

/**
 * Renderização ÚNICA do pacote que vai ao cluster (correção 4 da Entrega 1).
 *
 * Revalidação 3 do QA: deploy/Kustomization (sem extensão) passou pelo G7
 * (conftest/kubeconform só leem .yaml/.yml/.json/.jsonnet) e pelo G10 (só *.yaml
 * do topo), e o Argo CD, que lia o diretório inteiro com detecção automática,
 * aplicou o kustomize com um patch que neutralizou o G9 (release 50448944282,
 * incidente 50450203619). Três leitores, três leituras de deploy/.
 *
 * Agora há UMA leitura: a árvore do git do commit (git ls-tree -r), filtrada pela
 * lista branca de nomes (policy/data/g9.json tree_whitelist). O pacote é
 * deploy/<os 4 manifestos>, byte a byte como estão no commit, que é a forma que o
 * Argo CD aplica (Application com source.directory, recurse false e include com
 * os mesmos 4 nomes). O G7 valida esse pacote, o G10 aplica esse pacote no kind e
 * o promote grava esse pacote em env/sandbox; os três imprimem o mesmo checksum.
 *
 * Checksum do pacote (independe de tar, de data e de permissão; reproduzível em shell):
 *   (cd deploy && sha256sum analysis-template.yaml loadgen.yaml rollout.yaml services.yaml) | sha256sum
 * = sha256 das linhas "<sha256 do arquivo>  <nome>\n" em ordem de nome.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const DATA_FILE = 'policy/data/g9.json';
const PACKAGE_DIR = 'deploy';
// loadgen/: fonte da imagem do medidor externo do G9 (correção 5); lista branca de nomes e checksum
const LOADGEN_DIR = 'loadgen';
const TREE_DIRS = ['deploy', 'argocd', 'cluster', LOADGEN_DIR];
const REGULAR_MODE = '100644';

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** tree_whitelist de policy/data/g9.json, sem o _comment: { deploy: [...], argocd: [...], cluster: [...] } */
function loadWhitelist(g9) {
  const wl = (g9 && g9.tree_whitelist) || {};
  const out = {};
  for (const [dir, files] of Object.entries(wl)) if (Array.isArray(files)) out[dir] = [...files];
  return out;
}

/** Saída de `git ls-tree -r -z`: "<modo> <tipo> <objeto>\t<caminho>\0" */
function parseLsTree(text) {
  return String(text)
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf('\t');
      const [mode, type, object] = line.slice(0, tab).split(' ');
      return { mode, type, object, path: line.slice(tab + 1) };
    });
}

/**
 * Mesma regra de policy/tree/tree.rego (o G7 usa a política; o render e o promote
 * usam esta função para falhar fechado mesmo sem o conftest).
 */
function checkTree(entries, wl) {
  const errors = [];
  const allowed = new Set(Object.entries(wl).flatMap(([d, files]) => files.map((f) => `${d}/${f}`)));
  if (allowed.size === 0) errors.push('lista branca de nomes ausente (policy/data/g9.json tree_whitelist)');
  for (const e of entries) {
    const top = e.path.split('/')[0];
    if (!allowed.has(e.path)) errors.push(`${e.path}: arquivo fora da lista branca; ${top}/ só pode ter ${JSON.stringify(wl[top] || [])}`);
    else if (e.type !== 'blob' || e.mode !== REGULAR_MODE) errors.push(`${e.path}: modo ${e.mode} (${e.type}); só arquivo comum (${REGULAR_MODE})`);
  }
  for (const p of allowed) {
    const n = entries.filter((e) => e.path === p).length;
    if (n !== 1) errors.push(`${p}: ausente na árvore do commit`);
  }
  return errors;
}

/** files: [{ name, content }] (nome relativo a deploy/). */
function packageChecksum(files) {
  const lines = [...files]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((f) => `${sha256(f.content)}  ${f.name}\n`)
    .join('');
  return `sha256:${sha256(lines)}`;
}

function git(cwd, args, { encoding = 'utf8' } = {}) {
  const r = spawnSync('git', args, { cwd, encoding, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${String(r.stderr || r.error || '').trim()}`);
  return r.stdout;
}

/**
 * Renderiza a partir da árvore do git de `commit` em outDir:
 *   outDir/tree.json      entrada da política de nomes (policy/tree, conftest --namespace tree)
 *   outDir/deploy/*       o PACOTE (só os nomes da lista branca, bytes do commit)
 *   outDir/argocd/*, outDir/cluster/*  (só os nomes da lista branca, para o G7)
 *   outDir/package.json   { commit, sha256, files }
 */
function renderCommit({ commit = 'HEAD', outDir, cwd = process.cwd(), wl }) {
  if (!outDir) throw new Error('outDir obrigatório');
  const abs = path.resolve(cwd, outDir);
  if (abs === path.resolve(cwd) || fs.existsSync(path.join(abs, '.git'))) throw new Error(`outDir inválido: ${outDir}`);
  const whitelist = wl || loadWhitelist(JSON.parse(fs.readFileSync(path.join(cwd, DATA_FILE), 'utf8')).g9);
  const resolved = git(cwd, ['rev-parse', '--verify', `${commit}^{commit}`]).trim();
  const entries = parseLsTree(git(cwd, ['ls-tree', '-r', '-z', '--full-tree', resolved, '--', ...TREE_DIRS]));
  const errors = checkTree(entries, whitelist);

  fs.rmSync(abs, { recursive: true, force: true });
  fs.mkdirSync(abs, { recursive: true });
  fs.writeFileSync(path.join(abs, 'tree.json'), JSON.stringify({ commit: resolved, entries: entries.map(({ mode, type, path: p }) => ({ mode, type, path: p })) }, null, 2) + '\n');

  const allowed = new Set(Object.entries(whitelist).flatMap(([d, files]) => files.map((f) => `${d}/${f}`)));
  const pkg = [];
  const loadgen = [];
  for (const e of entries) {
    if (!allowed.has(e.path) || e.type !== 'blob' || e.mode !== REGULAR_MODE) continue;
    const content = git(cwd, ['cat-file', 'blob', e.object], { encoding: 'buffer' });
    const dest = path.join(abs, e.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content);
    if (e.path.startsWith(`${PACKAGE_DIR}/`)) pkg.push({ name: e.path.slice(PACKAGE_DIR.length + 1), content });
    if (e.path.startsWith(`${LOADGEN_DIR}/`)) loadgen.push({ name: e.path.slice(LOADGEN_DIR.length + 1), content });
  }
  const result = {
    commit: resolved,
    sha256: packageChecksum(pkg),
    files: pkg.map((f) => ({ path: `${PACKAGE_DIR}/${f.name}`, sha256: sha256(f.content) })).sort((a, b) => (a.path < b.path ? -1 : 1)),
    // checksum da fonte do loadgen no commit (mesma fórmula; o G7 compara com policy/data/g9.json loadgen.source_sha256)
    loadgen_source_sha256: loadgen.length ? packageChecksum(loadgen) : null,
    errors,
  };
  fs.writeFileSync(path.join(abs, 'package.json'), JSON.stringify(result, null, 2) + '\n');
  return result;
}

/** Arquivos de deploy/, argocd/ ou cluster/ com mudança não commitada (o G7 valida o commit). */
function dirtyPaths(cwd = process.cwd()) {
  const r = spawnSync('git', ['status', '--porcelain', '--', ...TREE_DIRS], { cwd, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split('\n').filter(Boolean) : [];
}

/** Linha de log padrão (G7, G10 e promote imprimem a mesma). */
function describe(result) {
  return `pacote ${result.sha256} (commit ${result.commit.slice(0, 12)}; ${result.files.map((f) => f.path).join(', ')})`;
}

module.exports = { DATA_FILE, PACKAGE_DIR, LOADGEN_DIR, TREE_DIRS, loadWhitelist, parseLsTree, checkTree, packageChecksum, renderCommit, dirtyPaths, describe };
