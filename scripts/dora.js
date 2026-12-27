#!/usr/bin/env node
'use strict';

/**
 * Lê GitHub Deployments (ambiente sandbox) e runs do Actions e gera
 * docs/dora.md e docs/dora.json.
 *
 *   GITHUB_TOKEN=... GITHUB_REPOSITORY=dono/repo node scripts/dora.js [--window 30] [--out docs]
 *        [--learning-file data/deploys.jsonl | --learning-ref origin/learning-data] [--no-learning]
 *
 * A medição de cada deploy vem do artefato do run que o fez (lib/dora-source.js,
 * correção 13) e os deploys de teste, de policy/data/dora-simulated.json. O learning-data é cache e é obrigatório (falha fechada): se divergir da
 * fonte, o DORA falha dizendo a entrada. --no-learning só para diagnóstico.
 */

const fs = require('node:fs');
const path = require('node:path');
const { gh, ghBuffer, paginate } = require('./github');
const { spawnSync } = require('node:child_process');
const { computeDora, renderDoraMarkdown, summarizeRuns, applySimulated } = require('./lib/dora');
const { parseJsonl } = require('./lib/learning');
const { ARTIFACT, terminal, MARKS_FILE, parseMarks, runIdOf, readSource, compareLearning, applySource } = require('./lib/dora-source');

const ENVIRONMENT = process.env.DORA_ENVIRONMENT || 'sandbox';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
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

/** Fonte de cada deploy com desfecho: Map deployment_id -> { run_id, status, measured_value, verified }. */
async function loadSources(repo, deployments, runs, windowDays) {
  const runById = new Map(runs.map((r) => [r.id, r]));
  const byRun = new Map();
  for (const a of await paginate(`/repos/${repo}/actions/artifacts?name=${ARTIFACT}`, 'artifacts', { max: 10000 })) {
    const id = a.workflow_run && a.workflow_run.id;
    byRun.set(id, [...(byRun.get(id) || []), a]);
  }
  const todo = deployments.filter(terminal);
  const sources = new Map();
  const errors = [];
  const worker = async () => {
    for (let d = todo.shift(); d; d = todo.shift()) {
      try {
        const id = runIdOf(d, repo);
        const run = runById.get(id) || (await gh('GET', `/repos/${repo}/actions/runs/${id}`, null, { allow404: true }));
        const s = await readSource(d, { repo, run, artifacts: byRun.get(id) || [], download: (a) => ghBuffer(`/repos/${repo}/actions/artifacts/${a.id}/zip`), windowDays });
        if (!s.verified) console.log(`fora da janela e com artefato expirado, não conferido: deployment ${d.id}`);
        sources.set(d.id, s);
      } catch (err) {
        errors.push(err.message);
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  if (errors.length) throw new Error(`fonte do DORA ilegível:\n  - ${errors.sort().join('\n  - ')}`);
  return sources;
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error('GITHUB_REPOSITORY ausente (ex.: thallesdaniell/esteira-agentica)');
  const windowDays = Number(arg('window', 30));
  const outDir = arg('out', 'docs');

  const learning = loadLearning();
  const raw = await paginate(`/repos/${repo}/deployments?environment=${encodeURIComponent(ENVIRONMENT)}`);
  const deployments = [];
  for (const d of raw) {
    const statuses = await paginate(`/repos/${repo}/deployments/${d.id}/statuses`);
    // o sha do código-fonte vai no payload (a imagem); ref/sha do deployment é o mesmo commit
    const sha = (d.payload && d.payload.source_sha) || d.sha;
    deployments.push({ id: d.id, sha, created_at: d.created_at, run_url: d.payload && d.payload.run_url, statuses });
  }

  const cache = new Map();
  const firstCommitBySha = {};
  for (const d of deployments) {
    const first = await firstCommitOfPr(repo, d.sha, cache);
    if (first) firstCommitBySha[d.sha] = first;
  }

  const since = new Date(Date.now() - windowDays * 86400000).toISOString().slice(0, 10);
  const runs = await paginate(`/repos/${repo}/actions/runs?created=>=${since}`, 'workflow_runs', { max: 1000 });

  const maxErrorRate = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'policy', 'data', 'g9.json'), 'utf8')).g9.max_error_rate;
  const marks = parseMarks(fs.readFileSync(path.join(__dirname, '..', MARKS_FILE), 'utf8'));
  const sources = await loadSources(repo, deployments, runs, windowDays);
  if (learning) {
    const diff = compareLearning(sources, learning, marks);
    if (diff.length) throw new Error(`learning-data diverge da fonte (artefato do run e ${MARKS_FILE}):\n  - ${diff.join('\n  - ')}`);
  }
  const applied = applySimulated(applySource(deployments, sources, { maxErrorRate }), marks);
  for (const x of applied.excluded) console.log(`fora do DORA: deployment ${x.id} (${String(x.sha).slice(0, 7)}): ${x.reason}`);
  const dora = computeDora({ deployments: applied.deployments, firstCommitBySha, windowDays });
  dora.excluded = applied.excluded;
  dora.learning = learning ? { records: learning.length } : null;
  dora.source = { artifact: ARTIFACT, verified: [...sources.values()].filter((s) => s.verified).length, unverified: [...sources.values()].filter((s) => !s.verified).length };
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
