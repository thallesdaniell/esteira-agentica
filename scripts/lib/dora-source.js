'use strict';

/**
 * Fonte do DORA (correção 13 da Entrega 1, revalidação 12).
 *
 * O branch learning-data aceita fast-forward de qualquer um com escrita: um commit que
 * mude um campo dele mudava a métrica. Agora ele é CACHE. A medição e o desfecho de cada
 * deploy vêm do artefato gates-report-deploy do run que fez o deploy, que só o próprio run
 * escreve: o run é achado pelo run_url do GitHub Deployment, precisa ser do release.yml ou
 * do e2e-cluster.yml na main deste repositório, e os bytes baixados precisam ter o digest
 * que a API declara. Cache diferente da fonte = erro com a entrada que divergiu.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { reconcile } = require('./learning');

const ARTIFACT = 'gates-report-deploy';
const WORKFLOWS = ['.github/workflows/release.yml', '.github/workflows/e2e-cluster.yml'];
const EVENTS = ['push', 'workflow_dispatch'];
const TERMINAL = ['success', 'failure', 'error'];
const DAY = 86400000;

/** último status terminal do GitHub Deployment (null = deploy sem desfecho, fora do DORA) */
function terminal(deployment) {
  return (deployment.statuses || [])
    .filter((s) => TERMINAL.includes(s.state))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
    .pop() || null;
}

function runIdOf(deployment, repo) {
  const m = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)$/.exec(deployment.run_url || '');
  if (!m || m[1].toLowerCase() !== repo.toLowerCase()) throw new Error(`deployment ${deployment.id}: run_url ${JSON.stringify(deployment.run_url)} não é um run de ${repo}`);
  return Number(m[2]);
}

/** motivo para não confiar no run, ou null */
function untrusted(run, repo) {
  const head = run.head_repository && run.head_repository.full_name;
  if (!head || head.toLowerCase() !== repo.toLowerCase()) return `veio do repositório ${head}`;
  if (!WORKFLOWS.includes(run.path)) return `é do workflow ${run.path}`;
  if (!EVENTS.includes(run.event)) return `veio do evento ${run.event}`;
  if (run.head_branch !== 'main') return `rodou no branch ${run.head_branch}, não na main`;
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

/**
 * Lê a fonte de um deploy com desfecho. artifacts: os gates-report-deploy desse run.
 * Devolve { run_id, status, measured_value, verified } ou lança dizendo o deployment.
 */
async function readSource(deployment, { repo, run, artifacts, download, windowDays, now = new Date() }) {
  const runId = runIdOf(deployment, repo);
  const fail = (msg) => { throw new Error(`deployment ${deployment.id} (run ${runId}): ${msg}`); };
  if (!run || run.id !== runId) fail('run não encontrado na API');
  const why = untrusted(run, repo);
  if (why) fail(`o run ${why}`);
  const last = terminal(deployment);

  if (artifacts.length === 0) {
    // até a correção 13 o primeiro deploy (sem canary, sem G9) não publicava artefato
    if (last.state === 'success' && /^primeiro deploy: /.test(last.description || '')) return { run_id: runId, status: 'success', measured_value: null, verified: true };
    fail(`sem artefato ${ARTIFACT}${run.status === 'completed' ? '' : ' (run ainda em andamento: rode o DORA depois)'}`);
  }
  const live = artifacts.filter((a) => !a.expired);
  if (live.length === 0) {
    if (Date.parse(last.created_at) >= now.getTime() - windowDays * DAY) fail(`artefato ${ARTIFACT} expirado dentro da janela do DORA`);
    return { run_id: runId, status: last.state === 'success' ? 'success' : 'rollback', measured_value: null, verified: false };
  }

  const found = [];
  for (const a of live) {
    const buf = await download(a);
    const got = `sha256:${crypto.createHash('sha256').update(buf).digest('hex')}`;
    if (got !== a.digest) fail(`artefato ${a.id} com digest ${got}, a API declara ${a.digest}`);
    const deploy = zipJson(buf, 'deploy.json');
    const g9 = deploy ? null : zipJson(buf, 'G9.json');
    if (deploy) found.push({ id: deploy.deployment_id, run_id: deploy.run_id, status: declared(deploy), measured_value: deploy.measured_value });
    // artefatos anteriores à correção 13: só o G9.json, sem o deployment_id
    else if (g9) found.push({ id: null, run_id: g9.context && g9.context.run_id, status: ['pass', 'warn'].includes(g9.status) ? 'success' : 'rollback', measured_value: g9.measured ? g9.measured.value : null });
  }
  const mine = found.filter((f) => Number(f.id) === Number(deployment.id));
  const pick = mine.length ? mine : found.length === 1 && found[0].id === null ? found : [];
  if (pick.length !== 1) fail(`nenhum artefato ${ARTIFACT} é deste deploy (ou há mais de um)`);
  if (Number(pick[0].run_id) !== runId) fail(`o artefato diz que é do run ${pick[0].run_id}`);
  if ((pick[0].status === 'success') !== (last.state === 'success')) fail(`o GitHub Deployment diz ${last.state} e o artefato do run diz ${pick[0].status}`);
  return { run_id: runId, status: pick[0].status, measured_value: pick[0].measured_value ?? null, verified: true };
}

/** Confere o cache (linhas kind=deploy do learning-data) contra a fonte; devolve as divergências. */
function compareLearning(sources, records) {
  const errors = [];
  const seen = new Set();
  for (const r of records) {
    if (r.kind !== 'deploy' || !r.deployment_id) continue;
    const id = Number(r.deployment_id);
    const s = sources.get(id);
    if (!s) {
      errors.push(`deployment ${id} (run ${r.run_id}): está no learning-data e não existe como deploy com desfecho no GitHub`);
      continue;
    }
    seen.add(id);
    if (!s.verified) continue;
    const cache = { run_id: r.run_id, status: declared(r), measured_value: r.measured_value ?? null };
    for (const k of Object.keys(cache)) {
      if (cache[k] !== s[k]) errors.push(`deployment ${id} (run ${s.run_id}): ${k} ${cache[k]} no learning-data, ${s[k]} na fonte`);
    }
  }
  for (const [id, s] of sources) if (s.verified && !seen.has(id)) errors.push(`deployment ${id} (run ${s.run_id}): ausente no learning-data`);
  return errors;
}

/** Deploy success com medição (da fonte) acima do limite do G9 conta como falha. */
function applySource(deployments, sources, { maxErrorRate } = {}) {
  return deployments.map((d) => {
    const s = sources.get(d.id);
    if (!s) return d;
    const r = reconcile({ kind: 'deploy', gate: 'G9', status: s.status, measured_value: s.measured_value }, { maxErrorRate });
    return r.status === 'inconsistent' ? { ...d, inconsistent: true, inconsistency: r.inconsistency } : d;
  });
}

module.exports = { ARTIFACT, terminal, runIdOf, readSource, compareLearning, applySource };
