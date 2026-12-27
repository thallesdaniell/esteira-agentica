#!/usr/bin/env node
'use strict';

/**
 * Gera gates-report/G9.json (análise do canary) a partir das AnalysisRuns.
 *
 *   kubectl -n sandbox get analysisrun -o json > runs.json
 *   node scripts/g9-report.js --runs runs.json --outcome success|failure [--since ISO]
 */

const fs = require('node:fs');
const path = require('node:path');
const { GATES, REPORT_DIR } = require('./gates-catalog');
const { buildReport } = require('./lib/report');
const { runContext } = require('./lib/context');
const { summarizeAnalysisRuns } = require('./lib/analysis');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
}

const runsFile = arg('runs');
const outcome = arg('outcome');
const since = arg('since');
const items = JSON.parse(fs.readFileSync(runsFile, 'utf8')).items || [];
const runs = since ? items.filter((r) => Date.parse(r.metadata.creationTimestamp) >= Date.parse(since)) : items;
// correção 6: tolerância da divergência = max(abs, rel x erro do loadgen), do canônico
const canon = require('./lib/g9-canonical').loadCanonical();
const result = summarizeAnalysisRuns(runs, { outcome, divergence: { abs: canon.max_divergence, rel: canon.max_divergence_relative } });

const now = new Date().toISOString();
const ctx = runContext(process.env, { stage: 'deploy' });
const report = buildReport({
  id: 'G9',
  gate: GATES.G9,
  result,
  ctx,
  startedAt: since || now,
  finishedAt: now,
  toolVersion: process.env.ROLLOUTS_VERSION || null,
  logFile: path.join(REPORT_DIR, 'G9.log'),
});
report.analysis_steps = result.steps;
// hora em que a análise falhou (AnalysisRun): a linha do tempo ordena a reprovação por ela, não pela gravação
if (result.failed_at) report.occurred_at = result.failed_at;
// correção 5: cada medição com o erro visto pelo loadgen (cliente) e o informado pelo app, lado a lado
report.g9 = { max_divergence: result.max_divergence, max_divergence_ratio: result.max_divergence_ratio, divergence_tolerance: { abs: canon.max_divergence, rel: canon.max_divergence_relative }, pairs: result.pairs };
fs.mkdirSync(REPORT_DIR, { recursive: true });
fs.writeFileSync(path.join(REPORT_DIR, 'G9.json'), JSON.stringify(report, null, 2) + '\n');
fs.writeFileSync(path.join(REPORT_DIR, 'G9.log'), JSON.stringify(result.steps, null, 2) + '\n');
console.log(`G9 ${report.status}: ${report.measured.display}`);
for (const line of result.side_by_side) console.log(`  ${line}`);
process.stdout.write(`G9_VALUE=${report.measured.value === null ? '' : report.measured.value}\n`);
