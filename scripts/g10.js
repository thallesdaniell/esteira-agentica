#!/usr/bin/env node
'use strict';

/**
 * CLI do G10 (prova de comportamento do G9). Usado por scripts/g10.sh.
 *
 *   node scripts/g10.js plan --base <sha|''> --changed-file <arq> [--force] [--unreachable]
 *   node scripts/g10.js render --dir <pacote renderizado>/deploy --image <ref> [--loadgen-image <ref local>] --fault <0.5> [--fault-status <500|404>] [--fault-body <empty>] --phase <nome> --out <arq.json>
 *   node scripts/g10.js phase --runs <analysisruns.json> --since <ISO> --outcome <aborted|promoted|timeout> [--rolled-back 1] --out <arq.json>
 *   node scripts/g10.js series --prom <resposta /api/v1/query.json> --phase <nome> --out <arq.json>
 *   node scripts/g10.js report --plan <plan.json> [--fault <fase.json> --fault4xx <fase.json> --fault-body <fase.json> --ok <fase.json>] [--series-fault <arq> --series-fault4xx <arq> --series-fault-body <arq> --series-ok <arq>] --fault-rate 0.5 [--skip-g7 1] [--image ref] [--package-sha sha256:...] [--contract <contract.json do pacote>] [--identity <identity.json de scripts/identity.sh>] --started <ISO>
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { GATES, REPORT_DIR } = require('./gates-catalog');
const { buildReport } = require('./lib/report');
const { runContext } = require('./lib/context');
const { summarizeAnalysisRuns } = require('./lib/analysis');
const g10 = require('./lib/g10');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}
const readJson = (f) => (f ? JSON.parse(fs.readFileSync(f, 'utf8')) : null);

/** Checksum e rotas do contrato de sucesso (loadgen/contract.json do pacote renderizado). */
function contractInfo(file) {
  if (!file || file === true || !fs.existsSync(file)) return null;
  const buf = fs.readFileSync(file);
  const c = JSON.parse(buf.toString('utf8'));
  return { file: 'loadgen/contract.json', sha256: `sha256:${require('node:crypto').createHash('sha256').update(buf).digest('hex')}`, routes: Object.keys(c.routes || {}) };
}

const cmd = process.argv[2];

if (cmd === 'plan') {
  const changedFile = arg('changed-file');
  const changed = changedFile ? fs.readFileSync(changedFile, 'utf8').split('\n') : [];
  const p = g10.plan({ base: arg('base', '') || null, changed, force: arg('force') === true, baseReachable: arg('unreachable') !== true });
  console.log(JSON.stringify(p, null, 2));
} else if (cmd === 'render') {
  const dir = arg('dir', 'deploy');
  const docs = [];
  for (const f of fs.readdirSync(dir).filter((x) => /\.ya?ml$/.test(x)).sort()) {
    const r = spawnSync('conftest', ['parse', path.join(dir, f)], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`conftest parse ${f}: ${r.stderr}`);
    docs.push(...g10.docsOf(JSON.parse(r.stdout)));
  }
  const items = g10.render(docs, { image: arg('image'), faultRate: arg('fault', '0'), phase: arg('phase', 'g10'), loadgenImage: arg('loadgen-image', '') || null, faultStatus: arg('fault-status', '') || null, faultBody: arg('fault-body', '') || null });
  fs.writeFileSync(arg('out'), JSON.stringify({ apiVersion: 'v1', kind: 'List', items }, null, 2) + '\n');
} else if (cmd === 'phase') {
  const since = arg('since');
  const items = (readJson(arg('runs')) || {}).items || [];
  const runs = items.filter((r) => Date.parse(r.metadata.creationTimestamp) >= Date.parse(since));
  const outcome = arg('outcome');
  const canon = require('./lib/g9-canonical').loadCanonical();
  const s = summarizeAnalysisRuns(runs, { outcome: outcome === 'promoted' ? 'success' : 'failure', divergence: { abs: canon.max_divergence, rel: canon.max_divergence_relative } });
  const out = { outcome, rolled_back: arg('rolled-back') === '1', max_error_rate: s.value, max_divergence: s.max_divergence, max_divergence_ratio: s.max_divergence_ratio, analysis: s.display, analysis_errors: s.errors, pairs: s.pairs, steps: s.steps, since };
  fs.writeFileSync(arg('out'), JSON.stringify(out, null, 2) + '\n');
  console.log(`fase ${arg('phase', '')}: ${outcome}${out.rolled_back ? ' + rollback' : ''}; ${s.display}`);
  // correção 5: lado a lado, o erro medido pelo loadgen (cliente) e o informado pelo app
  for (const line of s.side_by_side) console.log(`  ${line}`);
} else if (cmd === 'series') {
  // correção 6: integridade das séries loadgen_* (só do job loadgen, pods loadgen-*)
  const r = g10.seriesIntegrity(readJson(arg('prom')));
  fs.writeFileSync(arg('out'), JSON.stringify(r, null, 2) + '\n');
  console.log(`séries loadgen_* (fase ${arg('phase', '')}): ${r.total} série(s), ${r.forged} forjada(s); consulta: ${r.query}`);
  for (const l of r.lines) console.log(`  ${l}`);
} else if (cmd === 'report') {
  const planResult = readJson(arg('plan'));
  const fault = readJson(arg('fault'));
  const fault4xx = readJson(arg('fault4xx'));
  const faultBody = readJson(arg('fault-body'));
  const ok = readJson(arg('ok'));
  const faultRate = arg('fault-rate', '0.5');
  // correção 5: sem skip; o G10 sempre dá veredito (sem as fases = fail)
  const series = { falha: readJson(arg('series-fault')), 'falha-4xx': readJson(arg('series-fault4xx')), 'falha-corpo': readJson(arg('series-fault-body')), sadia: readJson(arg('series-ok')) };
  // correções 7 e 8: três faltas (500, 404 e corpo vazio), cada uma precisa abortar com o loadgen acima do limite do G9
  const limit = require('./lib/g9-canonical').loadCanonical().max_error_rate;
  // correção 9 (285f4c3): identidade do build (imagem candidata = commit do release); ausente = reprova
  const identity = readJson(arg('identity', null) && fs.existsSync(arg('identity')) ? arg('identity') : null);
  const result = g10.verdict({ fault, fault4xx, faultBody, ok, faultRate, series, identity, limit });
  const now = new Date().toISOString();
  const ctx = runContext(process.env, { stage: 'release', image: arg('image', null) || null });
  const report = buildReport({
    id: 'G10',
    gate: GATES.G10,
    result,
    ctx,
    startedAt: arg('started', now),
    finishedAt: now,
    toolVersion: process.env.ROLLOUTS_VERSION || null,
    logFile: path.join(REPORT_DIR, 'G10.log'),
  });
  report.g10 = {
    package_sha256: arg('package-sha', null) || null,
    trigger: planResult,
    skip_g7: arg('skip-g7') === '1',
    fault_rate: Number(faultRate),
    fault_statuses: g10.FAULT_PHASES.filter((f) => f.status).map((f) => f.status),
    fault_bodies: g10.FAULT_PHASES.filter((f) => f.body).map((f) => f.body),
    // correção 8: o contrato de sucesso que o medidor aplicou (o do pacote do candidato)
    contract: contractInfo(arg('contract', null)),
    // correção 9: sondas de identidade (esperado do CI; candidata aceita, negativas barradas)
    identity,
    phases: { fault, fault_4xx: fault4xx, fault_body: faultBody, ok },
    series,
  };
  fs.mkdirSync(REPORT_DIR, { recursive: true });
  fs.writeFileSync(path.join(REPORT_DIR, 'G10.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(`G10 ${report.status}: ${report.measured.display}`);
  for (const e of report.errors) console.log(`  - ${e}`);
} else {
  console.error('uso: g10.js plan|render|phase|series|report ...');
  process.exit(2);
}
