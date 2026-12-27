'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const verify = require('../../scripts/verify-events');
const shared = require('../../events/src/lib/events.js');

const root = path.resolve(__dirname, '../..');
const SHA = 'c'.repeat(40);
const DEPLOY = 'd'.repeat(40);
const STABLE = 'e'.repeat(40);
const STEPS = [{ setWeight: 20 }, { analysis: {} }, { setWeight: 50 }, { analysis: {} }, { setWeight: 100 }, { analysis: {} }];

const env = {
  ...process.env,
  GITHUB_REPOSITORY: 'dono/esteira',
  GITHUB_RUN_ID: '777',
  GITHUB_RUN_ATTEMPT: '2',
  EVENTS_WORKFLOW: 'release.yml',
  // o job de gates do PR exporta GATE_PR; o e2e (release) não tem PR, e o context do Argo também não
  GATE_PR: '',
};
const run = (e) => (...a) => spawnSync(process.execPath, [path.join(root, 'scripts/emit-event.js'), ...a], { encoding: 'utf8', env: e });

/** YAML simples (chave: "valor") que o e2e grava no ConfigMap -> objeto, como o template do Argo serializa. */
function parseContext(yaml) {
  return Object.fromEntries(yaml.trim().split('\n').map((l) => { const i = l.indexOf(': '); return [l.slice(0, i), JSON.parse(l.slice(i + 2))]; }));
}

for (const simulated of [false, true]) {
test(`runner e Argo notifications geram o MESMO id e o MESMO corpo (etapa e rollback)${simulated ? ', simulado (incident)' : ''}`, async () => {
  const emit = run(simulated ? { ...env, EVENTS_SIMULATED: '1' } : env);
  const deployId = emit('deploy-id', '--run-id', '777', '--deploy-commit', DEPLOY).stdout;
  const ctxOut = emit('argo-context', '--deploy-id', deployId, '--source-commit', SHA, '--deploy-commit', DEPLOY, '--stable-commit', STABLE);
  assert.equal(ctxOut.status, 0, ctxOut.stderr);
  const context = parseContext(ctxOut.stdout);
  assert.deepEqual(context, { deployId, runId: '777', runAttempt: '2', repository: 'dono/esteira', workflow: 'release.yml', sourceCommit: SHA, deployCommit: DEPLOY, stableCommit: STABLE, simulated: simulated ? 'true' : '' });

  // runner: AnalysisRun da etapa de 50% reprovada + rollback
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-'));
  const runs = path.join(dir, 'runs.json');
  fs.writeFileSync(runs, JSON.stringify({ items: [
    { metadata: { name: 'a1', creationTimestamp: '2026-12-18T11:00:00Z' }, status: { phase: 'Successful', completedAt: '2026-12-18T11:00:40Z', metricResults: [{ name: 'error-rate', measurements: [{ value: '[0.01]' }] }] } },
    { metadata: { name: 'a2', creationTimestamp: '2026-12-18T11:01:00Z' }, status: { phase: 'Failed', completedAt: '2026-12-18T11:01:50Z', metricResults: [{ name: 'error-rate', measurements: [{ value: '[0.593]' }] }] } },
  ] }));
  const lines = (r) => { assert.equal(r.status, 0, r.stderr); return r.stdout.trim().split('\n').map((l) => JSON.parse(l)); };
  const runner = [
    ...lines(emit('canary', '--deploy-id', deployId, '--source-commit', SHA, '--runs', runs, '--dry-run')),
    ...lines(emit('rollback', '--deploy-id', deployId, '--source-commit', SHA, '--from', DEPLOY.slice(0, 12), '--to', STABLE.slice(0, 12), '--threshold', '0.05', '--aborted-at', '2026-12-18T11:01:55Z', '--dry-run')),
  ];

  // Argo: as notificações correspondentes, com o context acima
  const body = (trigger, status) => ({ trigger, context, status, steps: STEPS });
  const argo = [
    ...(await shared.fromArgoNotification(body('on-rollout-step-completed', { currentStepIndex: 2 }), new Date('2026-12-18T11:00:41Z'))),
    ...(await shared.fromArgoNotification(body('on-analysis-run-failed', { currentStepIndex: 3 }), new Date('2026-12-18T11:01:51Z'))),
    ...(await shared.fromArgoNotification(body('on-rollout-aborted', { abortedAt: '2026-12-18T11:01:56Z' }))),
  ];
  assert.deepEqual(argo.map((e) => e.type), ['deploy.canary.step', 'deploy.canary.step', 'deploy.rollback']);
  for (const a of argo) {
    const twin = runner.find((r) => r.id === a.id);
    assert.ok(twin, `${a.type} sem par no runner`);
    assert.notEqual(twin.time, a.time); // instantes diferentes...
    assert.equal(await shared.bodyHash(twin), await shared.bodyHash(a), a.type); // ...mesmo corpo
  }
  // o runner tem também as medições, que o Argo não manda
  assert.equal(runner.filter((e) => e.type === 'deploy.canary.measured').length, 2);
  // simulated=true nas duas fontes no incident; ausente (real) no resto
  for (const x of [...runner, ...argo]) assert.equal(x.simulated, simulated ? true : undefined, x.type);
});
}

const delivery = (events, conflicts = 0) => ({ deployid: 'x', events, duplicates: 0, conflicts });
const e = (id, type, channel, repeats = []) => ({ id: id.padEnd(32, '0'), type, channel, time: 't', received_at: 't', repeats });

test('evaluate: canary e incident confirmados pelas duas fontes', () => {
  const ok = verify.evaluate(delivery([
    e('a', 'deploy.started', 'api'),
    e('b', 'deploy.canary.step', 'argo-hook', [{ outcome: 'duplicate', channel: 'api' }]),
    e('c', 'deploy.canary.measured', 'api'),
  ]), 'canary');
  assert.equal(ok.ok, true);
  assert.equal(ok.rows[1].repeats, 'duplicate:api');
  const inc = verify.evaluate(delivery([e('r', 'deploy.rollback', 'api', [{ outcome: 'duplicate', channel: 'argo-hook' }])]), 'incident');
  assert.equal(inc.ok, true);
  assert.match(verify.render(inc, { deployId: 'x', scenario: 'incident' }), /✅ deploy.rollback chegou pelas duas fontes/);
});

test('evaluate: falha sem o Argo, com conflito, ou quando a repetição foi conflito (não duplicata)', () => {
  const semArgo = verify.evaluate(delivery([e('b', 'deploy.canary.step', 'api')]), 'canary');
  assert.equal(semArgo.ok, false);
  assert.deepEqual(semArgo.checks.map((c) => c.ok), [true, false, false, true]);
  const conflito = verify.evaluate(delivery([e('b', 'deploy.canary.step', 'api', [{ outcome: 'conflict', channel: 'argo-hook' }])], 1), 'canary');
  assert.deepEqual(conflito.checks.map((c) => c.ok), [true, true, false, false]);
  assert.match(verify.render(conflito, { deployId: 'x', scenario: 'canary' }), /FALHOU/);
  assert.equal(verify.evaluate(null, 'canary').ok, false);
});

test('main: uso, repete até as notificações chegarem, grava o summary e sai 0/1', async () => {
  const logs = [];
  const log = { log: (m) => logs.push(m), error: (m) => logs.push(m) };
  assert.equal(await verify.main([], {}, { log }), 2);
  assert.equal(await verify.main(['--deploy-id', 'x', '--scenario', 'smoke'], {}, { log }), 2);
  assert.equal(await verify.main(['--deploy-id', 'x', '--scenario', 'canary'], {}, { log }), 2);

  const summary = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'verify-')), 'summary.md');
  const venv = { EVENTS_URL: 'https://base.test/', EVENTS_TOKEN: 't', GITHUB_STEP_SUMMARY: summary };
  const answers = [
    { status: 404 },
    { status: 500 },
    { status: 200, body: delivery([e('b', 'deploy.canary.step', 'api')]) },
    { status: 200, body: delivery([e('b', 'deploy.canary.step', 'api', [{ outcome: 'duplicate', channel: 'argo-hook' }])]) },
  ];
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push([url, init.headers.authorization]);
    const a = answers.shift();
    return { status: a.status, ok: a.status === 200, json: async () => a.body };
  };
  const code = await verify.main(['--deploy-id', 'run-1', '--scenario', 'canary', '--timeout-s', '60'], venv, { fetchImpl, sleep: async () => {}, log });
  assert.equal(code, 0);
  assert.equal(seen.length, 4);
  assert.deepEqual(seen[0], ['https://base.test/api/deploys/run-1/deliveries', 'Bearer t']);
  assert.match(fs.readFileSync(summary, 'utf8'), /OK: as duas fontes gravaram e a duplicata foi ignorada/);

  const never = async () => ({ status: 200, ok: true, json: async () => delivery([e('b', 'deploy.canary.step', 'api')]) });
  assert.equal(await verify.main(['--deploy-id', 'run-1', '--scenario', 'canary', '--timeout-s', '0'], venv, { fetchImpl: never, sleep: async () => {}, log }), 1);
  assert.ok(logs.some((l) => /::error title=verificação/.test(l)));
});
