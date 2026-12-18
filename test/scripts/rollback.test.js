'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { rollbackState } = require('../../scripts/lib/rollback');

const rollout = (status) => ({ kind: 'Rollout', spec: { replicas: 5 }, status });
const rs = (hash, replicas, readyReplicas) => ({ kind: 'ReplicaSet', metadata: { labels: { 'rollouts-pod-template-hash': hash } }, status: { replicas, readyReplicas } });
const aborted = { abort: true, abortedAt: '2026-12-18T10:22:57Z', stableRS: 'old' };

test('rollback concluído: abortado, estável com 5/5 prontas e canary zerado', () => {
  const s = rollbackState({ items: [rollout(aborted), rs('old', 5, 5), rs('new', 0, 0)] }, 'old');
  assert.deepEqual(s, { aborted: true, aborted_at: '2026-12-18T10:22:57Z', stable_ready: 5, desired: 5, canary_replicas: 0, restored: true });
});

test('ainda não restaurado: canary com réplica, estável incompleta ou sem abort', () => {
  assert.equal(rollbackState({ items: [rollout(aborted), rs('old', 5, 5), rs('new', 1, 1)] }, 'old').restored, false);
  assert.equal(rollbackState({ items: [rollout(aborted), rs('old', 5, 4), rs('new', 0, 0)] }, 'old').restored, false);
  const ok = rollbackState({ items: [rollout({ stableRS: 'old' }), rs('old', 5, 5)] }, 'old');
  assert.deepEqual([ok.restored, ok.aborted, ok.aborted_at], [false, false, null]);
  // stableRS mudou (o canary virou estável): não é rollback
  assert.equal(rollbackState({ items: [rollout({ ...aborted, stableRS: 'new' }), rs('old', 5, 5)] }, 'old').restored, false);
});

test('entrada vazia ou sem ReplicaSet da estável', () => {
  assert.equal(rollbackState(undefined, 'old').restored, false);
  const s = rollbackState({ items: [{ kind: 'Rollout', status: aborted }, { kind: 'ReplicaSet', metadata: {}, status: {} }] }, 'old');
  assert.deepEqual([s.desired, s.stable_ready, s.canary_replicas, s.restored], [1, 0, 0, false]);
});
