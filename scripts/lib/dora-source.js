'use strict';

/**
 * Fonte do DORA (correções 13 e 14 da Entrega 1, revalidações 12 e 13).
 *
 * A lista de deploys são as promoções assinadas de env/sandbox (lib/promotions.js). O desfecho,
 * a medição e os horários de cada uma vêm do artefato gates-report-deploy do run que o
 * promotion.json assinado cita, que só o próprio run escreve: precisa ser o release.yml da main
 * no source_commit da promoção, e os bytes baixados precisam ter o digest que a API declara.
 * Um run avulso do e2e-cluster (canary, incident) não é citado por promoção nenhuma e não conta,
 * e a API de Deployments não é lida. O learning-data é CACHE: diferente da fonte = erro com a
 * entrada que divergiu. Os deploys de teste (simulated) vêm de policy/data/dora-simulated.json,
 * no perímetro da main (só entra com o ok do dono).
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { reconcile } = require('./learning');

const ARTIFACT = 'gates-report-deploy';
const WORKFLOW = '.github/workflows/release.yml';
const MARKS_FILE = 'policy/data/dora-simulated.json';
const DAY = 86400000;

/** motivo para não confiar no run citado pela promoção, ou null */
function untrusted(run, promotion, repo) {
  const head = run.head_repository && run.head_repository.full_name;
  if (!head || head.toLowerCase() !== repo.toLowerCase()) return `veio do repositório ${head}`;
  if (run.path !== WORKFLOW) return `é do workflow ${run.path}`;
  if (run.event !== 'push') return `veio do evento ${run.event}`;
  if (run.head_branch !== 'main') return `rodou no branch ${run.head_branch}, não na main`;
  if (run.head_sha !== promotion.source_commit) return `rodou no commit ${run.head_sha}, não no source_commit ${promotion.source_commit}`;
  return null;
}

/** JSON de um arquivo do zip, ou null se o arquivo não existe nele */
function zipJson(buf, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-'));
  try {
    const file = path.join(dir, 'a.zip');
    fs.writeFileSync(file, buf);
    const r = spawnSync('unzip', ['-p', file, name], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r.error) throw r.error;
    if (r.status === 11) return null; // nome não encontrado
    if (r.status !== 0) throw new Error(`unzip ${name}: ${(r.stderr || '').trim()}`);
    return JSON.parse(r.stdout);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** desfecho declarado: uma linha inconsistent guarda o original em reported_status */
const declared = (r) => (r.status === 'inconsistent' ? r.reported_status : r.status);

/** o registro do deploy num artefato: deploy.json ou, nos anteriores à correção 13, G9.json */
function deployOf(buf) {
  const d = zipJson(buf, 'deploy.json');
  if (d) {
    return { run_id: d.run_id, run_attempt: d.run_attempt, deploy_commit: d.deploy_commit, source_commit: d.source_commit, deployment_id: d.deployment_id ?? null, status: declared(d), measured_value: d.measured_value ?? null, started_at: d.started_at || d.date, finished_at: d.date, aborted_at: d.aborted_at || null, restored_at: d.restored_at || null };
  }
  const g = zipJson(buf, 'G9.json');
  if (!g) return null;
  const c = g.context || {};
  return { run_id: c.run_id, run_attempt: c.run_attempt, deploy_commit: c.deploy_commit, source_commit: c.source_commit, deployment_id: null, status: ['pass', 'warn'].includes(g.status) ? 'success' : 'rollback', measured_value: g.measured ? g.measured.value : null, started_at: g.started_at, finished_at: g.finished_at, aborted_at: null, restored_at: null };
}

/**
 * Lê o deploy de uma promoção assinada. run: o run que ela cita; artifacts: os
 * gates-report-deploy dele. Devolve { ...promoção, status, measured_value, horários, verified,
 * attempts } ou, sem desfecho medido, { ...promoção, status: null, reason }. Lança dizendo a
 * promoção se a fonte não for confiável.
 *
 * Uma promoção é UM deploy. Com mais de uma tentativa do e2e no run, a que falhou vale: um
 * re-run verde não apaga o rollback.
 */
async function readSource(promotion, { repo, run, artifacts, download, windowDays, now = new Date() }) {
  const fail = (msg) => { throw new Error(`promoção ${promotion.commit.slice(0, 12)} (run ${promotion.run_id}): ${msg}`); };
  if (!run || run.id !== promotion.run_id) fail('run não encontrado na API');
  const why = untrusted(run, promotion, repo);
  if (why) fail(`o run ${why}`);
  const base = { ...promotion, deployment_id: null, measured_value: null, started_at: promotion.committed_at, finished_at: run.updated_at, aborted_at: null, restored_at: null, attempts: [] };
  const green = run.status === 'completed' && run.conclusion === 'success';

  const live = artifacts.filter((a) => !a.expired);
  if (live.length < artifacts.length) {
    if (Date.parse(promotion.committed_at) >= now.getTime() - windowDays * DAY) fail(`artefato ${ARTIFACT} expirado dentro da janela do DORA`);
    if (live.length === 0) return { ...base, status: green ? 'success' : 'rollback', finished_at: promotion.committed_at, verified: false };
  }

  const attempts = [];
  for (const a of live) {
    const buf = await download(a);
    const got = `sha256:${crypto.createHash('sha256').update(buf).digest('hex')}`;
    if (got !== a.digest) fail(`artefato ${a.id} com digest ${got}, a API declara ${a.digest}`);
    const d = deployOf(buf);
    if (!d) continue; // o e2e parou antes de medir (ex.: o cluster não subiu)
    if (Number(d.run_id) !== promotion.run_id) fail(`o artefato ${a.id} diz que é do run ${d.run_id}`);
    if (d.deploy_commit !== promotion.commit) continue; // re-run completo: outra promoção do mesmo run
    if (d.source_commit !== promotion.source_commit) fail(`o artefato ${a.id} diz source_commit ${d.source_commit}`);
    for (const k of ['started_at', 'finished_at']) if (!Number.isFinite(Date.parse(d[k]))) fail(`o artefato ${a.id} não tem ${k}`);
    attempts.push(d);
  }
  if (attempts.length === 0) {
    // até a correção 13 o primeiro deploy (sem canary, sem G9) não publicava artefato
    if (green && artifacts.length === 0 && promotion.first) return { ...base, status: 'success', verified: true };
    if (green) fail(`sem registro deste deploy no artefato ${ARTIFACT}`);
    return { ...base, status: null, reason: run.status === 'completed' ? `o run terminou em ${run.conclusion} sem medir o deploy` : 'run em andamento' };
  }
  attempts.sort((x, y) => x.run_attempt - y.run_attempt);
  const pick = attempts.find((x) => x.status !== 'success') || attempts[0];
  const { deployment_id, status, measured_value, started_at, finished_at, aborted_at, restored_at } = pick;
  return { ...base, deployment_id, status, measured_value, started_at, finished_at, aborted_at, restored_at, attempts, verified: true };
}

/** Deploys de teste aprovados pelo dono: Map deployment_id -> entrada de policy/data/dora-simulated.json. */
function parseMarks(text) {
  const list = JSON.parse(text).dora_simulated;
  if (!Array.isArray(list)) throw new Error(`${MARKS_FILE}: dora_simulated ausente`);
  const marks = new Map();
  for (const m of list) {
    for (const k of ['deployment_id', 'run_id']) if (!Number.isInteger(m[k])) throw new Error(`${MARKS_FILE}: ${k} inválido em ${JSON.stringify(m)}`);
    if (!/^[0-9a-f]{40}$/.test(m.source_commit || '')) throw new Error(`${MARKS_FILE}: source_commit inválido em ${JSON.stringify(m)}`);
    if (typeof m.note !== 'string' || !m.note) throw new Error(`${MARKS_FILE}: note obrigatória em ${JSON.stringify(m)}`);
    if (marks.has(m.deployment_id)) throw new Error(`${MARKS_FILE}: deployment ${m.deployment_id} repetido`);
    marks.set(m.deployment_id, m);
  }
  return marks;
}

/**
 * Confere o cache (linhas kind=deploy do learning-data) contra a fonte. simulated: toda linha
 * contra marks (parseMarks). Medição, desfecho e run: as linhas dos runs que as promoções
 * citam. Linhas de outros runs (e2e avulso, promoções de chave revogada) não entram em conta
 * nenhuma. Devolve as divergências.
 */
function compareLearning(deploys, records, marks) {
  const errors = [];
  const rows = records.filter((r) => r.kind === 'deploy');
  for (const [id, m] of marks) {
    const mine = rows.filter((r) => Number(r.deployment_id) === id);
    if (!mine.length) errors.push(`deployment ${id} (run ${m.run_id}): está em ${MARKS_FILE} e não está no learning-data`);
    for (const r of mine) if (r.run_id !== m.run_id) errors.push(`deployment ${id} (run ${r.run_id}): run_id ${m.run_id} em ${MARKS_FILE}`);
  }
  const cited = new Set(deploys.map((d) => d.run_id));
  const byCommit = new Map(deploys.map((d) => [d.commit, d]));
  const seen = new Set();
  for (const r of rows) {
    const simulated = r.simulated ?? false;
    const marked = marks.has(Number(r.deployment_id));
    if (simulated !== marked) errors.push(`deployment ${r.deployment_id} (run ${r.run_id}): simulated ${JSON.stringify(simulated)} no learning-data, ${marked} na fonte (${MARKS_FILE})`);
    if (!cited.has(r.run_id)) continue;
    const d = byCommit.get(r.deploy_commit);
    const where = `run ${r.run_id}, tentativa ${r.run_attempt}`;
    if (!d || d.run_id !== r.run_id) {
      errors.push(`${where}: deploy_commit ${r.deploy_commit} no learning-data não é promoção assinada desse run`);
      continue;
    }
    if (d.verified === false) continue;
    const source = d.attempts.length ? d.attempts.find((x) => x.run_attempt === r.run_attempt) : d.status && d;
    if (!source) {
      errors.push(`promoção ${d.commit.slice(0, 12)} (${where}): está no learning-data e não na fonte`);
      continue;
    }
    seen.add(`${d.commit}/${d.attempts.length ? r.run_attempt : ''}`);
    const cache = { status: declared(r), measured_value: r.measured_value ?? null };
    for (const k of Object.keys(cache)) {
      if (cache[k] !== source[k]) errors.push(`promoção ${d.commit.slice(0, 12)} (${where}): ${k} ${cache[k]} no learning-data, ${source[k]} na fonte`);
    }
  }
  for (const d of deploys) {
    if (!d.status || d.verified === false) continue;
    for (const n of d.attempts.length ? d.attempts.map((x) => x.run_attempt) : ['']) {
      if (!seen.has(`${d.commit}/${n}`)) errors.push(`promoção ${d.commit.slice(0, 12)} (run ${d.run_id}${n && `, tentativa ${n}`}): ausente no learning-data`);
    }
  }
  return errors;
}

/** Deploy success com medição (da fonte) acima do limite do G9 conta como falha. */
function applyLimit(deploys, { maxErrorRate } = {}) {
  return deploys.map((d) => {
    const r = reconcile({ kind: 'deploy', gate: 'G9', status: d.status, measured_value: d.measured_value }, { maxErrorRate });
    return r.status === 'inconsistent' ? { ...d, inconsistent: true, inconsistency: r.inconsistency } : d;
  });
}

module.exports = { ARTIFACT, MARKS_FILE, parseMarks, readSource, compareLearning, applyLimit };
