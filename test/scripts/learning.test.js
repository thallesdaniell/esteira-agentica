'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { gateRecord, deployRecord, toJsonl, groupByFile, publishWithRetry } = require('../../scripts/lib/learning');

const now = new Date('2026-12-17T12:00:00Z');

const report = {
  gate: 'G6',
  stage: 'pr',
  blocking: true,
  status: 'fail',
  measured: { value: 1 },
  error_signature: 'abcd1234abcd1234',
  log_url: 'https://x',
  context: { repository: 'o/r', commit: 'c1', pr: 3, workflow: 'pr', run_id: 10, run_attempt: 2 },
};

test('gateRecord carrega data, commit, PR, gate, status, valor, assinatura e tentativa', () => {
  const r = gateRecord(report, now);
  assert.deepEqual(
    { date: r.date, commit: r.commit, pr: r.pr, gate: r.gate, status: r.status, value: r.measured_value, sig: r.error_signature, attempt: r.run_attempt, kind: r.kind },
    { date: '2026-12-17T12:00:00.000Z', commit: 'c1', pr: 3, gate: 'G6', status: 'fail', value: 1, sig: 'abcd1234abcd1234', attempt: 2, kind: 'gate' },
  );
  assert.equal(gateRecord({ gate: 'G1', status: 'pass' }, now).measured_value, null);
});

test('gate e deploy do mesmo evento levam source_commit (código) e deploy_commit (promoção)', () => {
  const g = gateRecord(report, now, { sourceCommit: 'src1', deployCommit: 'env1' });
  assert.deepEqual([g.schema_version, g.source_commit, g.deploy_commit], ['1.1', 'src1', 'env1']);
  // sem promoção (gate reprovado): deploy_commit null e source_commit cai para o commit avaliado
  const blocked = gateRecord(report, now);
  assert.deepEqual([blocked.source_commit, blocked.deploy_commit], ['c1', null]);
  // o contexto do relatório (G9 no e2e) também pode trazer os dois
  const g9 = gateRecord({ gate: 'G9', status: 'pass', context: { commit: 'src1', source_commit: 'src1', deploy_commit: 'env1' } }, now);
  assert.deepEqual([g9.source_commit, g9.deploy_commit], ['src1', 'env1']);
  const d = deployRecord({ status: 'success', sourceCommit: 'src1', deployCommit: 'env1' }, now);
  assert.deepEqual([d.commit, d.source_commit, d.deploy_commit], ['src1', 'src1', 'env1']);
});

test('deployRecord grava started_at/aborted_at/restored_at do rollback (ISO ou null)', () => {
  const r = deployRecord(
    { status: 'rollback', startedAt: '2026-12-18T10:00:00Z', abortedAt: '2026-12-18T10:00:40Z', restoredAt: '2026-12-18T10:00:45Z', message: 'x' },
    now,
  );
  assert.deepEqual([r.started_at, r.aborted_at, r.restored_at], ['2026-12-18T10:00:00.000Z', '2026-12-18T10:00:40.000Z', '2026-12-18T10:00:45.000Z']);
  const ok = deployRecord({ status: 'success', restoredAt: '', abortedAt: '?' }, now);
  assert.deepEqual([ok.started_at, ok.aborted_at, ok.restored_at], [null, null, null]);
});

test('deployRecord: success sem assinatura, rollback com assinatura estável', () => {
  const ok = deployRecord({ status: 'success', commit: 'c', value: '0.01', runAttempt: '1' }, now);
  assert.equal(ok.error_signature, null);
  assert.equal(ok.measured_value, 0.01);
  assert.equal(ok.gate, 'G9');
  const a = deployRecord({ status: 'rollback', message: 'rollback: erro máx. 0.48 em 2026-12-17T10:00:00Z' }, now);
  const b = deployRecord({ status: 'rollback', message: 'rollback: erro máx. 0.48 em 2026-12-18T11:11:11Z' }, now);
  assert.match(a.error_signature, /^[0-9a-f]{16}$/);
  assert.equal(a.error_signature, b.error_signature);
  assert.equal(deployRecord({ status: 'failure', value: '' }, now).measured_value, null);
  assert.throws(() => deployRecord({ status: 'ok' }), /inválido/);
});

test('toJsonl e groupByFile', () => {
  const g = gateRecord(report, now);
  const d = deployRecord({ status: 'success' }, now);
  const out = toJsonl([g, d]);
  assert.equal(out.split('\n').length, 3);
  assert.equal(JSON.parse(out.split('\n')[0]).gate, 'G6');
  assert.equal(toJsonl([]), '');
  const groups = groupByFile([g, d, g]);
  assert.equal(groups['data/gates.jsonl'].length, 2);
  assert.equal(groups['data/deploys.jsonl'].length, 1);
});

test('publishWithRetry refaz sync+append a cada push rejeitado', async () => {
  const calls = [];
  let pushes = 0;
  const ops = {
    sync: () => calls.push('sync'),
    append: () => calls.push('append'),
    commit: () => calls.push('commit'),
    push: () => {
      calls.push('push');
      return ++pushes >= 3;
    },
    sleep: () => calls.push('sleep'),
  };
  const attempt = await publishWithRetry(ops, {}, { baseDelayMs: 1 });
  assert.equal(attempt, 3);
  assert.deepEqual(calls.slice(0, 5), ['sync', 'append', 'commit', 'push', 'sleep']);
  assert.equal(calls.filter((c) => c === 'sync').length, 3);
});

test('publishWithRetry desiste após o limite de tentativas', async () => {
  const ops = { sync() {}, append() {}, commit() {}, push: () => false, sleep() {} };
  await assert.rejects(publishWithRetry(ops, {}, { attempts: 2, baseDelayMs: 1 }), /2 tentativas/);
});
