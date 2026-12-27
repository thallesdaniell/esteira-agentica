'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const bf = require('../../scripts/lib/backfill');
const ev = require('../../scripts/lib/events');
const { computeDora } = require('../../scripts/lib/dora');
const { createValidator } = require('../../events/src/lib/validate.js');
const { computeDoraFromEvents } = require('../../events/src/lib/dora.js');

const root = path.resolve(__dirname, '../..');
const fx = path.join(root, 'test/fixtures');
const validate = createValidator(JSON.parse(fs.readFileSync(path.join(root, 'events/schema/event.v1.json'), 'utf8')));
const learning = {
  gates: bf.parseJsonl(fs.readFileSync(path.join(fx, 'learning-data/data/gates.jsonl'), 'utf8')),
  deploys: bf.parseJsonl(fs.readFileSync(path.join(fx, 'learning-data/data/deploys.jsonl'), 'utf8')),
};
const dora = JSON.parse(fs.readFileSync(path.join(fx, 'dora-deployments.json'), 'utf8'));
const leadHoursBySha = Object.fromEntries(dora.lead_times.map((x) => [x.sha, x.hours]));

// runs com branch incident/<run> no repositório (o script descobre pelo git; aqui a lista fixa)
const INCIDENT_RUNS = ['50203992290', '50268876275', '50281090895', '50343176526'];

async function build() {
  const sim = { simulatedRuns: INCIDENT_RUNS };
  const gates = await bf.gateEventsFromLearning(learning.gates, { thresholds: ev.THRESHOLDS, ...sim, abortedAt: bf.abortedAtByRun(learning.deploys) });
  const deploys = await bf.deployEventsFromHistory({ deployments: dora.events, learningDeploys: learning.deploys, leadHoursBySha, ...sim });
  return [...gates, ...deploys];
}

test('backfill idempotente: mesma entrada, mesmos ids e mesmo conteúdo; nenhum id repetido', async () => {
  const a = await build();
  const b = await build();
  assert.deepEqual(a, b);
  assert.equal(new Set(a.map((e) => e.id)).size, a.length);
  for (const e of a) assert.deepEqual(validate(e), { ok: true }, `${e.type} ${e.id}`);
});

test('backfill: o NDJSON usado pelo teste do Worker está em dia com o código', () => {
  const out = path.join(require('node:os').tmpdir(), `backfill-${process.pid}.ndjson`);
  const r = spawnSync(process.execPath, [path.join(root, 'scripts/backfill-events.js'), '--learning-dir', path.join(fx, 'learning-data'), '--deployments-json', path.join(fx, 'dora-deployments.json'), '--incident-runs', INCIDENT_RUNS.join(','), '--out', out], { encoding: 'utf8', env: { ...process.env, GITHUB_REPOSITORY: '' } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(out, 'utf8'), fs.readFileSync(path.join(root, 'events/test/fixtures/backfill.ndjson'), 'utf8'),
    `regenere: node scripts/backfill-events.js --learning-dir test/fixtures/learning-data --deployments-json test/fixtures/dora-deployments.json --incident-runs ${INCIDENT_RUNS.join(',')} --out events/test/fixtures/backfill.ndjson`);
});

test('gate do learning-data recebe o MESMO id que o emit-event daria ao mesmo gate', async () => {
  const line = learning.gates.find((l) => l.stage === 'pr');
  const [fromBackfill] = await bf.gateEventsFromLearning([line]);
  const live = await ev.gateEventFromReport({
    gate: line.gate, status: line.status, stage: line.stage, measured: { value: line.measured_value },
    context: { repository: line.repository, commit: line.commit, run_id: line.run_id, run_attempt: line.run_attempt, workflow: 'pr.yml' },
    finished_at: line.date,
  });
  assert.equal(fromBackfill.id, live.id);
  assert.equal(fromBackfill.data.backfill, true);
});

test('backfill de deploys: rollback (fato) + deploy.finished com a taxa, restored_at e o ponteiro; lead time do dora.json', async () => {
  const evs = await build();
  const rb = evs.filter((e) => e.type === 'deploy.rollback');
  assert.ok(rb.length >= 3);
  const withRestore = evs.find((e) => e.type === 'deploy.finished' && e.data.result === 'aborted' && e.data.restored_at);
  assert.equal(withRestore.data.error_rate, 0.593);
  const itsRollback = rb.find((e) => e.id === withRestore.data.rollback_event_id);
  assert.equal(itsRollback.deployid, withRestore.deployid);
  assert.deepEqual(Object.keys(itsRollback.data).sort(), ['backfill', 'from_version', 'threshold', 'to_version', 'trigger']);
  const fin = evs.filter((e) => e.type === 'deploy.finished');
  assert.ok(fin.every((e) => e.deployid.startsWith('gh-')));
  const ok = fin.find((e) => e.subject === '578eb6f29c94deb009ab8ca78b0f0602ff059bce' && e.data.result === 'success');
  assert.equal(ok.data.lead_time_s, Math.round(0.24 * 3600));
  assert.ok(fin.some((e) => e.data.result === 'aborted'));
});

test('backfill: deploys, rollbacks e G9 de incident/<run> saem simulados; o resto continua real', async () => {
  const evs = await build();
  const deploys = evs.filter((e) => e.type.startsWith('deploy.'));
  const sim = deploys.filter((e) => e.simulated === true);
  assert.ok(sim.length > 0);
  // todo rollback do histórico veio de incident (FAULT_RATE injetado): nenhum rollback real
  assert.ok(evs.filter((e) => e.type === 'deploy.rollback').every((e) => e.simulated === true));
  assert.ok(evs.filter((e) => e.type === 'deploy.finished' && e.data.result === 'success').every((e) => !('simulated' in e)));
  for (const e of sim) assert.ok(INCIDENT_RUNS.includes(String(e.runid)), e.deployid);
  const g9 = evs.filter((e) => e.type === 'pipeline.gate.finished' && e.data.gate === 'G9' && e.data.status === 'fail');
  assert.ok(g9.length > 0 && g9.every((e) => e.simulated === true));
  assert.ok(evs.filter((e) => e.type === 'pipeline.gate.finished' && e.data.stage !== 'deploy').every((e) => !('simulated' in e)));
});

test('backfill: G9 reprovado recebe occurred_at = abort do mesmo run (antes do rollback na linha do tempo)', async () => {
  const evs = await build();
  const run = 50281090895;
  const g9 = evs.find((e) => e.type === 'pipeline.gate.finished' && e.runid === run && e.data.gate === 'G9');
  const rb = evs.find((e) => e.type === 'deploy.rollback' && e.runid === run);
  assert.equal(g9.data.occurred_at, '2026-12-18T11:01:59.000Z');
  assert.equal(rb.time, g9.data.occurred_at);
  assert.ok(Date.parse(g9.time) > Date.parse(rb.time), 'gravado depois do abort; a ordem causal vem do occurred_at');
  // sem aborted_at no histórico (learning-data 1.0) não inventa horário
  assert.ok(evs.filter((e) => e.runid === 50203992290 && e.data.gate === 'G9').every((e) => !('occurred_at' in e.data)));
});

test('simulatedOf: run de incident ou commit de ambiente com falha injetada (prefixo)', () => {
  const sim = { simulatedRuns: new Set(['7']), simulatedCommits: new Set(['abcdef1234567890']) };
  assert.equal(bf.simulatedOf({ runId: 7 }, sim), true);
  assert.equal(bf.simulatedOf({ runId: 8, deployCommit: 'abcdef123456' }, sim), true);
  assert.equal(bf.simulatedOf({ runId: 8, deployCommit: '0123456' }, sim), false);
  assert.equal(bf.simulatedOf({ runId: 8, deployCommit: null }, sim), false);
});

test('ignora linhas inválidas e deploys sem desfecho', async () => {
  const gates = await bf.gateEventsFromLearning([
    { kind: 'deploy' }, { kind: 'gate', gate: 'X1' }, { kind: 'gate', gate: 'G1', commit: 'zz', run_id: 1 },
    { kind: 'gate', gate: 'G1', commit: 'a'.repeat(40) }, { kind: 'gate', gate: 'G1', commit: 'a'.repeat(40), run_id: 1, status: 'estranho' },
    { kind: 'gate', gate: 'G2', commit: 'a'.repeat(40), run_id: 1, status: 'error', stage: 'image', error_signature: 'nao-hex' },
  ]);
  assert.equal(gates.length, 1);
  assert.deepEqual([gates[0].data.status, gates[0].data.tool_error, gates[0].data.stage, gates[0].data.error_signature], ['fail', true, 'release', null]);
  const deps = await bf.deployEventsFromHistory({ deployments: [{ id: 1, sha: 'b'.repeat(40), created_at: '2026-12-01T00:00:00Z', state: null }, { id: 2, sha: 'nao-sha', state: 'success' }] });
  assert.deepEqual(deps.map((e) => e.type), ['deploy.started']);
  const first = await bf.deployEventsFromHistory({ deployments: [{ id: 3, sha: 'b'.repeat(40), at: '2026-12-02T00:00:00Z', started_at: '2026-12-01T23:00:00Z', state: 'success' }], firstCommitBySha: { ['b'.repeat(40)]: '2026-12-01T22:00:00Z' } });
  assert.equal(first.at(-1).data.lead_time_s, 7200);
  assert.deepEqual(bf.parseJsonl('\n{"a":1}\n\n'), [{ a: 1 }]);
});

test('normaliza GitHub Deployment da API: último status terminal, rollback e horários da descrição', () => {
  const n = bf.normalizeApiDeployment(
    { id: 9, sha: 'x', payload: { source_sha: 'a'.repeat(40), deploy_commit: 'b'.repeat(40), image: 'img' }, created_at: '2026-12-01T00:00:00Z', statuses: [{ state: 'failure', created_at: '2026-12-01T00:05:00Z', description: 'rollback G9 aborted_at=2026-12-01T00:04:00Z restored_at=2026-12-01T00:04:30Z' }] },
  );
  assert.deepEqual([n.sha, n.state, n.rollback, n.restored_at, n.deploy_commit], ['a'.repeat(40), 'failure', true, '2026-12-01T00:04:30.000Z', 'b'.repeat(40)]);
  assert.equal(bf.normalizeApiDeployment({ id: 1, sha: 's', created_at: 'c' }).state, null);
});

test('DORA dos eventos = DORA do scripts/lib/dora.js para os mesmos deploys (mesmas definições)', async () => {
  const now = new Date('2026-12-18T16:00:00Z');
  const deploys = dora.events.map((e) => ({
    commit: `gh-${e.id}`, source_commit: e.sha, status: e.rollback ? 'rollback' : e.state, simulated: e.rollback,
    started_at: e.started_at, finished_at: e.at, aborted_at: e.aborted_at, restored_at: e.restored_at,
  }));
  const firstCommitBySha = Object.fromEntries(dora.lead_times.map((x) => [x.sha, new Date(Date.parse(dora.events.find((e) => e.sha === x.sha && e.state === 'success').at) - x.hours * 3600000).toISOString()]));
  const old = computeDora({ deploys, firstCommitBySha, now, windowDays: 30 });
  // os rollbacks do histórico são todos de incident: as duas fontes os separam como simulados
  const evs = await bf.deployEventsFromHistory({ deployments: dora.events.map((e) => ({ ...e, description: e.rollback ? `incident ${e.sha.slice(0, 7)}` : undefined })), leadHoursBySha });
  const neu = computeDoraFromEvents(evs, { now, windowDays: 30 });
  const oi = old.totals.open_incident;
  // inconsistent só existe na fonte do dora.js; aqui é zero
  const { inconsistent, ...oldTotals } = old.totals;
  assert.equal(inconsistent, 0);
  assert.deepEqual(neu.totals, { ...oldTotals, open_incident: oi && { since: new Date(oi.since).toISOString(), deployment_id: oi.promotion } });
  for (const k of ['deployment_frequency', 'change_failure_rate', 'time_to_restore', 'time_to_fix']) assert.deepEqual(neu.metrics[k], old.metrics[k], k);
  assert.deepEqual(neu.simulated, old.simulated);
  assert.deepEqual(neu.sample, old.sample);
  assert.equal(neu.simulated.rollback, 3);
  assert.equal(neu.metrics.change_failure_rate.percent, 0);
  assert.equal(neu.metrics.lead_time_for_changes.samples, old.metrics.lead_time_for_changes.samples);
  assert.ok(Math.abs(neu.metrics.lead_time_for_changes.median_hours - old.metrics.lead_time_for_changes.median_hours) <= 0.01);
});

// ---------------------------------------------- dora.json no branch dora (PR #41)
test('backfill offline lê docs/dora.json do branch dora (origin/dora), não da main', () => {
  const { readDoraJson, parseDoraJson } = require('../../scripts/backfill-events');
  const calls = [];
  const fixture = fs.readFileSync(path.join(fx, 'dora-deployments.json'), 'utf8');
  const show = (ref) => (calls.push(ref), { status: 0, stdout: fixture });
  const text = readDoraJson({}, show);
  assert.deepEqual(calls, ['origin/dora:docs/dora.json']);
  const parsed = parseDoraJson(text);
  assert.equal(parsed.deployments.length, dora.events.length);
  assert.deepEqual(parsed.leadHoursBySha, leadHoursBySha);
  readDoraJson({ 'dora-ref': 'upstream/dora' }, show);
  assert.equal(calls.at(-1), 'upstream/dora:docs/dora.json');
  // ref ausente: avisa e segue só com o learning-data
  assert.equal(readDoraJson({}, () => ({ status: 128, stderr: 'fatal: invalid object name' })), null);
  assert.deepEqual(parseDoraJson(null), { deployments: [], leadHoursBySha: {}, firstCommitBySha: {} });
  // arquivo explícito continua valendo e não consulta o git
  assert.equal(readDoraJson({ 'deployments-json': path.join(fx, 'dora-deployments.json') }, () => assert.fail('não deveria ler o git')), fixture);
});

// ---------------------------------------------- dora.json por promoção assinada (correções 14 e 15)
test('backfill lê o dora.json atual: id = commit da promoção; casa com o learning-data e não perde deploy', async () => {
  const { parseDoraJson } = require('../../scripts/backfill-events');
  const sha = (c) => c.repeat(40);
  const event = (id, run, extra) => ({ id: sha(id), sha: sha('a'), run_id: run, deployment_id: null, state: 'success', inconsistent: false, rollback: false, failures: [], at: '2026-12-27T05:10:00Z', started_at: '2026-12-27T05:00:00Z', aborted_at: null, restored_at: null, simulated: false, ...extra });
  const parsed = parseDoraJson(JSON.stringify({
    events: [event('1', 71, { deployment_id: 901 }), event('2', 72), event('3', 73, { state: 'failure', failures: [{ source: 'passo' }] })],
    lead_times: [{ sha: sha('a'), hours: 0.5 }],
  }));
  assert.deepEqual(parsed.deployments.map((d) => [d.id, d.deploy_commit]), [[901, sha('1')], [null, sha('2')], [null, sha('3')]]);
  const row = (id, run, commit) => ({ kind: 'deploy', deployment_id: id, run_id: run, run_attempt: 1, deploy_commit: sha(commit), source_commit: sha('a'), status: 'success', measured_value: 0, date: '2026-12-27T05:10:00Z', workflow: 'release', repository: 'o/r' });
  const evs = await bf.deployEventsFromHistory({ ...parsed, repository: 'o/r', learningDeploys: [row(901, 71, '1'), row(902, 72, '2')], simulatedRuns: ['72'] });
  for (const e of evs) assert.deepEqual(validate(e), { ok: true }, `${e.type} ${e.deployid}`);
  const fin = evs.filter((e) => e.type === 'deploy.finished');
  // 902 veio do learning-data (mesmo run e commit); a falha só no passo do job usa o deployid do emissor
  assert.deepEqual(fin.map((e) => [e.deployid, e.data.result, e.data.lead_time_s, e.simulated === true]), [
    ['gh-901', 'success', 1800, false], ['gh-902', 'success', 1800, true], [`73-${'3'.repeat(12)}`, 'failure', null, false],
  ]);
  assert.ok(!('github_deployment_id' in fin[2].data));
});

test('backfill: os deploys de teste do QA saem simulados por policy/data/dora-simulated.json', () => {
  const { discoverSimulated } = require('../../scripts/backfill-events');
  const marks = JSON.parse(fs.readFileSync(path.join(root, 'policy/data/dora-simulated.json'), 'utf8')).dora_simulated;
  const { simulatedRuns } = discoverSimulated({});
  for (const m of marks) assert.ok(simulatedRuns.includes(String(m.run_id)), String(m.run_id));
  assert.deepEqual(discoverSimulated({ 'incident-runs': 'none' }), { simulatedRuns: [], simulatedCommits: [] });
});
