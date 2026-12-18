#!/usr/bin/env node
'use strict';

/**
 * Lê GitHub Deployments (ambiente sandbox) e runs do Actions e gera
 * docs/dora.md e docs/dora.json.
 *
 *   GITHUB_TOKEN=... GITHUB_REPOSITORY=dono/repo node scripts/dora.js [--window 30] [--out docs]
 */

const fs = require('node:fs');
const path = require('node:path');
const { gh, paginate } = require('./github');
const { computeDora, renderDoraMarkdown, summarizeRuns } = require('./lib/dora');

const ENVIRONMENT = process.env.DORA_ENVIRONMENT || 'sandbox';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
}

/** Data do primeiro commit do PR que levou este commit para a main. */
async function firstCommitOfPr(repo, sha, cache) {
  if (cache.has(sha)) return cache.get(sha);
  let result = null;
  try {
    const pulls = await gh('GET', `/repos/${repo}/commits/${sha}/pulls`, null, { allow404: true });
    const pr = (pulls || []).find((p) => p.merged_at) || (pulls || [])[0];
    if (pr) {
      const commits = await paginate(`/repos/${repo}/pulls/${pr.number}/commits`);
      const dates = commits.map((c) => Date.parse(c.commit.author.date)).filter(Number.isFinite);
      if (dates.length) result = new Date(Math.min(...dates)).toISOString();
    }
  } catch (err) {
    console.warn(`aviso: sem PR para ${sha.slice(0, 7)} (${err.message.slice(0, 80)})`);
  }
  cache.set(sha, result);
  return result;
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error('GITHUB_REPOSITORY ausente (ex.: thallesdaniell/esteira-agentica)');
  const windowDays = Number(arg('window', 30));
  const outDir = arg('out', 'docs');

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

  const since = new Date(Date.now() - windowDays * 86400000).toISOString().slice(0, 10);
  const runs = await paginate(`/repos/${repo}/actions/runs?created=>=${since}`, 'workflow_runs', { max: 1000 });

  const dora = computeDora({ deployments, firstCommitBySha, windowDays });
  dora.pipeline = summarizeRuns(runs, { windowDays });
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'dora.json'), JSON.stringify(dora, null, 2) + '\n');
  fs.writeFileSync(path.join(outDir, 'dora.md'), renderDoraMarkdown(dora, { runs: dora.pipeline }));
  console.log(renderDoraMarkdown(dora).split('\n').slice(6, 12).join('\n'));
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err.message);
    process.exit(1);
  },
);
