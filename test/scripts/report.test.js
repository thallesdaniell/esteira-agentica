'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { combineSteps, buildReport, blockingFailures, renderMarkdown } = require('../../scripts/lib/report');
const { runContext } = require('../../scripts/lib/context');
const { isAllowed, checkLockfileLicenses } = require('../../scripts/lib/licenses');

const gate = { name: 'Lint', blocking: true, criterion: 'zero erros', tool: 'eslint', unit: 'erros', stage: 'pr' };
const ctx = { repository: 'o/r', commit: 'abc', pr: 7, runId: 1, runAttempt: 2, workflow: 'pr', logUrl: 'https://x/job/1' };
const times = { startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:01.500Z' };

test('combineSteps: pior status vence e valores somam', () => {
  const r = combineSteps([
    { label: 'a', status: 'pass', value: 0, display: 'ok', errors: [] },
    { label: 'b', status: 'fail', value: 2, errors: ['x', 'y'] },
  ]);
  assert.equal(r.status, 'fail');
  assert.equal(r.value, 2);
  assert.equal(r.display, 'a: ok; b: 2 problema(s)');
  assert.deepEqual(r.errors, ['x', 'y']);
  assert.equal(combineSteps([]).status, 'skip');
  assert.equal(combineSteps([{ status: 'error', value: null }, { status: 'pass', value: 1 }]).value, null);
  assert.equal(combineSteps([{ status: 'error', value: null }]).display, 'ferramenta falhou');
});

test('buildReport segue o schema 1.1', () => {
  const r = buildReport({ id: 'G2', gate, result: { status: 'fail', value: 1, display: '1 erro', errors: ['a.js:3:1 eqeqeq'] }, ctx, ...times, toolVersion: 'v9', logFile: 'gates-report/G2.log' });
  assert.equal(r.schema_version, '1.1');
  assert.equal(r.gate, 'G2');
  assert.equal(r.status, 'fail');
  assert.equal(r.criterion, 'zero erros');
  assert.deepEqual(r.measured, { value: 1, unit: 'erros', display: '1 erro' });
  assert.equal(r.log_url, 'https://x/job/1');
  assert.match(r.error_signature, /^[0-9a-f]{16}$/);
  assert.equal(r.duration_ms, 1500);
  assert.equal(r.context.pr, 7);
  assert.equal(r.context.run_attempt, 2);
  assert.equal(r.context.source_commit, r.context.commit);
  assert.equal(r.context.deploy_commit, null);
  const g9 = buildReport({ id: 'G9', gate, result: { status: 'pass', value: 0 }, ctx: { ...ctx, sourceCommit: 'src', deployCommit: 'env' }, ...times });
  assert.deepEqual([g9.context.source_commit, g9.context.deploy_commit], ['src', 'env']);
});

test('runContext lê GATE_SOURCE_COMMIT e GATE_DEPLOY_COMMIT (e2e)', () => {
  const c = runContext({ GITHUB_SHA: 'env', GATE_SOURCE_COMMIT: 'src', GATE_DEPLOY_COMMIT: 'env' });
  assert.deepEqual([c.commit, c.sourceCommit, c.deployCommit], ['src', 'src', 'env']);
  const pr = runContext({ GITHUB_SHA: 'merge', GATE_COMMIT: 'head' });
  assert.deepEqual([pr.commit, pr.sourceCommit, pr.deployCommit], ['head', 'head', null]);
});

test('buildReport: gate que só avisa nunca falha e pass não tem assinatura', () => {
  const warnGate = { ...gate, blocking: false };
  assert.equal(buildReport({ id: 'W3', gate: warnGate, result: { status: 'fail', value: 1, errors: ['x'] }, ctx, ...times }).status, 'warn');
  const ok = buildReport({ id: 'G2', gate, result: { status: 'pass', value: 0, errors: [] }, ctx: {}, ...times });
  assert.equal(ok.error_signature, null);
  assert.equal(ok.log_url, null);
});

test('blockingFailures e renderMarkdown', () => {
  const pass = buildReport({ id: 'G1', gate, result: { status: 'pass', value: 100, display: '3/3' }, ctx, ...times });
  const fail = buildReport({ id: 'G6', gate: { ...gate, name: 'Segredos' }, result: { status: 'fail', value: 1, display: '1 segredo', errors: ['aws | key'] }, ctx, ...times });
  const warn = buildReport({ id: 'W2', gate: { ...gate, blocking: false }, result: { status: 'warn', value: 200, display: '200 MB', errors: ['grande'] }, ctx, ...times });
  assert.deepEqual(blockingFailures([pass, fail, warn]).map((r) => r.gate), ['G6']);
  const md = renderMarkdown([warn, fail, pass], { runUrl: 'https://run' });
  assert.match(md, /BLOQUEADO \(G6\)/);
  const rows = md.split('\n').filter((l) => /^\| \S+ [GW]\d/.test(l)).map((l) => l.match(/([GW]\d)/)[1]);
  assert.deepEqual(rows, ['G1', 'G6', 'W2']);
  assert.match(md, /aws \\\| key|aws \| key/);
  assert.match(md, /\[run\]\(https:\/\/run\)/);
  assert.match(renderMarkdown([pass]), /liberado/);
});

test('renderMarkdown resume no máximo 10 erros por gate', () => {
  const many = buildReport({ id: 'G2', gate, result: { status: 'fail', value: 12, errors: Array.from({ length: 12 }, (_, i) => `e${i}`) }, ctx, ...times });
  assert.match(renderMarkdown([many]), /mais 2/);
});

test('runContext lê variáveis do Actions', () => {
  const c = runContext({ GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '9', GITHUB_RUN_ATTEMPT: '2', GITHUB_SHA: 's', GATE_PR: '5' });
  assert.equal(c.runUrl, 'https://github.com/o/r/actions/runs/9');
  assert.equal(c.logUrl, c.runUrl);
  assert.equal(c.pr, 5);
  assert.equal(c.runAttempt, 2);
  assert.equal(c.commit, 's');
  assert.equal(runContext({}, { stage: 'x' }).stage, 'x');
  assert.equal(runContext({ GATE_COMMIT: 'head', GITHUB_SHA: 'merge' }).commit, 'head');
});

test('licenças: expressões SPDX e lockfile', () => {
  assert.ok(isAllowed('MIT'));
  assert.ok(isAllowed('(MIT OR GPL-3.0)'));
  assert.ok(!isAllowed('MIT AND GPL-3.0'));
  assert.ok(!isAllowed(undefined));
  const lock = { packages: { '': {}, 'node_modules/a': { version: '1', license: 'MIT' }, 'node_modules/b/node_modules/c': { version: '2', license: 'GPL-3.0' }, 'node_modules/d': { version: '3' } } };
  const r = checkLockfileLicenses(lock);
  assert.equal(r.status, 'warn');
  assert.deepEqual(r.errors, ['c@2 GPL-3.0', 'd@3 SEM-LICENCA']);
  assert.equal(checkLockfileLicenses({}).status, 'pass');
});
