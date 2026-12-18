#!/usr/bin/env node
'use strict';

/**
 * Backfill ÚNICO da base de eventos (docs/events.md): importa o histórico do
 * branch learning-data e dos GitHub Deployments. Ids determinísticos: rodar
 * de novo não duplica nada.
 *
 *   node scripts/backfill-events.js [--learning-ref origin/learning-data | --learning-dir <pasta com data/*.jsonl>]
 *        [--deployments github | --deployments-json docs/dora.json]
 *        [--out backfill.ndjson]      # só grava o NDJSON (sem enviar)
 *
 * Envio: EVENTS_URL + EVENTS_TOKEN (lotes de 500, retry; falha -> NDJSON em events-pending/).
 * --deployments github precisa de GITHUB_TOKEN e GITHUB_REPOSITORY.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseJsonl, gateEventsFromLearning, deployEventsFromHistory, normalizeApiDeployment } = require('./lib/backfill');
const { deliver, toNdjson, THRESHOLDS } = require('./lib/events');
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
    const { outcome } = require('./lib/dora');
    const raw = await paginate(`/repos/${repo}/deployments?environment=sandbox`);
    const deployments = [];
    const firstCommitBySha = {};
    const cache = new Map();
    for (const d of raw) {
      d.statuses = await paginate(`/repos/${repo}/deployments/${d.id}/statuses`);
      const n = normalizeApiDeployment(d, outcome);
      deployments.push(n);
      const first = await firstCommitOfPr(repo, n.sha, cache);
      if (first) firstCommitBySha[n.sha] = first;
    }
    return { deployments, firstCommitBySha, leadHoursBySha: {} };
  }
  const file = args['deployments-json'] || 'docs/dora.json';
  if (!fs.existsSync(file)) return { deployments: [], leadHoursBySha: {}, firstCommitBySha: {} };
  const dora = JSON.parse(fs.readFileSync(file, 'utf8'));
  const leadHoursBySha = Object.fromEntries((dora.lead_times || []).map((x) => [x.sha, x.hours]));
  return { deployments: dora.events || [], leadHoursBySha, firstCommitBySha: {} };
}

async function buildBackfill(args) {
  const learning = readLearning(args);
  const deps = await readDeployments(args);
  const gates = await gateEventsFromLearning(learning.gates, { thresholds: THRESHOLDS });
  const deploys = await deployEventsFromHistory({ ...deps, learningDeploys: learning.deploys, repository: process.env.GITHUB_REPOSITORY || null });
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

module.exports = { buildBackfill, main };
