'use strict';

// Correção 13 (revalidação 12, achado 1): o learning-data aceita fast-forward de qualquer um
// com escrita, então ele é só cache. A medição de cada deploy vem do artefato
// gates-report-deploy, conferido pelo digest; cache diferente da fonte derruba o DORA.
// Correção 14 (revalidação 13): o deploy é a promoção assinada de env/sandbox e o artefato é o
// do run do release que ela cita. Run avulso do e2e-cluster não conta.
// Correção 15 (revalidação 14): o desfecho também vem dos passos do job deploy, em toda tentativa.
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
const C = 'c'.repeat(40);
const S = 'a'.repeat(40);
const T0 = '2026-12-26T10:00:00.000Z';
const T1 = '2026-12-26T10:03:00.000Z';
const T2 = '2026-12-26T10:05:00.000Z';
const promotion = (extra = {}) => ({ commit: C, source_commit: S, run_id: 7, first: false, committed_at: T0, ...extra });
const g9 = (status, value, ctx = {}) => ({ gate: 'G9', status, measured: { value }, started_at: T1, finished_at: T2, context: { run_id: 7, run_attempt: 1, deploy_commit: C, source_commit: S, ...ctx } });
const dj = (status, value, extra = {}) => ({ kind: 'deploy', deployment_id: 1, run_id: 7, run_attempt: 1, deploy_commit: C, source_commit: S, status, measured_value: value, started_at: T1, date: T2, aborted_at: null, restored_at: null, ...extra });
const run = (extra = {}) => ({ id: 7, path: '.github/workflows/release.yml', event: 'push', head_branch: 'main', head_sha: S, head_repository: { full_name: REPO }, status: 'completed', conclusion: 'success', updated_at: '2026-12-26T10:06:00Z', ...extra });

const attemptOf = (kind, n = 1, step = 'E2E (aplica a imagem nova)') => ({ kind, run_attempt: n, job_id: 100 + n, step, reason: `motivo ${kind}`, started_at: T0, finished_at: T1 });

/** lê a promoção com um artefato por item de `files`; `over` troca partes */
function read(files, over = {}) {
  const bufs = files.map(zip);
  const artifacts = bufs.map((b, i) => ({ id: i, digest: sha(b), expired: false, ...over.artifact }));
  return src.readSource(over.promotion || promotion(), { repo: REPO, run: 'run' in over ? over.run : run(), artifacts, jobs: over.jobs || [attemptOf('success')], strays: over.strays, download: async (a) => over.bytes || bufs[a.id], windowDays: 30, now: NOW });
}

test('readSource: desfecho, medição e horários vêm do deploy.json do run citado', async () => {
  const d = await read([{ 'G9.json': g9('pass', 0), 'deploy.json': dj('rollback', 0.5, { aborted_at: T1, restored_at: T2 }) }]);
  assert.deepEqual([d.commit, d.status, d.measured_value, d.started_at, d.finished_at, d.aborted_at, d.restored_at, d.verified], [C, 'rollback', 0.5, T1, T2, T1, T2, true]);
  // linha inconsistent guarda o desfecho declarado
  assert.equal((await read([{ 'deploy.json': dj('inconsistent', 0.58, { reported_status: 'success' }) }])).status, 'success');
});

test('readSource: artefato anterior à correção 13 (só G9.json)', async () => {
  const d = await read([{ 'G9.json': g9('pass', 0.01) }]);
  assert.deepEqual([d.status, d.measured_value, d.started_at, d.finished_at, d.deployment_id], ['success', 0.01, T1, T2, null]);
  assert.equal((await read([{ 'G9.json': g9('fail', 0.58) }])).status, 'rollback');
});

test('readSource: um re-run verde não apaga a tentativa que falhou; artefato sem medição é ignorado', async () => {
  const d = await read([{ 'deploy.json': dj('success', 0, { run_attempt: 2 }) }, { 'deploy.json': dj('rollback', 0.5) }, { 'outro.json': {} }]);
  assert.deepEqual([d.status, d.measured_value, d.attempts.length], ['rollback', 0.5, 2]);
});

test('readSource: só vale o release da main, no source_commit que a promoção assinada cita', async () => {
  const files = [{ 'deploy.json': dj('success', 0) }];
  for (const [bad, re] of [
    [{ path: '.github/workflows/e2e-cluster.yml', event: 'workflow_dispatch' }, /e2e-cluster\.yml/],
    [{ head_branch: 'feat/x' }, /branch feat\/x/],
    [{ event: 'workflow_dispatch' }, /evento workflow_dispatch/],
    [{ head_repository: { full_name: 'x/fork' } }, /x\/fork/],
    [{ head_sha: 'b'.repeat(40) }, /não no source_commit/],
    [{ id: 8 }, /run não encontrado/],
  ]) await assert.rejects(read(files, { run: run(bad) }), re);
  await assert.rejects(read(files, { run: null }), /promoção c{12} \(run 7\): run não encontrado/);
});

test('readSource: artefato adulterado, de outro run, de outro código ou sem horário é recusado', async () => {
  await assert.rejects(read([{ 'deploy.json': dj('success', 0) }], { bytes: zip({ 'deploy.json': dj('success', 0.9) }) }), /digest/);
  await assert.rejects(read([{ 'deploy.json': dj('success', 0, { run_id: 8 }) }]), /run 8/);
  await assert.rejects(read([{ 'deploy.json': dj('success', 0, { source_commit: 'b'.repeat(40) }) }]), /source_commit/);
  await assert.rejects(read([{ 'G9.json': { ...g9('pass', 0), finished_at: undefined } }]), /não tem finished_at/);
  // artefato só de outra promoção do mesmo run (re-run completo): este deploy não tem registro
  await assert.rejects(read([{ 'deploy.json': dj('success', 0, { deploy_commit: 'd'.repeat(40) }) }]), /sem registro deste deploy/);
});

test('readSource: sem artefato só passa o primeiro deploy (previous_deploy_commit null), com os horários do commit e do run', async () => {
  const d = await read([], { promotion: promotion({ first: true }) });
  assert.deepEqual([d.status, d.measured_value, d.started_at, d.finished_at], ['success', null, T0, '2026-12-26T10:06:00Z']);
  await assert.rejects(read([]), /sem registro deste deploy no artefato gates-report-deploy/);
});

test('readSource: run em andamento ou vermelho antes de medir não tem desfecho, e diz por quê', async () => {
  const a = await read([], { run: run({ status: 'in_progress', conclusion: null }), jobs: [attemptOf('running')] });
  assert.deepEqual([a.status, a.reason], [null, 'run em andamento']);
  const b = await read([], { run: run({ conclusion: 'failure' }), jobs: [] });
  assert.equal(b.status, null);
  assert.match(b.reason, /terminou em failure sem rodar o job deploy/);
  // com medição, o desfecho vale mesmo com o run aberto (um re-run não esconde o rollback)
  assert.equal((await read([{ 'deploy.json': dj('rollback', 0.5) }], { run: run({ status: 'in_progress', conclusion: null }) })).status, 'rollback');
});

test('correção 15: job deploy que falhou depois de aplicar a imagem é falha, mesmo sem artefato e com re-run verde', async () => {
  const red = { run: run({ conclusion: 'failure' }) };
  const d = await read([], { ...red, jobs: [attemptOf('change')] });
  assert.deepEqual([d.status, d.finished_at, d.failures.map((f) => [f.source, f.run_id, f.run_attempt, f.step])], ['failure', T1, [['passo', 7, 1, 'E2E (aplica a imagem nova)']]]);
  // a tentativa 2 mediu e passou; a 1 falhou depois do apply e não publicou artefato
  const again = await read([{ 'deploy.json': dj('success', 0, { run_attempt: 2 }) }], { jobs: [attemptOf('change'), attemptOf('success', 2)] });
  assert.deepEqual([again.status, again.failures.length, again.finished_at], ['failure', 1, T1]);
  // o canary passou e um passo seguinte falhou
  assert.equal((await read([{ 'deploy.json': dj('success', 0) }], { ...red, jobs: [attemptOf('change')] })).status, 'failure');
});

test('correção 15: rollback no artefato é falha com o passo e a tentativa; os horários do rollback ficam', async () => {
  const d = await read([{ 'deploy.json': dj('rollback', 0.5, { aborted_at: T1, restored_at: T2 }) }], { run: run({ conclusion: 'failure' }), jobs: [attemptOf('change')] });
  assert.deepEqual([d.status, d.restored_at], ['rollback', T2]);
  assert.deepEqual(d.failures.map((f) => f.source), ['artefato', 'passo']);
});

test('correção 15: infra antes de aplicar a imagem não é falha de mudança e fica à parte', async () => {
  const infra = attemptOf('infra', 1, 'Base');
  const d = await read([{ 'deploy.json': dj('success', 0, { run_attempt: 2 }) }], { jobs: [infra, attemptOf('success', 2)] });
  assert.deepEqual([d.status, d.failures, d.infra.map((x) => [x.run_id, x.run_attempt, x.step])], ['success', [], [[7, 1, 'Base']]]);
  // só infra: a imagem nunca chegou ao cluster, então não há deploy para contar
  const never = await read([], { run: run({ conclusion: 'failure' }), jobs: [infra] });
  assert.deepEqual([never.status, never.infra.length], [null, 1]);
  assert.match(never.reason, /imagem nova não chegou ao cluster/);
  // um rollback medido na mesma tentativa desmente a infra
  await assert.rejects(read([{ 'deploy.json': dj('rollback', 0.5) }], { run: run({ conclusion: 'failure' }), jobs: [infra] }), /tentativa 1 .*infra.* e o artefato registra o deploy/);
});

test('correção 15: run verde sem tentativa verde do job deploy na API é recusado', async () => {
  await assert.rejects(read([{ 'deploy.json': dj('success', 0) }], { jobs: [] }), /sem job deploy/);
});

test('correção 15: rollback de um run avulso só conta se o deploy_commit for a própria promoção', async () => {
  const files = [{ 'deploy.json': dj('success', 0) }];
  const stray = { run_id: 99, run_attempt: 1, deploy_commit: C, source_commit: S, status: 'rollback', started_at: T1, finished_at: T2, aborted_at: T1, restored_at: T2 };
  const d = await read(files, { strays: [stray] });
  assert.deepEqual([d.status, d.restored_at, d.failures.map((f) => [f.source, f.run_id])], ['rollback', T2, [['incident', 99]]]);
  // o incident do e2e cria um commit filho, com o mesmo source_commit: não é a promoção
  assert.equal((await read(files, { strays: [{ ...stray, deploy_commit: 'e'.repeat(40) }] })).status, 'success');
  assert.equal((await read(files, { strays: [{ ...stray, status: 'success' }] })).status, 'success');
});

test('correção 15: readStray só lê run do e2e-cluster da main, com o digest conferido', async () => {
  const buf = zip({ 'deploy.json': dj('rollback', 0.5, { run_id: 99 }) });
  const e2e = (extra = {}) => run({ id: 99, path: '.github/workflows/e2e-cluster.yml', event: 'workflow_dispatch', ...extra });
  const go = (r, a = {}) => src.readStray(r, { repo: REPO, artifacts: [{ id: 1, digest: sha(buf), expired: false, ...a }], download: async () => buf });
  assert.deepEqual((await go(e2e())).map((x) => [x.run_id, x.deploy_commit, x.status]), [[99, C, 'rollback']]);
  assert.deepEqual(await go(e2e({ head_branch: 'feat/x' })), []);
  assert.deepEqual(await go(run({ id: 99 })), []);
  assert.deepEqual(await go(e2e(), { expired: true }), []);
  await assert.rejects(go(e2e(), { digest: 'sha256:0' }), /run 99.*digest/);
  await assert.rejects(go(e2e({ id: 98 })), /diz que é do run 99/);
});

test('correção 15: deployments em failure fora da conta aparecem com o motivo', () => {
  const P = 'd'.repeat(40);
  const dep = (id, deploy_commit, extra = {}) => ({ id, environment: 'sandbox', sha: S, created_at: T1, run_id: 50, workflow: 'e2e-cluster.yml', deploy_commit, ...extra });
  const args = {
    promotions: [{ commit: C, run_id: 7, status: 'rollback' }, { commit: P, run_id: 8, status: 'success' }],
    ignored: [{ commit: 'f'.repeat(40), reason: 'assinada pela chave revogada K' }],
    marks: new Map([[4, { note: 'qa-attack' }]]),
  };
  const out = src.uncounted([dep(1, C, { run_id: 7 }), dep(2, 'f'.repeat(40)), dep(3, 'e'.repeat(40)), dep(4, 'f'.repeat(40)), dep(5, null), dep(6, P)], args);
  assert.deepEqual(out.map((x) => x.id), [2, 3, 4, 5, 6]);
  assert.match(out[0].reason, /promoção f{12} assinada pela chave revogada K/);
  assert.match(out[1].reason, /e{12} não é promoção de env\/sandbox; run do e2e-cluster\.yml/);
  assert.match(out[2].reason, /revogada K; teste marcado qa-attack/);
  assert.match(out[3].reason, /sem deploy_commit/);
  assert.match(out[4].reason, /promoção assinada d{12}, que conta como success/);
});

test('readSource: artefato expirado reprova dentro da janela e fica não conferido fora dela', async () => {
  const files = [{ 'deploy.json': dj('success', 0) }];
  await assert.rejects(read(files, { artifact: { expired: true } }), /expirado/);
  const old = await read(files, { artifact: { expired: true }, promotion: promotion({ committed_at: '2026-11-01T00:00:00Z' }) });
  assert.deepEqual([old.verified, old.status], [false, 'success']);
});

const attempt = (status, value, n = 1) => ({ run_attempt: n, status, measured_value: value });
const deploy = (commit, runId, status, value, extra = {}) => ({ commit, run_id: runId, status, measured_value: value, verified: true, attempts: [attempt(status, value)], ...extra });
const deploys = [deploy('p1', 7, 'success', 0.01), deploy('p2', 8, 'rollback', 0.58)];
const rec = (id, commit, runId, status, value, extra = {}) => ({ kind: 'deploy', gate: 'G9', deployment_id: id, deploy_commit: commit, run_id: runId, run_attempt: 1, status, measured_value: value, ...extra });
const NONE = new Map();
const good = [rec(1, 'p1', 7, 'success', 0.01), rec(2, 'p2', 8, 'rollback', 0.58), { kind: 'gate', gate: 'G9', run_id: 7, status: 'pass' }];

test('compareLearning: cache igual à fonte não tem erro (inconsistent vale pelo reported_status)', () => {
  assert.deepEqual(src.compareLearning(deploys, good, NONE), []);
  assert.deepEqual(src.compareLearning([deploy('p1', 7, 'success', 0.58)], [rec(1, 'p1', 7, 'inconsistent', 0.58, { reported_status: 'success' })], NONE), []);
  // primeiro deploy sem artefato: comparado com a fonte sem tentativa
  assert.deepEqual(src.compareLearning([deploy('p1', 7, 'success', null, { attempts: [] })], [rec(1, 'p1', 7, 'success', null)], NONE), []);
});

test('compareLearning: medição, desfecho ou run trocados, linha a mais ou a menos: diz a entrada', () => {
  const one = (records, re) => {
    const e = src.compareLearning(deploys, records, NONE);
    assert.equal(e.length, 1, e.join('\n'));
    assert.match(e[0], re);
  };
  one([rec(1, 'p1', 7, 'success', 0.9), good[1]], /promoção p1 \(run 7, tentativa 1\): measured_value 0\.9 no learning-data, 0\.01 na fonte/);
  one([good[0], rec(2, 'p2', 8, 'success', 0.58)], /promoção p2 .*status success no learning-data, rollback na fonte/);
  one([rec(1, 'p1', 99, 'success', 0.01), good[1]], /promoção p1 \(run 7, tentativa 1\): ausente no learning-data/);
  one([good[0]], /promoção p2 .*ausente no learning-data/);
  one([...good, rec(1, 'p1', 7, 'success', 0.9)], /measured_value 0\.9/); // linha falsa depois da verdadeira
  one([...good, rec(3, 'p1', 7, 'success', 0, { run_attempt: 5 })], /tentativa 5\): está no learning-data e não na fonte/);
  one([...good, rec(3, 'x', 7, 'success', 0)], /deploy_commit x no learning-data não é promoção assinada desse run/);
});

test('compareLearning: linha de e2e avulso não é comparada nem conta; deploy não conferido também não', () => {
  assert.deepEqual(src.compareLearning(deploys, [...good, rec(8874863702, 'incident', 52057416352, 'rollback', 0.5567)], NONE), []);
  assert.deepEqual(src.compareLearning([deploy('p1', 7, 'success', null, { verified: false, attempts: [] })], [rec(1, 'p1', 7, 'success', 0.2)], NONE), []);
  assert.deepEqual(src.compareLearning([{ commit: 'p1', run_id: 7, status: null, attempts: [] }], [], NONE), []);
  // correção 15: falha vista só no passo do job não tem linha para comparar
  assert.deepEqual(src.compareLearning([{ commit: 'p1', run_id: 7, status: 'failure', attempts: [], verified: true }], [], NONE), []);
});

// o ataque da revalidação 12: um fast-forward que muda `simulated` levava o DORA de 55 para 67 deploys
test('compareLearning: marcação simulated a mais ou a menos que o arquivo da main diz a entrada', () => {
  const marks = new Map([[2, { run_id: 8, note: 'qa-attack' }]]);
  const marked = { ...good[1], simulated: true, note: 'qa-attack' };
  assert.deepEqual(src.compareLearning(deploys, [good[0], marked], marks), []);
  assert.deepEqual(src.compareLearning(deploys, good, marks), ['deployment 2 (run 8): simulated false no learning-data, true na fonte (policy/data/dora-simulated.json)']);
  assert.deepEqual(src.compareLearning(deploys, [{ ...good[0], simulated: true }, marked], marks), ['deployment 1 (run 7): simulated true no learning-data, false na fonte (policy/data/dora-simulated.json)']);
  assert.equal(src.compareLearning(deploys, [good[0], { ...marked, simulated: 'true' }], marks).length, 1, 'só o booleano true vale');
  // vale também para linhas de runs que promoção nenhuma cita
  assert.equal(src.compareLearning(deploys, [...good, rec(3, 'x', 99, 'success', 0, { simulated: true })], NONE).length, 1);
});

test('compareLearning: entrada do arquivo ausente do learning-data ou com outro run reprova', () => {
  assert.match(src.compareLearning(deploys, good, new Map([[99, { run_id: 1, note: 'x' }]])).join(), /deployment 99 \(run 1\): está em policy\/data\/dora-simulated\.json e não está no learning-data/);
  const e = src.compareLearning(deploys, [good[0], { ...good[1], simulated: true }], new Map([[2, { run_id: 1, note: 'x' }]]));
  assert.match(e.join(), /deployment 2 \(run 8\): run_id 1 em policy\/data\/dora-simulated\.json/);
});

test('applyLimit: success com medição da fonte acima do limite conta como falha', () => {
  const out = src.applyLimit([deploy('p1', 7, 'success', 0.29), deploys[1], { commit: 'p3', status: null, measured_value: null }], { maxErrorRate: 0.05 });
  assert.deepEqual(out.map((d) => d.inconsistent === true), [true, false, false]);
  assert.match(out[0].inconsistency, /0\.29 > limite 0\.05/);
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
