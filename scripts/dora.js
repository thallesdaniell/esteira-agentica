#!/usr/bin/env node
'use strict';

/**
 * Gera docs/dora.md e docs/dora.json.
 *
 * Fonte principal: a base de eventos (GET $EVENTS_URL/api/dora, docs/events.md).
 * Sem EVENTS_URL/EVENTS_TOKEN, ou se a base não responder, cai para a fonte
 * antiga (GitHub Deployments do ambiente sandbox), com aviso.
 * Os runs do Actions (tabela "Pipeline") continuam vindo da API do GitHub.
 *
 *   EVENTS_URL=... EVENTS_TOKEN=... GITHUB_TOKEN=... GITHUB_REPOSITORY=dono/repo \
 *     node scripts/dora.js [--window 7|30|90] [--out docs] [--source events|github]
 */

const fs = require('node:fs');
const path = require('node:path');
const { paginate, firstCommitOfPr, token } = require('./github');
const { computeDora, renderDoraMarkdown, summarizeRuns } = require('./lib/dora');

const ENVIRONMENT = process.env.DORA_ENVIRONMENT || 'sandbox';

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

async function fromGithubDeployments(repo, windowDays) {
  const raw = await paginate(`/repos/${repo}/deployments?environment=${encodeURIComponent(ENVIRONMENT)}`);
  const deployments = [];
  for (const d of raw) {
    const statuses = await paginate(`/repos/${repo}/deployments/${d.id}/statuses`);
    // o sha do código-fonte vai no payload (a imagem); ref/sha do deployment é o mesmo commit
    const sha = (d.payload && d.payload.source_sha) || d.sha;
    deployments.push({ id: d.id, sha, created_at: d.created_at, statuses });
  }

  const cache = new Map();
  const firstCommitBySha = {};
  for (const d of deployments) {
    const first = await firstCommitOfPr(repo, d.sha, cache);
    if (first) firstCommitBySha[d.sha] = first;
  }

  const dora = computeDora({ deployments, firstCommitBySha, windowDays });
  dora.source = 'github-deployments';
  return dora;
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  const windowDays = Number(arg('window', 30));
  const outDir = arg('out', 'docs');
  const wanted = arg('source', process.env.EVENTS_URL && process.env.EVENTS_TOKEN ? 'events' : 'github');

  let dora = null;
  if (wanted === 'events') {
    try {
      dora = await fromEvents(windowDays);
    } catch (err) {
      console.log(`::warning title=dora::base de eventos indisponível (${err.message}); usando os GitHub Deployments`);
    }
  }
  if (!dora) {
    if (!repo) throw new Error('GITHUB_REPOSITORY ausente (ex.: thallesdaniell/esteira-agentica)');
    dora = await fromGithubDeployments(repo, windowDays);
  }

  if (repo && token()) {
    const since = new Date(Date.now() - windowDays * 86400000).toISOString().slice(0, 10);
    const runs = await paginate(`/repos/${repo}/actions/runs?created=>=${since}`, 'workflow_runs', { max: 1000 });
    dora.pipeline = summarizeRuns(runs, { windowDays });
  }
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
