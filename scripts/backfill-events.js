#!/usr/bin/env node
'use strict';

/**
 * Backfill ÚNICO da base de eventos (docs/events.md): importa o histórico do
 * branch learning-data e do docs/dora.json do branch dora (um deploy por promoção
 * assinada de env/sandbox). Ids determinísticos: rodar de novo não duplica nada.
 *
 *   node scripts/backfill-events.js [--learning-ref origin/learning-data | --learning-dir <pasta com data/*.jsonl>]
 *        [--deployments github | --deployments-json <arquivo dora.json> | --dora-ref origin/dora]
 *        [--out backfill.ndjson]      # só grava o NDJSON (sem enviar)
 *        [--incident-runs <run>,<run> | --incident-runs none]
 *
 * Simulados (simulated=true): deploys e o G9 de runs com branch incident/<run>
 * e deploys cujo commit de ambiente tem FAULT_RATE > 0 em deploy/rollout.yaml, e os
 * deploys de teste do QA (policy/data/dora-simulated.json, a mesma fonte do DORA).
 * Por padrão descobre pelo git (refs origin/incident/* e git show do commit);
 * --incident-runs dá a lista explícita (sem git; usado no teste do fixture).
 *
 * Envio: EVENTS_URL + EVENTS_TOKEN (lotes de 500, retry; falha -> NDJSON em events-pending/).
 * --deployments github precisa de GITHUB_TOKEN e GITHUB_REPOSITORY.
 * Sem --deployments nem --deployments-json, lê docs/dora.json do branch dora
 * (git show origin/dora:docs/dora.json; desde o PR #41 docs/dora.* não existe
 * na main). Rode git fetch origin dora antes.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseJsonl, gateEventsFromLearning, deployEventsFromHistory, normalizeApiDeployment, abortedAtByRun, fromDoraEvent } = require('./lib/backfill');
const { deliver, toNdjson, THRESHOLDS } = require('./lib/events');
const { MARKS_FILE, parseMarks } = require('./lib/dora-source');
const { parseArgs } = require('./emit-event');

function readLearning(args) {
  if (args['learning-dir']) {
    const read = (f) => {
      const p = path.join(args['learning-dir'], 'data', f);
      return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
    };
    return { gates: parseJsonl(read('gates.jsonl')), deploys: parseJsonl(read('deploys.jsonl')) };
  }
  const ref = args['learning-ref'] || 'origin/learning-data';
  const show = (f) => {
    const r = spawnSync('git', ['show', `${ref}:data/${f}`], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    if (r.status !== 0) {
      console.log(`aviso: ${ref}:data/${f} indisponível (${(r.stderr || '').trim().slice(0, 120)})`);
      return '';
    }
    return r.stdout;
  };
  return { gates: parseJsonl(show('gates.jsonl')), deploys: parseJsonl(show('deploys.jsonl')) };
}

async function readDeployments(args) {
  if (args.deployments === 'github') {
    const repo = process.env.GITHUB_REPOSITORY;
    const { paginate, firstCommitOfPr } = require('./github');
    const raw = await paginate(`/repos/${repo}/deployments?environment=sandbox`);
    const deployments = [];
    const firstCommitBySha = {};
    const cache = new Map();
    for (const d of raw) {
      d.statuses = await paginate(`/repos/${repo}/deployments/${d.id}/statuses`);
      const n = normalizeApiDeployment(d);
      deployments.push(n);
      const first = await firstCommitOfPr(repo, n.sha, cache);
      if (first) firstCommitBySha[n.sha] = first;
    }
    return { deployments, firstCommitBySha, leadHoursBySha: {} };
  }
  return parseDoraJson(readDoraJson(args));
}

/** docs/dora.json: --deployments-json (arquivo) ou o branch dora (--dora-ref, padrão origin/dora). */
function readDoraJson(args, show = (ref) => spawnSync('git', ['show', ref], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })) {
  if (args['deployments-json']) {
    const file = args['deployments-json'];
    if (!fs.existsSync(file)) {
      console.log(`aviso: ${file} não existe; só o learning-data no backfill`);
      return null;
    }
    return fs.readFileSync(file, 'utf8');
  }
  const ref = `${args['dora-ref'] || 'origin/dora'}:docs/dora.json`;
  const r = show(ref);
  if (r.status !== 0) {
    console.log(`aviso: ${ref} indisponível (${(r.stderr || '').trim().slice(0, 120)}); rode git fetch origin dora; só o learning-data no backfill`);
    return null;
  }
  return r.stdout;
}

function parseDoraJson(text) {
  if (!text) return { deployments: [], leadHoursBySha: {}, firstCommitBySha: {} };
  const dora = JSON.parse(text);
  const leadHoursBySha = Object.fromEntries((dora.lead_times || []).map((x) => [x.sha, x.hours]));
  return { deployments: (dora.events || []).map(fromDoraEvent), leadHoursBySha, firstCommitBySha: {} };
}

const git = (...a) => spawnSync('git', a, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

/** FAULT_RATE do deploy/rollout.yaml num commit de ambiente (null se o commit não estiver no clone). */
function faultRateAt(commit) {
  const r = git('show', `${commit}:deploy/rollout.yaml`);
  if (r.status !== 0) return null;
  const m = /name:\s*FAULT_RATE\s*\n\s*value:\s*"?([0-9.]+)"?/.exec(r.stdout);
  return m ? Number(m[1]) : null;
}

/**
 * Runs e commits de falha injetada. Explícito (--incident-runs) ou pelo git:
 * branches incident/<run> (o e2e publica um por incidente) e FAULT_RATE > 0 no
 * commit de ambiente de cada deploy do histórico, mais os runs dos deploys de teste
 * aprovados em policy/data/dora-simulated.json (nunca a marca do learning-data).
 */
function discoverSimulated(args, deployCommits = []) {
  if (args['incident-runs']) {
    const runs = args['incident-runs'] === 'none' ? [] : String(args['incident-runs']).split(',').map((x) => x.trim()).filter(Boolean);
    return { simulatedRuns: runs, simulatedCommits: [] };
  }
  const refs = git('for-each-ref', '--format=%(objectname) %(refname)', 'refs/remotes/origin/incident/', 'refs/heads/incident/');
  const runs = new Set();
  const commits = new Set();
  for (const line of (refs.status === 0 ? refs.stdout : '').split('\n').filter(Boolean)) {
    const [sha, ref] = line.split(' ');
    const m = /incident\/([0-9]+)$/.exec(ref);
    if (m) runs.add(m[1]);
    commits.add(sha);
  }
  for (const c of new Set(deployCommits.filter(Boolean))) if ((faultRateAt(c) || 0) > 0) commits.add(c);
  for (const m of parseMarks(fs.readFileSync(path.join(__dirname, '..', MARKS_FILE), 'utf8')).values()) runs.add(String(m.run_id));
  return { simulatedRuns: [...runs], simulatedCommits: [...commits] };
}

async function buildBackfill(args) {
  const learning = readLearning(args);
  const deps = await readDeployments(args);
  const deployCommits = [...learning.deploys.map((l) => l.deploy_commit), ...deps.deployments.map((d) => d.deploy_commit)];
  const sim = discoverSimulated(args, deployCommits);
  if (sim.simulatedRuns.length || sim.simulatedCommits.length) {
    console.log(`backfill: simulados = runs ${sim.simulatedRuns.join(', ') || '-'}; ${sim.simulatedCommits.length} commit(s) de ambiente com falha injetada`);
  }
  const gates = await gateEventsFromLearning(learning.gates, { thresholds: THRESHOLDS, ...sim, abortedAt: abortedAtByRun(learning.deploys) });
  const deploys = await deployEventsFromHistory({ ...deps, ...sim, learningDeploys: learning.deploys, repository: process.env.GITHUB_REPOSITORY || null });
  return [...gates, ...deploys];
}

async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const events = await buildBackfill(args);
  const ids = new Set(events.map((e) => e.id));
  console.log(`backfill: ${events.length} evento(s) (${ids.size} ids distintos): ${events.filter((e) => e.type === 'pipeline.gate.finished').length} gates, ${events.filter((e) => e.type.startsWith('deploy.')).length} de deploy`);
  if (args.out) {
    fs.writeFileSync(args.out, toNdjson(events));
    console.log(`backfill: gravado em ${args.out}`);
    return 0;
  }
  for (let i = 0; i < events.length; i += 500) {
    await deliver(events.slice(i, i + 500), { label: `backfill-${i / 500 + 1}` });
  }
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

module.exports = { buildBackfill, discoverSimulated, readDoraJson, parseDoraJson, main };
