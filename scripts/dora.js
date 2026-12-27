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
 *
 * Um deploy = um commit de env/sandbox assinado pela chave atual do release
 * (lib/promotions.js, correção 14); desfecho, medição e horários vêm do artefato do run que
 * ele cita (lib/dora-source.js). A API de Deployments não é lida. Os deploys de teste vêm de
 * policy/data/dora-simulated.json. O learning-data é cache e é obrigatório (falha fechada): se
 * divergir da fonte, o DORA falha dizendo a entrada. --no-learning só para diagnóstico.
 */

const fs = require('node:fs');
const path = require('node:path');
const { gh, ghBuffer, paginate } = require('./github');
const { spawnSync } = require('node:child_process');
const { computeDora, renderDoraMarkdown, summarizeRuns, applySimulated } = require('./lib/dora');
const { parseJsonl } = require('./lib/learning');
const { ARTIFACT, MARKS_FILE, parseMarks, readSource, compareLearning, applyLimit } = require('./lib/dora-source');
const { readPromotions } = require('./lib/promotions');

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

/** Desfecho de cada promoção assinada, na mesma ordem (lib/dora-source.js readSource). */
async function loadDeploys(repo, promotions, runs, windowDays) {
  const runById = new Map(runs.map((r) => [r.id, r]));
  const deploys = new Array(promotions.length);
  const errors = [];
  const todo = [...promotions.entries()];
  const worker = async () => {
    for (let next = todo.shift(); next; next = todo.shift()) {
      const [i, p] = next;
      try {
        const run = runById.get(p.run_id) || (await gh('GET', `/repos/${repo}/actions/runs/${p.run_id}`, null, { allow404: true }));
        const artifacts = run ? await paginate(`/repos/${repo}/actions/runs/${p.run_id}/artifacts?name=${ARTIFACT}`, 'artifacts') : [];
        deploys[i] = await readSource(p, { repo, run, artifacts, download: (a) => ghBuffer(`/repos/${repo}/actions/artifacts/${a.id}/zip`), windowDays });
      } catch (err) {
        errors.push(err.message);
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  if (errors.length) throw new Error(`fonte do DORA ilegível:\n  - ${errors.sort().join('\n  - ')}`);
  return deploys;
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error('GITHUB_REPOSITORY ausente (ex.: thallesdaniell/esteira-agentica)');
  const windowDays = Number(arg('window', 30));
  const outDir = arg('out', 'docs');

  const learning = loadLearning();
  const { promotions, ignored } = readPromotions({ ref: arg('env-ref', 'origin/env/sandbox') });
  if (!promotions.length) throw new Error('nenhuma promoção assinada pela chave atual do release em env/sandbox');

  const cache = new Map();
  const firstCommitBySha = {};
  for (const { source_commit: sha } of promotions) {
    const first = await firstCommitOfPr(repo, sha, cache);
    if (first) firstCommitBySha[sha] = first;
  }

  const since = new Date(Date.now() - windowDays * 86400000).toISOString().slice(0, 10);
  const runs = await paginate(`/repos/${repo}/actions/runs?created=>=${since}`, 'workflow_runs', { max: 1000 });

  const maxErrorRate = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'policy', 'data', 'g9.json'), 'utf8')).g9.max_error_rate;
  const marks = parseMarks(fs.readFileSync(path.join(__dirname, '..', MARKS_FILE), 'utf8'));
  const deploys = await loadDeploys(repo, promotions, runs, windowDays);
  if (learning) {
    const diff = compareLearning(deploys, learning, marks);
    if (diff.length) throw new Error(`learning-data diverge da fonte (artefato do run e ${MARKS_FILE}):\n  - ${diff.join('\n  - ')}`);
  }
  const applied = applySimulated(applyLimit(deploys, { maxErrorRate }), marks);
  const noOutcome = deploys.filter((d) => !d.status).map(({ commit, run_id, reason }) => ({ commit, run_id, reason }));
  for (const x of applied.excluded) console.log(`fora do DORA: promoção ${x.id.slice(0, 12)} (${x.sha.slice(0, 7)}): ${x.reason}`);
  for (const x of [...ignored, ...noOutcome]) console.log(`fora do DORA: commit ${x.commit.slice(0, 12)} de env/sandbox: ${x.reason}`);
  const dora = computeDora({ deploys: applied.deploys, firstCommitBySha, windowDays });
  dora.excluded = applied.excluded;
  dora.learning = learning ? { records: learning.length } : null;
  dora.source = { branch: 'env/sandbox', artifact: ARTIFACT, promotions: promotions.length, verified: deploys.filter((d) => d.verified).length, unverified: deploys.filter((d) => d.verified === false).length, ignored, no_outcome: noOutcome };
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
