'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawnSync, spawn } = require('node:child_process');
const ev = require('../../scripts/lib/events');
const { buildReport } = require('../../scripts/lib/report');
const { createValidator } = require('../../events/src/lib/validate.js');
const { COVERAGE_MIN, IMAGE_MAX_MB } = require('../../scripts/gates-catalog');

const root = path.resolve(__dirname, '../..');
// o MESMO arquivo de schema que o Worker usa
const schema = JSON.parse(fs.readFileSync(path.join(root, 'events/schema/event.v1.json'), 'utf8'));
const validate = createValidator(schema);
const SHA = 'c'.repeat(40);

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'events-test-'));
}

function report(id, status, over = {}) {
  return buildReport({
    id,
    gate: { name: `gate ${id}`, blocking: true, criterion: `critério ${id}`, unit: 'erros', tool: 'x' },
    result: { status, value: status === 'pass' ? 0 : 3, display: status === 'pass' ? 'ok' : '3 problema(s)', errors: status === 'pass' ? [] : ['no-unused-vars src/a.js', 'eqeqeq src/b.js'] },
    ctx: { repository: 'dono/esteira', commit: SHA, pr: 5, workflow: 'pr', runId: 77, runAttempt: 1, stage: 'pr', logUrl: 'https://github.com/dono/esteira/actions/runs/77/job/1' },
    startedAt: '2026-12-18T10:00:00.000Z',
    finishedAt: '2026-12-18T10:00:02.500Z',
    ...over,
  });
}

/** Servidor HTTP local que imita POST /events (status configurável). */
function fakeBase(statuses = [202]) {
  const received = [];
  let i = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const status = statuses[Math.min(i++, statuses.length - 1)];
      received.push({ auth: req.headers.authorization, url: req.url, body: JSON.parse(body || 'null') });
      res.writeHead(status, { 'content-type': 'application/json' });
      const n = Array.isArray(received.at(-1).body) ? received.at(-1).body.length : 1;
      const conflict = { error: 'id já gravado com outro conteúdo', accepted: n, written: n - 1, ignored: 0, conflicts: [{ index: 0, id: 'abc', type: 'pipeline.gate.finished' }] };
      res.end(JSON.stringify(status < 300 ? { accepted: n, written: n, ignored: 0 } : status === 409 ? conflict : { error: 'x', field: 'data.gate' }));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, received, url: `http://127.0.0.1:${server.address().port}` })));
}

const quiet = { log: () => {} };

test('gates-report -> pipeline.gate.finished válido no schema do Worker', async () => {
  const e = await ev.gateEventFromReport(report('G2', 'fail'), { evidenceUrl: 'https://github.com/dono/esteira/actions/runs/77/artifacts/9' });
  assert.deepEqual(validate(e), { ok: true });
  assert.equal(e.type, 'pipeline.gate.finished');
  assert.equal(e.subject, SHA);
  assert.equal(e.pr, 5);
  assert.equal(e.runid, 77);
  assert.equal(e.data.status, 'fail');
  assert.equal(e.data.reason, '3 problema(s): no-unused-vars src/a.js; eqeqeq src/b.js');
  assert.equal(e.data.duration_s, 2.5);
  assert.equal(e.data.evidence_url, 'https://github.com/dono/esteira/actions/runs/77/artifacts/9');
  assert.match(e.data.error_signature, /^[0-9a-f]{16}$/);
  // id determinístico: mesmo run + gate = mesmo id
  assert.equal((await ev.gateEventFromReport(report('G2', 'fail'))).id, e.id);
  assert.notEqual((await ev.gateEventFromReport(report('G3', 'fail'))).id, e.id);
});

test('status error vira fail com tool_error; limiares numéricos batem com o catálogo', async () => {
  const e = await ev.gateEventFromReport(report('G4', 'error'));
  assert.equal(e.data.status, 'fail');
  assert.equal(e.data.tool_error, true);
  assert.equal(ev.THRESHOLDS.G3, COVERAGE_MIN);
  assert.equal(ev.THRESHOLDS.W2, IMAGE_MAX_MB);
  assert.equal(ev.gateThreshold({ gate: 'G1', criterion: 'todos' }), 'todos');
  assert.equal(ev.gateThreshold({ gate: 'G1' }), null);
  assert.equal(ev.gateReason({ gate: 'G5', status: 'fail', errors: [] }), 'G5 fail');
  assert.deepEqual(validate(e), { ok: true });
});

test('schema: rejeita campo faltando, tipo reservado e envelope incompleto (dizendo o campo)', async () => {
  const e = await ev.gateEventFromReport(report('G1', 'pass'));
  const semGate = structuredClone(e);
  delete semGate.data.gate;
  assert.equal(validate(semGate).field, 'data.gate');
  assert.equal(validate({ ...e, type: 'ai.recommendation' }).field, 'type');
  const semTime = structuredClone(e);
  delete semTime.time;
  assert.equal(validate(semTime).field, 'time');
  assert.equal(validate([]).ok, false);
  const deploy = await ev.shared.deployStarted({ ctx: { repository: 'd/r', runId: 1 }, time: new Date(), subject: SHA, data: { version: 'v', image_digest: null, source_commit: SHA, deploy_commit: null } });
  assert.equal(validate(deploy).field, 'deployid');
});

test('AnalysisRuns -> etapas 20/50/100 com taxa de erro e /healthz', () => {
  const run = (name, at, phase, errVals, hz = ['Successful']) => ({
    metadata: { name, creationTimestamp: at },
    status: { phase, completedAt: at, metricResults: [{ name: 'error-rate', measurements: errVals.map((v) => ({ value: v })) }, { name: 'healthz', measurements: hz.map((p) => ({ phase: p })) }] },
  });
  const list = { items: [run('b', '2026-12-18T11:01:00Z', 'Failed', ['[0.2]', '[0.593]'], ['Successful', 'Failed']), run('a', '2026-12-18T11:00:00Z', 'Successful', ['[0.01]']), run('old', '2026-12-17T00:00:00Z', 'Successful', ['[0]'])] };
  const steps = ev.canaryStepsFromAnalysisRuns(list, { since: '2026-12-18T00:00:00Z' });
  assert.equal(steps.length, 2);
  assert.deepEqual(steps.map((s) => [s.step, s.weight, s.analysis_status, s.error_rate, s.healthz]), [
    [1, 20, 'successful', 0.01, 'ok'],
    [2, 50, 'failed', 0.593, 'fail'],
  ]);
  const running = { items: [run('r', '2026-12-18T11:00:00Z', 'Running', [])] };
  assert.equal(ev.canaryStepsFromAnalysisRuns(running).length, 0);
  assert.equal(ev.canaryStepsFromAnalysisRuns({}).length, 0);
});

test('sendWithRetry: repete 5xx/rede com backoff, não repete 400', async () => {
  const sleeps = [];
  let calls = 0;
  const flaky = async () => {
    calls++;
    if (calls === 1) throw new Error('ECONNRESET');
    if (calls === 2) return new Response('{"error":"x"}', { status: 503 });
    return new Response('{"accepted":1,"written":1,"ignored":0}', { status: 202 });
  };
  const r = await ev.sendWithRetry([{}], { url: 'https://x', token: 't', fetchImpl: flaky, baseDelayMs: 10, sleepImpl: async (ms) => sleeps.push(ms) });
  assert.equal(r.ok, true);
  assert.equal(r.attempts, 3);
  assert.equal(sleeps.length, 2);
  assert.ok(sleeps[1] >= 20, 'backoff exponencial');

  let n400 = 0;
  const bad = async () => {
    n400++;
    return new Response('{"error":"evento inválido","field":"data.gate"}', { status: 400 });
  };
  const r2 = await ev.sendWithRetry([{}], { url: 'https://x', token: 't', fetchImpl: bad, sleepImpl: async () => {} });
  assert.equal(n400, 1);
  assert.equal(r2.permanent, true);
  assert.match(r2.error, /campo data\.gate/);

  assert.equal((await ev.sendWithRetry([], { token: 't' })).error, 'EVENTS_URL não configurado');
  assert.equal((await ev.sendWithRetry([], { url: 'https://x' })).error, 'EVENTS_TOKEN não configurado');
  const text = await ev.sendWithRetry([{}], { url: 'https://x', token: 't', attempts: 1, fetchImpl: async () => new Response('oops', { status: 502 }) });
  assert.match(text.error, /HTTP 502/);
});

test('falha de rede no emit-event.js NÃO quebra o job: exit 0, NDJSON gerado, aviso no summary', async () => {
  const dir = tmp();
  const reports = path.join(dir, 'gates-report');
  fs.mkdirSync(reports);
  fs.writeFileSync(path.join(reports, 'G1.json'), JSON.stringify(report('G1', 'pass')));
  fs.writeFileSync(path.join(reports, 'G2.json'), JSON.stringify(report('G2', 'fail')));
  const summaryFile = path.join(dir, 'summary.md');
  const pending = path.join(dir, 'pending');
  const r = spawnSync(process.execPath, [path.join(root, 'scripts/emit-event.js'), 'gates', '--dir', reports], {
    encoding: 'utf8',
    env: { ...process.env, EVENTS_URL: 'http://127.0.0.1:9', EVENTS_TOKEN: 't', EVENTS_RETRIES: '2', EVENTS_BACKOFF_MS: '10', EVENTS_PENDING_DIR: pending, GITHUB_STEP_SUMMARY: summaryFile, GITHUB_RUN_ID: '77', GITHUB_RUN_ATTEMPT: '1' },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /::warning title=eventos \(gates\)::base de eventos indisponível/);
  const files = fs.readdirSync(pending);
  assert.equal(files.length, 1);
  assert.match(files[0], /^gates-77-1-.*\.ndjson$/);
  const saved = ev.readNdjson(path.join(pending, files[0]));
  assert.deepEqual(saved.map((e) => e.data.gate), ['G1', 'G2']);
  assert.match(fs.readFileSync(summaryFile, 'utf8'), /Base de eventos.*indisponível/);
});

test('sem EVENTS_URL: grava NDJSON e avisa "não configurada"; erro de uso sai com 2', () => {
  const dir = tmp();
  const env = { ...process.env, EVENTS_URL: '', EVENTS_TOKEN: '', EVENTS_PENDING_DIR: dir, GITHUB_STEP_SUMMARY: '' };
  const r = spawnSync(process.execPath, [path.join(root, 'scripts/emit-event.js'), 'run-finished', '--workflow', 'pr.yml', '--conclusion', 'success', '--duration-s', '42', '--commit', SHA, '--jobs', 'gates=success'], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /não configurada/);
  const [file] = fs.readdirSync(dir);
  const [e] = ev.readNdjson(path.join(dir, file));
  assert.equal(e.type, 'pipeline.run.finished');
  assert.deepEqual(e.data.jobs, { gates: 'success' });
  assert.deepEqual(validate(e), { ok: true });
  const usage = spawnSync(process.execPath, [path.join(root, 'scripts/emit-event.js'), 'rollback'], { encoding: 'utf8', env });
  assert.equal(usage.status, 2);
  const unknown = spawnSync(process.execPath, [path.join(root, 'scripts/emit-event.js'), 'nada'], { encoding: 'utf8', env });
  assert.equal(unknown.status, 2);
});

test('reenvio do NDJSON: base volta -> envia e apaga; base fora -> mantém e avisa', async () => {
  const dir = tmp();
  const events = [await ev.gateEventFromReport(report('G1', 'pass')), await ev.gateEventFromReport(report('G2', 'fail'))];
  ev.writePending(events, { dir, label: 'gates', env: { GITHUB_RUN_ID: '1' } });
  fs.mkdirSync(path.join(dir, 'sub'));
  ev.writePending([events[0]], { dir: path.join(dir, 'sub'), label: 'x', env: {} });

  const down = await fakeBase([503]);
  const summaryFile = path.join(dir, 'summary.md');
  const r1 = await ev.resendDir(dir, { env: { EVENTS_URL: down.url, EVENTS_TOKEN: 'tok', EVENTS_RETRIES: '1', GITHUB_STEP_SUMMARY: summaryFile }, log: quiet });
  down.server.close();
  assert.equal(r1.failed.length, 2);
  assert.equal(ev.listNdjson(dir).length, 2);
  assert.match(fs.readFileSync(summaryFile, 'utf8'), /continuam pendentes/);

  const up = await fakeBase([202]);
  const r2 = await ev.resendDir(dir, { env: { EVENTS_URL: up.url, EVENTS_TOKEN: 'tok', GITHUB_STEP_SUMMARY: summaryFile }, log: quiet });
  up.server.close();
  assert.deepEqual([r2.files, r2.sent, r2.failed.length], [2, 3, 0]);
  assert.equal(ev.listNdjson(dir).length, 0);
  assert.equal(up.received[0].auth, 'Bearer tok');
  assert.equal(up.received[0].url, '/events');
  assert.match(fs.readFileSync(summaryFile, 'utf8'), /reenviado/);
  assert.equal((await ev.resendDir(path.join(dir, 'nao-existe'), { env: {}, log: quiet })).files, 0);
});

test('CLI resend contra uma base local (processo separado)', async () => {
  const dir = tmp();
  ev.writePending([await ev.gateEventFromReport(report('G1', 'pass'))], { dir, label: 'gates', env: {} });
  const up = await fakeBase([202]);
  const child = spawn(process.execPath, [path.join(root, 'scripts/emit-event.js'), 'resend', '--dir', dir], { env: { ...process.env, EVENTS_URL: up.url, EVENTS_TOKEN: 'tok' } });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  const code = await new Promise((resolve) => child.on('close', resolve));
  up.server.close();
  assert.equal(code, 0);
  assert.match(out, /reenvio: 1 evento\(s\) de 1 arquivo\(s\); pendentes: 0/);
});

test('409 (id com outro conteúdo): sem retry, sem pendente, aviso no summary; no reenvio o arquivo sai da fila', async () => {
  const dir = tmp();
  const summaryFile = path.join(dir, 'summary.md');
  const lines = [];
  const base = await fakeBase([409]);
  const e = await ev.gateEventFromReport(report('G1', 'pass'));
  const r = await ev.deliver([e], { env: { EVENTS_URL: base.url, EVENTS_TOKEN: 't', EVENTS_PENDING_DIR: dir, GITHUB_STEP_SUMMARY: summaryFile }, log: { log: (m) => lines.push(m) } });
  assert.deepEqual([r.ok, r.conflict, r.conflicts], [false, true, ['pipeline.gate.finished abc']]);
  assert.equal(base.received.length, 1); // não repete
  assert.equal(ev.listNdjson(dir).length, 0); // não vira pendente
  assert.match(lines.join('\n'), /::warning title=eventos \(events\)::1 evento\(s\) recusado\(s\) por conflito de id/);
  assert.match(fs.readFileSync(summaryFile, 'utf8'), /event_repeats/);

  ev.writePending([e], { dir, label: 'gates', env: {} });
  const r2 = await ev.resendDir(dir, { env: { EVENTS_URL: base.url, EVENTS_TOKEN: 't', EVENTS_RETRIES: '1' }, log: quiet });
  base.server.close();
  assert.deepEqual([r2.failed.length, r2.conflicts, ev.listNdjson(dir).length], [0, 1, 0]);
});

test('deliver: envia quando a base responde; evento fora do schema vai para NDJSON separado', async () => {
  const dir = tmp();
  const up = await fakeBase([202]);
  const good = await ev.gateEventFromReport(report('G1', 'pass'));
  const bad = { ...good, id: 'x'.repeat(10), data: { ...good.data, status: 'talvez' } };
  const r = await ev.deliver([good, bad], { env: { EVENTS_URL: up.url, EVENTS_TOKEN: 't', EVENTS_PENDING_DIR: dir }, log: quiet });
  up.server.close();
  assert.equal(r.ok, true);
  assert.equal(up.received[0].body.length, 1);
  const files = fs.readdirSync(dir);
  assert.equal(files.length, 1);
  assert.match(files[0], /^invalid-events-/);
  assert.deepEqual(await ev.deliver([], { env: {}, log: quiet }), { ok: true, sent: 0, invalid: 0 });
});

test('emit-event: deploy-started, canary, rollback e deploy-finished (dry-run) passam no schema', async () => {
  const dir = tmp();
  const runs = path.join(dir, 'runs.json');
  fs.writeFileSync(runs, JSON.stringify({ items: [{ metadata: { name: 'a', creationTimestamp: '2026-12-18T11:00:00Z' }, status: { phase: 'Successful', metricResults: [{ name: 'error-rate', measurements: [{ value: '[0.01]' }] }] } }] }));
  const env = { ...process.env, GITHUB_REPOSITORY: 'dono/esteira', GITHUB_RUN_ID: '500', GITHUB_RUN_ATTEMPT: '1', GITHUB_WORKFLOW_REF: 'dono/esteira/.github/workflows/release.yml@refs/heads/main' };
  const D = 'd'.repeat(40);
  const id = spawnSync(process.execPath, [path.join(root, 'scripts/emit-event.js'), 'deploy-id', '--run-id', '500', '--deploy-commit', D], { encoding: 'utf8', env }).stdout;
  assert.equal(id, `500-${D.slice(0, 12)}`);
  const run = (...a) => {
    const r = spawnSync(process.execPath, [path.join(root, 'scripts/emit-event.js'), ...a, '--dry-run'], { encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    return r.stdout.trim().split('\n').map((l) => JSON.parse(l));
  };
  const all = [
    ...run('deploy-started', '--deploy-id', id, '--source-commit', SHA, '--deploy-commit', D, '--image', `ghcr.io/x@sha256:${'e'.repeat(64)}`),
    ...run('canary', '--deploy-id', id, '--source-commit', SHA, '--runs', runs),
    ...run('rollback', '--deploy-id', id, '--source-commit', SHA, '--from', 'a', '--to', 'b', '--aborted-at', '2026-12-18T11:01:59Z'),
    ...run('deploy-finished', '--deploy-id', id, '--source-commit', SHA, '--result', 'success', '--lead-time-s', '600', '--started-at', '2026-12-18T11:00:00Z', '--github-deployment-id', '123'),
    ...run('deploy-finished', '--deploy-id', id, '--source-commit', SHA, '--result', 'aborted', '--error-rate', '0.4', '--restored-at', '2026-12-18T11:02:03Z', '--rollback'),
  ];
  for (const e of all) assert.deepEqual(validate(e), { ok: true }, e.type);
  assert.equal(all[0].data.image_digest, `sha256:${'e'.repeat(64)}`);
  assert.equal(all[0].source, 'https://github.com/dono/esteira/actions/workflows/release.yml');
  // canary: o fato (mesmo corpo que o Argo manda) + a medição do runner, que aponta para ele
  assert.deepEqual([all[1].type, all[2].type], ['deploy.canary.step', 'deploy.canary.measured']);
  assert.deepEqual(all[1].data, { step: 1, weight: 20, analysis_status: 'successful', threshold: 0.05 });
  assert.equal(all[2].data.error_rate, 0.01);
  assert.equal(all[2].data.step_event_id, all[1].id);
  assert.deepEqual(all[3].data, { trigger: 'G9', threshold: 0.05, from_version: 'a', to_version: 'b' });
  assert.equal(all[3].time, '2026-12-18T11:01:59.000Z');
  assert.equal(all[4].data.lead_time_s, 600);
  assert.equal(all[4].data.github_deployment_id, 123);
  assert.equal(all[4].data.rollback_event_id, undefined);
  assert.deepEqual([all[5].data.rollback_event_id, all[5].data.error_rate, all[5].data.restored_at], [all[3].id, 0.4, '2026-12-18T11:02:03.000Z']);
  assert.equal(all.every((e) => e.deployid === id), true);
});

test('contexto do run e utilitários', () => {
  assert.equal(ev.workflowFile('o/r/.github/workflows/pr.yml@refs/pull/1/merge'), 'pr.yml');
  assert.equal(ev.workflowFile(''), null);
  const c = ev.eventContext({ GITHUB_REPOSITORY: 'o/r', GITHUB_WORKFLOW: 'pr', GITHUB_RUN_ID: '1', GATE_PR: '3' });
  assert.deepEqual([c.workflow, c.runId, c.pr], ['pr', '1', '3']);
  assert.equal(ev.runUrl({}), null);
  assert.equal(ev.toNdjson([]), '');
  assert.equal(ev.splitValid([{}]).invalid.length, 1);
});

test('docs/events.md: todo exemplo JSON passa no schema e cobre todos os tipos', () => {
  const md = fs.readFileSync(path.join(root, 'docs/events.md'), 'utf8');
  const blocks = [...md.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]));
  assert.deepEqual(blocks.map((e) => e.type).sort(), schema.properties.type.enum.slice().sort());
  for (const e of blocks) assert.deepEqual(validate(e), { ok: true }, e.type);
});

test('G9 leva occurred_at (hora em que a AnalysisRun falhou) e EVENTS_SIMULATED=1 marca simulated=true', async () => {
  const r = { ...report('G9', 'fail'), stage: 'deploy', occurred_at: '2026-12-18T11:01:50Z' };
  const e = await ev.gateEventFromReport(r, { ctx: ev.eventContext({ EVENTS_SIMULATED: '1', GITHUB_RUN_ID: '77' }) });
  assert.deepEqual(validate(e), { ok: true });
  assert.equal(e.data.occurred_at, '2026-12-18T11:01:50.000Z');
  assert.equal(e.simulated, true);
  // real: sem o atributo (corpo dos eventos reais não muda); data inválida não vira occurred_at
  const real = await ev.gateEventFromReport({ ...r, occurred_at: 'quando?' }, { ctx: ev.eventContext({ GITHUB_RUN_ID: '77' }) });
  assert.equal('simulated' in real, false);
  assert.equal('occurred_at' in real.data, false);
  assert.equal(ev.isSimulated({ EVENTS_SIMULATED: 'true' }), true);
  assert.equal(ev.isSimulated({ EVENTS_SIMULATED: '0' }), false);
  // schema: simulated é boolean (extensão aditiva, schemaversion continua "1")
  assert.equal(validate({ ...e, simulated: 'sim' }).ok, false);
  assert.equal(e.schemaversion, '1');
});

// ------------------------------------------------ G10 (extensão aditiva do schema v1)
test('G10: G10.json do release vira pipeline.gate.finished válido; G11 continua fora do schema', async () => {
  const dir = tmp();
  const r = report('G10', 'fail', {
    ctx: { repository: 'dono/esteira', commit: SHA, workflow: 'release', runId: 88, runAttempt: 2, stage: 'release', logUrl: 'https://github.com/dono/esteira/actions/runs/88/job/3' },
  });
  r.measured = { value: 0.0021, unit: 'fração', display: 'o loadgen viu 0.21% de erro na fase com falha' };
  r.errors = ['fase falha: canary chegou a 100% (deveria abortar)'];
  r.g10 = { fault_rate: 0.5, fault_statuses: [500, 404] };
  fs.writeFileSync(path.join(dir, 'G10.json'), JSON.stringify(r));
  fs.writeFileSync(path.join(dir, 'G1.json'), JSON.stringify(report('G1', 'pass')));
  const reports = ev.readGateReports(dir);
  assert.deepEqual(reports.map((x) => x.gate), ['G1', 'G10']);
  const e = await ev.gateEventFromReport(reports[1], { evidenceUrl: 'https://github.com/dono/esteira/actions/runs/88/artifacts/12' });
  assert.deepEqual(validate(e), { ok: true });
  assert.deepEqual([e.data.gate, e.data.status, e.data.stage, e.runattempt], ['G10', 'fail', 'release', 2]);
  assert.equal(e.data.measured, 0.0021);
  assert.match(e.data.reason, /deveria abortar/);
  assert.equal(e.data.evidence_url, 'https://github.com/dono/esteira/actions/runs/88/artifacts/12');
  // id determinístico próprio (não colide com o G1 do mesmo run)
  assert.notEqual(e.id, (await ev.gateEventFromReport(reports[0])).id);
  for (const gate of ['G11', 'G0', 'W4']) {
    const bad = structuredClone(e);
    bad.data.gate = gate;
    assert.equal(validate(bad).field, 'data.gate', gate);
  }
});

test('G10: backfill importa a linha G10 do learning-data com o mesmo id do emissor', async () => {
  const bf = require('../../scripts/lib/backfill');
  const line = { kind: 'gate', gate: 'G10', status: 'pass', stage: 'release', measured_value: 0.55, repository: 'dono/esteira', commit: SHA, run_id: 51970071377, run_attempt: 1, workflow: 'release', date: '2026-12-26T10:00:00Z' };
  const [fromBackfill] = await bf.gateEventsFromLearning([line, { ...line, gate: 'G11' }]);
  assert.equal(fromBackfill.data.gate, 'G10');
  assert.deepEqual(validate(fromBackfill), { ok: true });
  const live = await ev.gateEventFromReport({ gate: 'G10', status: 'pass', stage: 'release', measured: { value: 0.55 }, context: { repository: line.repository, commit: SHA, run_id: line.run_id, run_attempt: 1, workflow: 'release.yml' }, finished_at: line.date });
  assert.equal(fromBackfill.id, live.id);
});

test('G10: o job events do release baixa o artifact do G10 da tentativa usada e o emite', () => {
  const wf = fs.readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8');
  const events = wf.slice(wf.indexOf('\n  events:\n'));
  assert.match(events, /needs: \[gates, image, g10, promote, e2e\]/);
  assert.match(events, /name: \$\{\{ needs\.g10\.outputs\.report_artifact \}\}\n\s+path: reports\/g10/);
  assert.match(events, /node scripts\/emit-event\.js gates --dir reports\/g10 \\\n\s+--source-commit "\$GITHUB_SHA" --deploy-commit "\$\{DEPLOY_COMMIT:-\}" --evidence-url "\$\{EVIDENCE_G10:-\}"/);
  assert.match(events, /EVIDENCE_G10: \$\{\{ needs\.g10\.outputs\.evidence_url \}\}/);
  assert.match(wf, /evidence_url: \$\{\{ steps\.evidence\.outputs\.artifact-url \}\}[^]*name=gates-report-g10-a/);
});
