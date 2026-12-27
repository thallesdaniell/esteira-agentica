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
  assert.deepEqual([g.schema_version, g.source_commit, g.deploy_commit], ['1.2', 'src1', 'env1']);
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

// ------------------------------------------------------------ correção 4: status recalculado e registros de teste
const { reconcile, markSimulated, parseJsonl } = require('../../scripts/lib/learning');

// linha real do incidente 50450203619 (revalidação 3 do QA): "success" com 58% de erro
const incidentLine = {
  schema_version: '1.1', kind: 'deploy', commit: '38c1e79ddb9c2992883fc56601ae8fcf0cb6584c', source_commit: '38c1e79ddb9c2992883fc56601ae8fcf0cb6584c',
  workflow: 'e2e-cluster', run_id: 50450203619, gate: 'G9', blocking: true, status: 'success', measured_value: 0.5833, deployment_id: 8682259287,
};

test('reconcile: G9 "success" com measured_value acima do limite vira inconsistent (incidente 50450203619)', () => {
  const r = reconcile(incidentLine, { maxErrorRate: 0.05 });
  assert.equal(r.status, 'inconsistent');
  assert.equal(r.reported_status, 'success');
  assert.match(r.inconsistency, /measured_value 0.5833 > limite 0.05/);
  // gate G9 "pass" com a medição acima do limite também
  assert.equal(reconcile({ kind: 'gate', gate: 'G9', status: 'pass', measured_value: 0.29 }, { maxErrorRate: 0.05 }).status, 'inconsistent');
});

test('reconcile: não mexe no que é coerente, em outros gates ou sem medição/limite', () => {
  const ok = { kind: 'deploy', gate: 'G9', status: 'success', measured_value: 0.02 };
  assert.equal(reconcile(ok, { maxErrorRate: 0.05 }), ok);
  assert.equal(reconcile({ ...ok, measured_value: 0.05 }, { maxErrorRate: 0.05 }).status, 'success'); // limite inclusivo (<=)
  const rb = { kind: 'deploy', gate: 'G9', status: 'rollback', measured_value: 0.5 };
  assert.equal(reconcile(rb, { maxErrorRate: 0.05 }), rb);
  // falha com medição baixa NÃO é inconsistente (healthz ou medição com erro também reprovam)
  assert.equal(reconcile({ ...rb, measured_value: 0 }, { maxErrorRate: 0.05 }).status, 'rollback');
  assert.equal(reconcile({ kind: 'gate', gate: 'G3', status: 'pass', measured_value: 90 }, { maxErrorRate: 0.05 }).status, 'pass');
  assert.equal(reconcile({ ...ok, measured_value: null }, { maxErrorRate: 0.05 }).status, 'success');
  assert.equal(reconcile({ ...ok, measured_value: 0.9 }, {}).status, 'success');
});

test('markSimulated marca por prefixo de commit e por run_id, uma vez só (idempotente)', () => {
  const other = { kind: 'deploy', commit: 'a'.repeat(40), source_commit: 'a'.repeat(40), run_id: 1, status: 'success' };
  const releaseLine = { ...incidentLine, run_id: 50448944282, measured_value: 0 };
  const byRun = { kind: 'gate', commit: 'b'.repeat(40), run_id: 50450203619, gate: 'G9' };
  const { records, marked } = markSimulated([other, releaseLine, incidentLine, byRun], { commits: ['38c1e79'], runIds: ['50450203619'], note: 'qa-attack' });
  assert.equal(marked, 3);
  assert.equal(records[0], other);
  for (const r of records.slice(1)) assert.deepEqual([r.simulated, r.note], [true, 'qa-attack']);
  assert.equal(markSimulated(records, { commits: ['38c1e79'], runIds: [50450203619], note: 'qa-attack' }).marked, 0);
  assert.throws(() => markSimulated([], { commits: ['x'] }), /note/);
  assert.deepEqual(parseJsonl('{"a":1}\n\n{"b":2}\n'), [{ a: 1 }, { b: 2 }]);
});

test('markSimulated por deployment_id marca só o deploy, não os gates do mesmo run (0fb2abd, correção 5)', () => {
  const deploy = { kind: 'deploy', commit: '0fb2abd6234e', run_id: 50401598844, deployment_id: 8676470297, status: 'success' };
  const gate = { kind: 'gate', gate: 'G7', commit: '0fb2abd6234e', run_id: 50401598844, status: 'pass' };
  const otherDeploy = { kind: 'deploy', commit: '0fb2abd6234e', run_id: 50402975515, deployment_id: 8676562507, status: 'success' };
  const { records, marked } = markSimulated([deploy, gate, otherDeploy], { deploymentIds: ['8676470297'], note: 'qa-attack' });
  assert.equal(marked, 1);
  assert.deepEqual([records[0].simulated, records[0].note], [true, 'qa-attack']);
  assert.equal(records[1], gate);
  assert.equal(records[2], otherDeploy);
});

// correção 13: a fonte do DORA é o artefato do run; o registro do deploy vai para ele também
test('learning-append deploy --out grava em deploy.json o mesmo registro que vai para o learning-data', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { execFileSync } = require('node:child_process');
  const root = path.resolve(__dirname, '../..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lout-'));
  try {
    const out = path.join(dir, 'gates-report', 'deploy.json');
    const stdout = execFileSync('node', ['scripts/learning-append.js', 'deploy', '--status', 'success', '--commit', 'c', '--value', '0.58', '--deployment-id', '9', '--dry-run', '--out', out], { cwd: root, encoding: 'utf8' });
    const rec = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.deepEqual(rec, JSON.parse(stdout.split('\n').find((l) => l.startsWith('{'))));
    assert.deepEqual([rec.deployment_id, rec.measured_value, rec.status, rec.reported_status], [9, 0.58, 'inconsistent', 'success']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // os dois registros do e2e (primeiro deploy e canary) gravam o arquivo no artefato do run
  const e2e = fs.readFileSync(path.join(root, 'scripts/e2e.sh'), 'utf8').replace(/\\\n\s*/g, ' ');
  const calls = e2e.split('\n').filter((l) => /learning-append\.js deploy/.test(l));
  assert.equal(calls.length, 2);
  for (const l of calls) assert.match(l, /--out "\$REPORT_DIR\/deploy\.json"/);
});
