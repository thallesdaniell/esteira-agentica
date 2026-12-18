'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { summarizeAnalysisRuns, numbers } = require('../../scripts/lib/analysis');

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
