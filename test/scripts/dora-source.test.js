'use strict';

// Correção 13 (revalidação 12, achado 1): o learning-data aceita fast-forward de qualquer um
// com escrita, então ele é só cache. A medição de cada deploy vem do artefato
// gates-report-deploy do run que fez o deploy (API, conferido pelo digest); cache diferente
// da fonte derruba o DORA dizendo a entrada.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const src = require('../../scripts/lib/dora-source');

const REPO = 'o/r';
const NOW = new Date('2026-12-27T00:00:00Z');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsrc-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

let z = 0;
function zip(files) {
  const d = path.join(tmp, `z${++z}`);
  fs.mkdirSync(d);
  for (const [f, v] of Object.entries(files)) fs.writeFileSync(path.join(d, f), JSON.stringify(v));
  execFileSync('zip', ['-q', '-j', path.join(d, 'a.zip'), ...Object.keys(files).map((f) => path.join(d, f))]);
  return fs.readFileSync(path.join(d, 'a.zip'));
}
const sha = (b) => `sha256:${crypto.createHash('sha256').update(b).digest('hex')}`;
const g9 = (runId, status, value) => ({ gate: 'G9', status, measured: { value }, context: { run_id: runId, run_attempt: 1 } });
const deployment = (id, runId, state = 'success', description = 'canary 20/50/100 aprovado', at = '2026-12-26T10:00:00Z') => ({
  id, sha: `s${id}`, created_at: at, run_url: `https://github.com/${REPO}/actions/runs/${runId}`, statuses: [{ state, description, created_at: at }],
});
const run = (id, extra = {}) => ({ id, path: '.github/workflows/release.yml', event: 'push', head_branch: 'main', head_repository: { full_name: REPO }, status: 'completed', ...extra });
const artifact = (id, runId, buf, extra = {}) => ({ id, name: 'gates-report-deploy', digest: sha(buf), expired: false, workflow_run: { id: runId }, ...extra });

/** monta uma leitura com um artefato só; `over` troca partes */
function read(d, files, over = {}) {
  const buf = files ? zip(files) : null;
  const arts = over.artifacts || (buf ? [artifact(1, 7, buf, over.artifact)] : []);
  return src.readSource(d, { repo: REPO, run: over.run || run(7), artifacts: arts, download: async () => over.bytes || buf, windowDays: 30, now: NOW });
}

test('readSource: medição e desfecho vêm do G9.json do artefato (sem deploy.json, artefatos antigos)', async () => {
  assert.deepEqual(await read(deployment(1, 7), { 'G9.json': g9(7, 'pass', 0.01) }), { run_id: 7, status: 'success', measured_value: 0.01, verified: true });
  assert.equal((await read(deployment(1, 7, 'failure', 'rollback G9'), { 'G9.json': g9(7, 'fail', 0.58) })).status, 'rollback');
});

test('readSource: com deploy.json vale o registro do próprio deployment, mesmo com um artefato por tentativa', async () => {
  const a = zip({ 'G9.json': g9(7, 'fail', 0.5), 'deploy.json': { deployment_id: 1, run_id: 7, status: 'rollback', measured_value: 0.5 } });
  const b = zip({ 'G9.json': g9(7, 'pass', 0), 'deploy.json': { deployment_id: 2, run_id: 7, status: 'success', measured_value: 0 } });
  const opts = { repo: REPO, run: run(7), artifacts: [artifact(1, 7, a), artifact(2, 7, b)], download: async (x) => (x.id === 1 ? a : b), windowDays: 30, now: NOW };
  assert.equal((await src.readSource(deployment(1, 7, 'failure'), opts)).measured_value, 0.5);
  assert.equal((await src.readSource(deployment(2, 7), opts)).status, 'success');
  await assert.rejects(src.readSource(deployment(3, 7), opts), /deployment 3 .*nenhum artefato/);
});

test('readSource: artefato com bytes diferentes do digest da API é recusado', async () => {
  await assert.rejects(read(deployment(1, 7), { 'G9.json': g9(7, 'pass', 0) }, { bytes: zip({ 'G9.json': g9(7, 'pass', 0.9) }) }), /deployment 1 .*digest/);
});

test('readSource: artefato com G9.json de outro run é recusado', async () => {
  await assert.rejects(read(deployment(1, 7), { 'G9.json': g9(8, 'pass', 0) }), /deployment 1 .*run 8/);
});

test('readSource: só vale run do release ou do e2e-cluster na main deste repositório', async () => {
  for (const [bad, re] of [
    [{ head_branch: 'feat/x' }, /branch feat\/x/],
    [{ path: '.github/workflows/outro.yml' }, /outro\.yml/],
    [{ event: 'pull_request' }, /pull_request/],
    [{ head_repository: { full_name: 'x/fork' } }, /x\/fork/],
  ]) await assert.rejects(read(deployment(1, 7), { 'G9.json': g9(7, 'pass', 0) }, { run: run(7, bad) }), re);
  await assert.rejects(read({ ...deployment(1, 7), run_url: 'https://github.com/x/y/actions/runs/7' }, { 'G9.json': g9(7, 'pass', 0) }), /run_url/);
});

test('readSource: sem artefato só passa o primeiro deploy (sem canary), com medição nula', async () => {
  assert.deepEqual(await read(deployment(1, 7, 'success', 'primeiro deploy: Healthy (sem canary)')), { run_id: 7, status: 'success', measured_value: null, verified: true });
  await assert.rejects(read(deployment(1, 7)), /deployment 1 .*sem artefato gates-report-deploy/);
  await assert.rejects(read(deployment(1, 7), null, { run: run(7, { status: 'in_progress' }) }), /ainda em andamento/);
});

test('readSource: artefato expirado reprova dentro da janela e fica não conferido fora dela', async () => {
  const files = { 'G9.json': g9(7, 'pass', 0) };
  await assert.rejects(read(deployment(1, 7), files, { artifact: { expired: true } }), /expirado/);
  const old = deployment(1, 7, 'success', 'canary', '2026-11-01T00:00:00Z');
  assert.equal((await read(old, files, { artifact: { expired: true } })).verified, false);
});

const sources = new Map([
  [1, { run_id: 7, status: 'success', measured_value: 0.01, verified: true }],
  [2, { run_id: 8, status: 'rollback', measured_value: 0.58, verified: true }],
]);
const rec = (id, runId, status, value, extra = {}) => ({ kind: 'deploy', gate: 'G9', deployment_id: id, run_id: runId, status, measured_value: value, ...extra });
const NONE = new Map();
const good = [rec(1, 7, 'success', 0.01), rec(2, 8, 'rollback', 0.58), { kind: 'gate', gate: 'G9', run_id: 7, status: 'pass' }];

test('compareLearning: cache igual à fonte não tem erro (inconsistent vale pelo reported_status)', () => {
  assert.deepEqual(src.compareLearning(sources, good, NONE), []);
  const s = new Map([[1, { run_id: 7, status: 'success', measured_value: 0.58, verified: true }]]);
  assert.deepEqual(src.compareLearning(s, [rec(1, 7, 'inconsistent', 0.58, { reported_status: 'success' })], NONE), []);
});

test('compareLearning: medição, desfecho ou run trocados, linha a mais ou a menos: diz a entrada', () => {
  const one = (records, re) => {
    const e = src.compareLearning(sources, records, NONE);
    assert.equal(e.length, 1, e.join('\n'));
    assert.match(e[0], re);
  };
  one([rec(1, 7, 'success', 0.9), good[1]], /deployment 1 \(run 7\): measured_value 0\.9 no learning-data, 0\.01 na fonte/);
  one([good[0], rec(2, 8, 'success', 0.58)], /deployment 2 \(run 8\): status success no learning-data, rollback na fonte/);
  one([rec(1, 99, 'success', 0.01), good[1]], /deployment 1 \(run 7\): run_id 99/);
  one([good[0]], /deployment 2 \(run 8\): ausente no learning-data/);
  one([...good, rec(3, 9, 'success', 0)], /deployment 3 \(run 9\): está no learning-data e não existe/);
  // linha falsa acrescentada depois da verdadeira também é vista
  one([...good, rec(1, 7, 'success', 0.9)], /deployment 1 \(run 7\): measured_value 0\.9/);
});

test('compareLearning: deploy não conferido (fora da janela, artefato expirado) não é comparado', () => {
  assert.deepEqual(src.compareLearning(new Map([[1, { run_id: 7, status: 'success', measured_value: null, verified: false }]]), [rec(1, 7, 'success', 0.2)], NONE), []);
});

test('applySource: success com medição da fonte acima do limite conta como falha', () => {
  const ds = [deployment(1, 7), deployment(2, 8, 'failure')];
  const s = new Map([[1, { status: 'success', measured_value: 0.29 }], [2, { status: 'rollback', measured_value: 0.58 }]]);
  const out = src.applySource(ds, s, { maxErrorRate: 0.05 });
  assert.deepEqual(out.map((d) => d.inconsistent === true), [true, false]);
  assert.match(out[0].inconsistency, /0\.29 > limite 0\.05/);
});

// o ataque da revalidação 12: um fast-forward que muda `simulated` levava o DORA de 55 para 67 deploys
test('compareLearning: marcação simulated a mais ou a menos que o arquivo da main diz a entrada', () => {
  const marks = new Map([[2, { run_id: 8, note: 'qa-attack' }]]);
  const marked = { ...good[1], simulated: true, note: 'qa-attack' };
  assert.deepEqual(src.compareLearning(sources, [good[0], marked], marks), []);
  assert.deepEqual(src.compareLearning(sources, good, marks), ['deployment 2 (run 8): simulated false no learning-data, true na fonte (policy/data/dora-simulated.json)']);
  assert.deepEqual(src.compareLearning(sources, [{ ...good[0], simulated: true }, marked], marks), ['deployment 1 (run 7): simulated true no learning-data, false na fonte (policy/data/dora-simulated.json)']);
  assert.equal(src.compareLearning(sources, [good[0], { ...marked, simulated: 'true' }], marks).length, 1, 'só o booleano true vale');
  // vale também para o deploy cuja medição não dá mais para conferir
  assert.equal(src.compareLearning(new Map([[1, { run_id: 7, status: 'success', measured_value: null, verified: false }]]), [{ ...good[0], simulated: true }], NONE).length, 1);
});

test('compareLearning: entrada do arquivo sem deploy no GitHub ou com outro run reprova', () => {
  assert.match(src.compareLearning(sources, good, new Map([[99, { run_id: 1, note: 'x' }]])).join(), /deployment 99 \(run 1\): está em policy\/data\/dora-simulated\.json e não existe/);
  const e = src.compareLearning(sources, [good[0], { ...good[1], simulated: true }], new Map([[2, { run_id: 1, note: 'x' }]]));
  assert.match(e.join(), /deployment 2 \(run 8\): run_id 1 em policy\/data\/dora-simulated\.json/);
});

test('parseMarks: lê o arquivo versionado (12 aprovadas) e recusa entrada incompleta ou repetida', () => {
  const file = path.resolve(__dirname, '../../policy/data/dora-simulated.json');
  assert.equal(src.parseMarks(fs.readFileSync(file, 'utf8')).size, 12);
  const ok = { deployment_id: 1, run_id: 7, source_commit: 'a'.repeat(40), note: 'qa-attack' };
  const doc = (...list) => JSON.stringify({ dora_simulated: list });
  assert.deepEqual(src.parseMarks(doc(ok)), new Map([[1, ok]]));
  for (const k of Object.keys(ok)) assert.throws(() => src.parseMarks(doc({ ...ok, [k]: undefined })), new RegExp(k));
  assert.throws(() => src.parseMarks(doc(ok, ok)), /repetido/);
  assert.throws(() => src.parseMarks('{}'), /dora_simulated/);
});

test('dora-simulated.json é máquina protegida e o dora.js só tira simulated dele', () => {
  assert.equal(require('../../scripts/lib/perimeter').classify('policy/data/dora-simulated.json'), 'protected');
  const js = fs.readFileSync(path.resolve(__dirname, '../../scripts/dora.js'), 'utf8');
  assert.doesNotMatch(js, /\.simulated\b/);
  assert.match(js, /parseMarks\(/);
});
