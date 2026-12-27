'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { summarizeAnalysisRuns, numbers, toleranceOf } = require('../../scripts/lib/analysis');

const run = (name, ts, phase, metrics) => ({
  metadata: { name, creationTimestamp: ts },
  status: { phase, metricResults: metrics },
});

test('numbers extrai valores do formato do Prometheus', () => {
  assert.deepEqual(numbers('[0.0123]'), [0.0123]);
  assert.deepEqual(numbers('[NaN]'), []);
  assert.deepEqual(numbers(undefined), []);
  assert.deepEqual(numbers('1e-3'), [0.001]);
});

test('canary aprovado: erro máximo e passos', () => {
  const runs = [
    run('web-2', '2026-12-17T10:01:00Z', 'Successful', [
      { name: 'error-rate', phase: 'Successful', measurements: [{ value: '[0.02]', phase: 'Successful' }] },
      { name: 'healthz', phase: 'Successful', measurements: [{ value: 'ok', phase: 'Successful' }] },
    ]),
    run('web-1', '2026-12-17T10:00:00Z', 'Successful', [
      { name: 'error-rate', phase: 'Successful', measurements: [{ value: '[0]', phase: 'Successful' }, { value: '[0.01]', phase: 'Successful' }] },
    ]),
  ];
  const r = summarizeAnalysisRuns(runs, { outcome: 'success' });
  assert.equal(r.status, 'pass');
  assert.equal(r.value, 0.02);
  assert.equal(r.steps[0].name, 'web-1');
  assert.match(r.display, /erro máx\. 2\.00%/);
  assert.deepEqual(r.errors, []);
});

test('canary abortado: lista a métrica que falhou e conta falhas de healthz', () => {
  const runs = [
    run('web-1', '2026-12-17T10:00:00Z', 'Failed', [
      { name: 'error-rate', phase: 'Failed', message: 'limite excedido', measurements: [{ value: '[0.48]', phase: 'Failed' }] },
      { name: 'healthz', phase: 'Running', measurements: [{ value: 'erro', phase: 'Failed' }] },
    ]),
  ];
  const r = summarizeAnalysisRuns(runs, { outcome: 'failure' });
  assert.equal(r.status, 'fail');
  assert.equal(r.value, 0.48);
  assert.deepEqual(r.errors, ['passo 1: métrica error-rate failed limite excedido']);
  assert.match(r.display, /1 falha\(s\) de \/healthz/);
  assert.match(r.display, /ROLLBACK/);
});

test('falha sem AnalysisRun registrada ainda gera erro explicativo', () => {
  const r = summarizeAnalysisRuns([run('x', '2026-12-17T10:00:00Z', undefined, undefined)], { outcome: 'failure' });
  assert.equal(r.value, null);
  assert.match(r.errors[0], /abortado/);
  assert.match(r.display, /sem dados/);
});

test('correção 5/6: pares lado a lado (loadgen x app) a partir de error-rate e app-divergence (em unidades da tolerância)', () => {
  const runs = [
    run('web-1', '2026-12-17T10:00:00Z', 'Failed', [
      { name: 'error-rate', phase: 'Failed', measurements: [{ value: '[0.6]', phase: 'Failed' }] },
      // d91e2d5: o app informa ~0,2% com 60% de erro visto pelo cliente: (0.002 - 0.6) / max(0.05, 0.25 x 0.6) = -3.9867
      { name: 'app-divergence', phase: 'Failed', measurements: [{ value: '[-3.9867]', phase: 'Failed' }] },
      { name: 'healthz', phase: 'Successful', measurements: [{ value: 'ok', phase: 'Successful' }] },
    ]),
  ];
  const r = summarizeAnalysisRuns(runs, { outcome: 'failure' });
  assert.equal(r.value, 0.6);
  assert.equal(r.max_divergence, -0.598);
  assert.equal(r.max_divergence_ratio, -3.9867);
  assert.deepEqual(r.pairs, [{ step: 1, measurement: 1, loadgen: 0.6, app: 0.002, divergence: -0.598, tolerance: 0.15, ratio: -3.9867 }]);
  assert.deepEqual(r.side_by_side, ['passo 1 #1: loadgen 60.00% | app 0.20% | divergência -59.80 p.p. (tolerância 15.00 p.p., -3.99x)']);
  assert.match(r.display, /visto pelo loadgen .*divergência app x loadgen máx\. -59\.80 p\.p\. \(-3\.99x a tolerância\)/);
  assert.match(r.errors.join(), /app-divergence failed/);
});

test('correção 6: tolerância = max(5 p.p., 25% do erro do loadgen); com erro baixo vale o piso de 5 p.p.', () => {
  assert.equal(toleranceOf(0.02), 0.05);
  assert.equal(toleranceOf(0.2), 0.05);
  assert.equal(toleranceOf(0.55), 0.1375);
  assert.ok(Math.abs(toleranceOf(0.55, { abs: 0.05, rel: 0.1 }) - 0.055) < 1e-12);
  const r = summarizeAnalysisRuns([run('w', '2026-12-17T10:00:00Z', 'Successful', [
    { name: 'error-rate', phase: 'Successful', measurements: [{ value: '[0.01]' }] },
    { name: 'app-divergence', phase: 'Successful', measurements: [{ value: '[0.2]' }] },
  ])], { outcome: 'success' });
  assert.deepEqual(r.pairs[0], { step: 1, measurement: 1, loadgen: 0.01, app: 0.02, divergence: 0.01, tolerance: 0.05, ratio: 0.2 });
});

test('par sem divergência medida fica com app sem dados', () => {
  const r = summarizeAnalysisRuns([run('w', '2026-12-17T10:00:00Z', 'Successful', [{ name: 'error-rate', phase: 'Successful', measurements: [{ value: '[0]' }] }])], { outcome: 'success' });
  assert.deepEqual(r.pairs, [{ step: 1, measurement: 1, loadgen: 0, app: null, divergence: null, tolerance: 0.05, ratio: null }]);
  assert.match(r.side_by_side[0], /app sem dados \| divergência sem dados/);
  assert.equal(r.max_divergence, null);
});

test('reprovado: failed_at = completedAt da primeira AnalysisRun que falhou (sem ele, a última medição que falhou)', () => {
  const failed = run('web-2', '2026-12-17T10:01:00Z', 'Failed', [
    { name: 'error-rate', phase: 'Failed', measurements: [{ value: '[0.5]', phase: 'Failed', finishedAt: '2026-12-17T10:01:30Z' }, { value: '[0.6]', phase: 'Failed', finishedAt: '2026-12-17T10:01:40Z' }] },
  ]);
  const ok = run('web-1', '2026-12-17T10:00:00Z', 'Successful', [{ name: 'error-rate', phase: 'Successful', measurements: [{ value: '[0.01]', phase: 'Successful' }] }]);
  assert.equal(summarizeAnalysisRuns([failed, ok], { outcome: 'failure' }).failed_at, '2026-12-17T10:01:40.000Z');
  failed.status.completedAt = '2026-12-17T10:01:42Z';
  assert.equal(summarizeAnalysisRuns([failed, ok], { outcome: 'failure' }).failed_at, '2026-12-17T10:01:42.000Z');
  assert.equal(summarizeAnalysisRuns([ok], { outcome: 'success' }).failed_at, null);
  assert.equal(summarizeAnalysisRuns([run('x', '2026-12-17T10:00:00Z', 'Failed', [])], { outcome: 'failure' }).failed_at, null);
});
