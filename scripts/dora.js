#!/usr/bin/env node
'use strict';

/**
 * Lê as promoções assinadas de env/sandbox e os runs do Actions que elas citam e gera
 * docs/dora.md e docs/dora.json.
 *
 *   git fetch origin +refs/heads/env/sandbox:refs/remotes/origin/env/sandbox
 *   GITHUB_TOKEN=... GITHUB_REPOSITORY=dono/repo node scripts/dora.js [--window 30] [--out docs]
 *        [--env-ref origin/env/sandbox]
 *        [--learning-file data/deploys.jsonl | --learning-ref origin/learning-data] [--no-learning]
 *   EVENTS_URL=... EVENTS_TOKEN=... node scripts/dora.js --source events
 *
 * Um deploy = um commit de env/sandbox assinado pela chave atual do release
 * (lib/promotions.js, correção 14); desfecho, medição e horários vêm dos passos do job deploy e
 * do artefato do run que ele cita (lib/dora-source.js e lib/dora-steps.js, correção 15). A API de
 * Deployments só alimenta a lista dos failure fora da conta, com o motivo. Os deploys de teste vêm de
 * policy/data/dora-simulated.json. O learning-data é cache e é obrigatório (falha fechada): se
 * divergir da fonte, o DORA falha dizendo a entrada. --no-learning só para diagnóstico.
 *
 * --source events (com EVENTS_URL e EVENTS_TOKEN) lê a base de eventos (GET /api/dora, docs/events.md),
 * só para comparar: ela recebeu o histórico do learning-data pelo backfill e não passa por essas
 * conferências, então nunca é o padrão nem substitui a fonte em caso de erro.
 */

const fs = require('node:fs');
const path = require('node:path');
const { gh, ghBuffer, paginate, firstCommitOfPr, token } = require('./github');
const { spawnSync } = require('node:child_process');
const { computeDora, renderDoraMarkdown, summarizeRuns, applySimulated, classification, infraFailures } = require('./lib/dora');
const { parseJsonl } = require('./lib/learning');
const { ARTIFACT, MARKS_FILE, E2E_WORKFLOW, parseMarks, readSource, readStray, compareLearning, applyLimit, uncounted } = require('./lib/dora-source');
const { STEPS_FILE, parseSteps, classifyJobs } = require('./lib/dora-steps');
const { readPromotions } = require('./lib/promotions');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
}

/** DORA calculado pela base de eventos (mesmas definições, ver events/src/lib/dora.js). */
async function fromEvents(windowDays, env = process.env, fetchImpl = fetch) {
  const url = `${env.EVENTS_URL.replace(/\/+$/, '')}/api/dora?days=${windowDays}`;
  const res = await fetchImpl(url, { headers: { authorization: `Bearer ${env.EVENTS_TOKEN}`, 'user-agent': 'esteira-agentica-ci' }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`GET /api/dora -> HTTP ${res.status}`);
  return res.json();
}

/** data/deploys.jsonl do learning-data: arquivo local ou ref do git (fetch antes, no dora.yml). */
function loadLearning() {
  if (process.argv.includes('--no-learning')) {
    console.warn('aviso: --no-learning: o cache não é conferido');
    return null;
  }
  const file = arg('learning-file');
  if (file) return parseJsonl(fs.readFileSync(file, 'utf8'));
  const ref = arg('learning-ref', 'origin/learning-data');
  const r = spawnSync('git', ['show', `${ref}:data/deploys.jsonl`], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`learning-data ilegível (${ref}:data/deploys.jsonl): ${(r.stderr || '').trim()}; rode git fetch origin learning-data ou passe --learning-file`);
  return parseJsonl(r.stdout);
}

/** fn(item) para cada item, 8 por vez, na mesma ordem; junta os erros e lança todos. */
async function each(items, fn) {
  const out = new Array(items.length);
  const errors = [];
  const todo = [...items.entries()];
  const worker = async () => {
    for (let next = todo.shift(); next; next = todo.shift()) {
      try {
        out[next[0]] = await fn(next[1]);
      } catch (err) {
        errors.push(err.message);
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  if (errors.length) throw new Error(`fonte do DORA ilegível:\n  - ${errors.sort().join('\n  - ')}`);
  return out;
}

/** Desfecho de cada promoção assinada, na mesma ordem (lib/dora-source.js readSource). */
async function loadDeploys(repo, promotions, runs, windowDays) {
  const rules = parseSteps(fs.readFileSync(path.join(__dirname, '..', STEPS_FILE), 'utf8'));
  const runById = new Map(runs.map((r) => [r.id, r]));
  const artifactsOf = (id) => paginate(`/repos/${repo}/actions/runs/${id}/artifacts?name=${ARTIFACT}`, 'artifacts');
  const download = (a) => ghBuffer(`/repos/${repo}/actions/artifacts/${a.id}/zip`);
  // e2e avulso só pode ter medido uma promoção que já existia
  const first = Math.min(...promotions.map((p) => Date.parse(p.committed_at)));
  const e2e = runs.filter((r) => r.path === E2E_WORKFLOW && Date.parse(r.updated_at) >= first);
  const strays = (await each(e2e, async (run) => readStray(run, { repo, artifacts: await artifactsOf(run.id), download }))).flat();
  return each(promotions, async (p) => {
    const run = runById.get(p.run_id) || (await gh('GET', `/repos/${repo}/actions/runs/${p.run_id}`, null, { allow404: true }));
    const artifacts = run ? await artifactsOf(p.run_id) : [];
    const jobs = run ? classifyJobs(await paginate(`/repos/${repo}/actions/runs/${p.run_id}/jobs?filter=all`, 'jobs'), rules) : [];
    return readSource(p, { repo, run, artifacts, jobs, strays, download, windowDays });
  });
}

const DEPLOYMENTS = `query($owner: String!, $name: String!, $after: String) { repository(owner: $owner, name: $name) {
  deployments(first: 100, after: $after, orderBy: { field: CREATED_AT, direction: DESC }) {
    pageInfo { hasNextPage endCursor } nodes { databaseId environment commitOid createdAt payload latestStatus { state } } } } }`;

/** GitHub Deployments em failure criados na janela (só para a lista do que ficou fora da conta). */
async function failedDeployments(repo, since, runs) {
  const workflowOf = new Map(runs.map((r) => [r.id, path.basename(r.path)]));
  const [owner, name] = repo.split('/');
  const out = [];
  for (let after = null; ; ) {
    const r = await gh('POST', '/graphql', { query: DEPLOYMENTS, variables: { owner, name, after } });
    if (r.errors) throw new Error(`GraphQL deployments: ${r.errors.map((e) => e.message).join('; ')}`);
    const { nodes, pageInfo } = r.data.repository.deployments;
    for (const d of nodes) {
      if (Date.parse(d.createdAt) < since || !d.latestStatus || !['FAILURE', 'ERROR'].includes(d.latestStatus.state)) continue;
      let p = d.payload;
      for (let i = 0; i < 2 && typeof p === 'string'; i++) {
        try {
          p = JSON.parse(p);
        } catch {
          p = null;
        }
      }
      // qualquer workflow com deployments: write escreve o payload: só entra o que tem formato de id
      const sha = /^[0-9a-f]{40}$/.exec((p && p.deploy_commit) || '');
      const run = /\/actions\/runs\/([0-9]+)$/.exec((p && p.run_url) || '');
      out.push({ id: d.databaseId, environment: d.environment, sha: d.commitOid, created_at: d.createdAt, run_id: run ? Number(run[1]) : null, workflow: run ? workflowOf.get(Number(run[1])) || null : null, deploy_commit: sha ? sha[0] : null });
    }
    if (!pageInfo.hasNextPage || !nodes.length || Date.parse(nodes.at(-1).createdAt) < since) return out;
    after = pageInfo.endCursor;
  }
}

/** Fonte do DORA publicado: promoções assinadas + run que cada uma cita (correções 14 e 15). */
async function fromPromotions(repo, windowDays, runs) {
  const learning = loadLearning();
  const { promotions, ignored } = readPromotions({ ref: arg('env-ref', 'origin/env/sandbox') });
  if (!promotions.length) throw new Error('nenhuma promoção assinada pela chave atual do release em env/sandbox');

  const cache = new Map();
  const firstCommitBySha = {};
  for (const { source_commit: sha } of promotions) {
    const first = await firstCommitOfPr(repo, sha, cache);
    if (first) firstCommitBySha[sha] = first;
  }

  const maxErrorRate = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'policy', 'data', 'g9.json'), 'utf8')).g9.max_error_rate;
  const marks = parseMarks(fs.readFileSync(path.join(__dirname, '..', MARKS_FILE), 'utf8'));
  const deploys = await loadDeploys(repo, promotions, runs, windowDays);
  if (learning) {
    const diff = compareLearning(deploys, learning, marks);
    if (diff.length) throw new Error(`learning-data diverge da fonte (artefato do run e ${MARKS_FILE}):\n  - ${diff.join('\n  - ')}`);
  }
  const judged = applyLimit(deploys, { maxErrorRate });
  const applied = applySimulated(judged, marks);
  const noOutcome = deploys.filter((d) => !d.status).map(({ commit, run_id, reason }) => ({ commit, run_id, reason }));
  for (const x of applied.excluded) console.log(`fora do DORA: promoção ${x.id.slice(0, 12)} (${x.sha.slice(0, 7)}): ${x.reason}`);
  for (const x of [...ignored, ...noOutcome]) console.log(`fora do DORA: commit ${x.commit.slice(0, 12)} de env/sandbox: ${x.reason}`);
  const dora = computeDora({ deploys: applied.deploys, firstCommitBySha, windowDays });
  dora.excluded = applied.excluded;
  dora.learning = learning ? { records: learning.length } : null;
  dora.source = { branch: 'env/sandbox', artifact: ARTIFACT, promotions: promotions.length, verified: deploys.filter((d) => d.verified).length, unverified: deploys.filter((d) => d.verified === false).length, ignored, no_outcome: noOutcome };
  dora.classification = classification(applied.deploys);
  dora.infra_failures = infraFailures(applied.deploys, { windowDays });
  dora.uncounted_failures = uncounted(await failedDeployments(repo, Date.now() - windowDays * 86400000, runs), { promotions: deploys, ignored, marks });
  return dora;
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  const windowDays = Number(arg('window', 30));
  const outDir = arg('out', 'docs');
  const source = arg('source', 'promotions');
  if (!['promotions', 'events'].includes(source)) throw new Error(`--source inválido: ${source} (promotions ou events)`);
  if (source === 'promotions' && !repo) throw new Error('GITHUB_REPOSITORY ausente (ex.: thallesdaniell/esteira-agentica)');
  if (source === 'events' && !(process.env.EVENTS_URL && process.env.EVENTS_TOKEN)) throw new Error('--source events precisa de EVENTS_URL e EVENTS_TOKEN');

  let runs = null;
  if (repo && (source === 'promotions' || token())) {
    const since = new Date(Date.now() - windowDays * 86400000).toISOString().slice(0, 10);
    runs = await paginate(`/repos/${repo}/actions/runs?created=>=${since}`, 'workflow_runs', { max: 1000 });
  }
  const dora = source === 'events' ? await fromEvents(windowDays) : await fromPromotions(repo, windowDays, runs);
  if (runs) dora.pipeline = summarizeRuns(runs, { windowDays });
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'dora.json'), JSON.stringify(dora, null, 2) + '\n');
  fs.writeFileSync(path.join(outDir, 'dora.md'), renderDoraMarkdown(dora, { runs: dora.pipeline }));
  console.log(renderDoraMarkdown(dora).split('\n').slice(6, 12).join('\n'));
  return 0;
}

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(err.message);
      process.exit(1);
    },
  );
}

module.exports = { fromEvents };
