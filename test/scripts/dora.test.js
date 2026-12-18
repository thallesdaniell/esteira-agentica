'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { outcome, median, classify, computeDora, renderDoraMarkdown, summarizeRuns } = require('../../scripts/lib/dora');

const now = new Date('2026-12-31T00:00:00Z');
const dep = (id, sha, created, states) => ({
  id,
  sha,
  created_at: created,
  statuses: states.map(([state, at, description]) => ({ state, created_at: at, description })),
});

// Linha do tempo fixa:
// d1 success 10/12 10:10   (PR aberto 10/12 08:00 -> lead 2h10)
// d2 success 12/12 12:00   (PR aberto 11/12 12:00 -> lead 24h)
// d3 failure 13/12 10:00 rollback
// d4 failure 13/12 10:30   (mesmo incidente)
// d5 success 13/12 11:00   (recupera: 60 min desde o primeiro failure)
// d6 in_progress sem desfecho (ignorado)
// d0 success fora da janela de 30 dias
const deployments = [
  dep(1, 'a1', '2026-12-10T10:00:00Z', [['in_progress', '2026-12-10T10:00:00Z'], ['success', '2026-12-10T10:10:00Z']]),
  dep(2, 'b2', '2026-12-12T11:50:00Z', [['success', '2026-12-12T12:00:00Z']]),
  dep(3, 'c3', '2026-12-13T09:55:00Z', [['in_progress', '2026-12-13T09:55:00Z'], ['failure', '2026-12-13T10:00:00Z', 'rollback: análise falhou']]),
  dep(4, 'c3', '2026-12-13T10:25:00Z', [['error', '2026-12-13T10:30:00Z', 'timeout']]),
  dep(5, 'e5', '2026-12-13T10:55:00Z', [['success', '2026-12-13T11:00:00Z']]),
  dep(6, 'f6', '2026-12-14T10:00:00Z', [['in_progress', '2026-12-14T10:00:00Z']]),
  dep(0, 'z0', '2026-10-01T10:00:00Z', [['success', '2026-10-01T10:00:00Z']]),
];
const firstCommitBySha = { a1: '2026-12-10T08:00:00Z', b2: '2026-12-11T12:00:00Z', z0: '2026-09-30T10:00:00Z' };

test('outcome usa o último status terminal e detecta rollback', () => {
  assert.equal(outcome(deployments[0]).state, 'success');
  assert.deepEqual(
    (({ state, rollback }) => ({ state, rollback }))(outcome(deployments[2])),
    { state: 'failure', rollback: true },
  );
  assert.equal(outcome(deployments[3]).state, 'failure');
  assert.equal(outcome(deployments[3]).rollback, false);
  assert.equal(outcome(deployments[5]), null);
});

test('as quatro métricas com dados fixos', () => {
  const d = computeDora({ deployments, firstCommitBySha, now, windowDays: 30 });
  assert.deepEqual(d.totals, { deployments: 5, success: 3, failure: 2, rollback: 1, open_incident: null });
  // frequência: 3 sucessos em 30 dias
  assert.equal(d.metrics.deployment_frequency.per_day, 0.1);
  assert.equal(d.metrics.deployment_frequency.per_week, 0.7);
  // lead time: mediana de [2.1667h, 24h] = 13.08h (e5 não tem PR)
  assert.equal(d.metrics.lead_time_for_changes.samples, 2);
  assert.equal(d.metrics.lead_time_for_changes.median_hours, 13.08);
  // taxa de falha: 2 / 5
  assert.equal(d.metrics.change_failure_rate.ratio, 0.4);
  assert.equal(d.metrics.change_failure_rate.percent, 40);
  // recuperação: 13/12 10:00 -> 11:00 = 60 min, um incidente só
  assert.equal(d.metrics.time_to_restore.samples, 1);
  assert.equal(d.metrics.time_to_restore.median_minutes, 60);
  assert.equal(d.metrics.time_to_restore.class, 'alto');
});

test('incidente ainda aberto aparece no resumo', () => {
  const d = computeDora({ deployments: deployments.slice(0, 3), firstCommitBySha, now });
  assert.equal(d.totals.open_incident.deployment_id, 3);
  assert.equal(d.metrics.time_to_restore.median_hours, null);
  assert.match(renderDoraMarkdown(d), /Incidente aberto/);
});

test('sem deploys todas as métricas ficam sem dados', () => {
  const d = computeDora({ deployments: [], now });
  assert.equal(d.metrics.change_failure_rate.ratio, null);
  assert.equal(d.metrics.deployment_frequency.class, 'sem dados');
  assert.match(renderDoraMarkdown(d), /sem dados/);
});

test('median e classify', () => {
  assert.equal(median([]), null);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(classify('deployment_frequency', 2), 'elite');
  assert.equal(classify('deployment_frequency', 0.2), 'alto');
  assert.equal(classify('deployment_frequency', 0.05), 'médio');
  assert.equal(classify('deployment_frequency', 0.01), 'baixo');
  assert.equal(classify('lead_time_hours', 2), 'elite');
  assert.equal(classify('lead_time_hours', 48), 'alto');
  assert.equal(classify('lead_time_hours', 24 * 10), 'médio');
  assert.equal(classify('lead_time_hours', 24 * 60), 'baixo');
  assert.equal(classify('change_failure_rate', 0.1), 'elite');
  assert.equal(classify('change_failure_rate', 0.2), 'alto');
  assert.equal(classify('change_failure_rate', 0.4), 'médio');
  assert.equal(classify('change_failure_rate', 0.5), 'baixo');
  assert.equal(classify('time_to_restore_hours', 0.5), 'elite');
  assert.equal(classify('time_to_restore_hours', 24 * 2), 'médio');
  assert.equal(classify('time_to_restore_hours', 24 * 8), 'baixo');
  assert.equal(classify('outra', 1), 'n/a');
});

test('summarizeRuns e markdown com pipeline', () => {
  const runs = [
    { name: 'release', status: 'completed', conclusion: 'success', created_at: '2026-12-20T00:00:00Z', run_started_at: '2026-12-20T00:00:00Z', updated_at: '2026-12-20T00:10:00Z' },
    { name: 'release', status: 'completed', conclusion: 'failure', created_at: '2026-12-21T00:00:00Z', updated_at: '2026-12-21T00:04:00Z' },
    { name: 'pr', status: 'in_progress', created_at: '2026-12-21T00:00:00Z', updated_at: '2026-12-21T00:01:00Z' },
    { name: 'pr', status: 'completed', conclusion: 'success', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:01:00Z' },
  ];
  const s = summarizeRuns(runs, { now });
  assert.deepEqual(s, [{ workflow: 'release', total: 2, success: 1, median_minutes: 7 }]);
  const md = renderDoraMarkdown(computeDora({ deployments, firstCommitBySha, now }), { runs: s });
  assert.match(md, /\| release \| 2 \| 1 \| 7 min \|/);
  assert.match(md, /\(rollback\)/);
});
