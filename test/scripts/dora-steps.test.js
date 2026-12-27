'use strict';

// Correção 15 (revalidação 14): o DORA só contava o que o artefato dizia, e um job deploy em
// failure depois da promoção sumia da taxa de falha. Agora cada tentativa do job deploy é
// classificada pelo PRIMEIRO passo que falhou (API do Actions): antes de a imagem nova ser
// aplicada = infra; daí em diante = falha de mudança. A fronteira fica em policy/data/dora-steps.json.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const steps = require('../../scripts/lib/dora-steps');

const root = path.resolve(__dirname, '../..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const rules = steps.parseSteps(read(steps.STEPS_FILE));
const BASE = 'Base estável no cluster (antes da imagem nova)';
const NEW = 'E2E (aplica a imagem nova)';
const T = '2026-12-27T05:00:00Z';
const step = (number, name, conclusion = 'success') => ({ number, name, conclusion });
/** job deploy cujos passos vão até `failed` (inclusive) */
const job = (failed, extra = {}) => {
  const names = ['Set up job', 'Run actions/checkout@v7', BASE, NEW, 'Run actions/upload-artifact@v7'];
  let seen = false;
  const list = names.map((n, i) => {
    const s = step(i + 1, n, seen && i < 4 ? 'skipped' : n === failed ? 'failure' : 'success');
    if (n === failed) seen = true;
    return s;
  });
  return { id: 11, name: 'deploy (Argo CD + canary) / kind + Argo CD + Rollouts (canary)', run_id: 7, run_attempt: 1, status: 'completed', conclusion: failed ? 'failure' : 'success', started_at: T, completed_at: T, steps: list, ...extra };
};
const one = (j) => steps.classifyJobs([j], rules)[0];

test('fronteira, lado de antes: cluster, Argo CD ou base que falha é infra', () => {
  for (const name of ['Set up job', 'Run actions/checkout@v7', BASE]) {
    const a = one(job(name));
    assert.deepEqual([a.kind, a.step, a.run_attempt, a.job_id], ['infra', name, 1, 11]);
    assert.match(a.reason, /antes de a imagem nova ser aplicada/);
  }
});

test('fronteira, lado de depois: o passo que aplica a imagem, ou qualquer um seguinte, é falha de mudança', () => {
  for (const name of [NEW, 'Run actions/upload-artifact@v7']) {
    const a = one(job(name));
    assert.deepEqual([a.kind, a.step], ['change', name]);
  }
  assert.equal(one(job(null)).kind, 'success');
});

test('vale o primeiro passo que falhou: um passo always() vermelho depois não muda infra para mudança', () => {
  const j = job(BASE);
  j.steps.at(-1).conclusion = 'failure';
  assert.deepEqual([one(j).kind, one(j).step], ['infra', BASE]);
});

test('na dúvida conta como falha: passo fora da lista, timeout e job sem passo vermelho', () => {
  assert.equal(one(job(null, { conclusion: 'failure', steps: [step(1, 'passo novo', 'failure')] })).kind, 'change');
  assert.equal(one(job(null, { conclusion: 'cancelled', steps: [step(1, BASE), step(2, NEW, 'cancelled')] })).kind, 'change');
  // o runner sumiu: nenhum passo vermelho; decide até onde o job chegou
  assert.equal(one(job(null, { conclusion: 'failure', steps: [step(1, BASE), step(2, NEW, null)] })).kind, 'change');
  assert.equal(one(job(null, { conclusion: 'failure', steps: [step(1, 'Set up job'), step(2, BASE, null), { ...step(3, NEW, null), status: 'pending' }] })).kind, 'infra');
  assert.equal(one(job(null, { conclusion: 'failure', steps: [] })).kind, 'change');
});

test('só as tentativas do job deploy que rodaram contam', () => {
  const list = [
    { ...job(null), name: 'gates / G1-G7', conclusion: 'failure' },
    { ...job(null), name: 'deploy (Argo CD + canary)', conclusion: 'skipped', steps: [] },
    job(null, { run_attempt: 3 }),
    job(BASE, { run_attempt: 2 }),
    job(null, { run_attempt: 4, status: 'in_progress', conclusion: null }),
  ];
  assert.deepEqual(steps.classifyJobs(list, rules).map((a) => [a.run_attempt, a.kind]), [[2, 'infra'], [3, 'success'], [4, 'running']]);
});

test('passo único E2E (até a correção 14): infra só com entrada no arquivo; o resto é falha de mudança', () => {
  const old = (runId, attempt) => one(job(null, { run_id: runId, run_attempt: attempt, conclusion: 'failure', steps: [step(1, 'Set up job'), step(8, 'E2E', 'failure')] }));
  for (const [r, n] of [[52048981579, 1], [52059092701, 2]]) {
    assert.equal(old(r, n).kind, 'infra');
    assert.match(old(r, n).reason, /argocd-redis/);
  }
  for (const [r, n] of [[52048981579, 2], [52059092701, 1], [50704221804, 1]]) assert.equal(old(r, n).kind, 'change', `${r}/${n}`);
});

test('dora-steps.json: perímetro; incompleto, repetido ou nos dois lados é recusado', () => {
  assert.equal(require('../../scripts/lib/perimeter').classify(steps.STEPS_FILE), 'protected');
  const ok = { job: 'j', before_apply: ['a'], from_apply: ['b'], undivided: { step: 'c', before_apply: [{ run_id: 1, run_attempt: 1, reason: 'x' }] } };
  const parse = (o) => steps.parseSteps(JSON.stringify({ dora_steps: { ...ok, ...o } }));
  assert.ok(parse({}));
  for (const k of ['job', 'before_apply', 'from_apply', 'undivided']) assert.throws(() => parse({ [k]: undefined }), new RegExp(k));
  assert.throws(() => parse({ from_apply: ['a'] }), /"a" nos dois lados/);
  assert.throws(() => parse({ undivided: { step: 'c', before_apply: [{ run_id: 1, run_attempt: 1 }] } }), /reason/);
});

test('todo passo do job deploy está no lado certo: a imagem nova só entra no passo da fronteira', () => {
  const wf = read('.github/workflows/e2e-cluster.yml');
  // só o job e2e: o job events (base de eventos) é pulado quando o release chama
  const body = wf.slice(wf.indexOf('    steps:\n'), wf.indexOf('\n  events:\n')).split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  const list = body.split(/\n(?= {6}- )/).slice(1).map((s) => {
    const name = /^ {6}- name: (.+)$/m.exec(s) || /^ {8}name: (.+)$/m.exec(s);
    const uses = /uses: (\S+)/.exec(s);
    return { name: / {6}- name:/.test(s) ? name[1] : `Run ${uses[1]}`, text: s };
  });
  const at = list.findIndex((s) => s.name === rules.from_apply[0]);
  assert.ok(at > 0, rules.from_apply[0]);
  list.forEach((s, i) => assert.ok((i < at ? rules.before_apply : rules.from_apply).includes(s.name), `${s.name} fora do lado certo de dora-steps.json`));
  assert.equal(list[at - 1].name, BASE);
  assert.match(list[at - 1].text, /E2E_PHASE: base\n/);
  assert.match(list[at].text, /E2E_PHASE: \$\{\{ inputs\.scenario == 'canary' && 'deploy' \|\| 'all' \}\}\n/);
  assert.ok(read('.github/workflows/release.yml').includes(`    name: ${rules.job}\n`), 'job deploy no release.yml');
  // no e2e.sh a fase base termina antes de o Argo CD receber o commit novo
  const sh = read('scripts/e2e.sh');
  const end = sh.indexOf('if [[ "$E2E_PHASE" == base ]]; then', sh.indexOf('log "versão servida: $(app_version)"'));
  assert.ok(end > 0 && end < sh.indexOf('targetRevision\\":\\"$ARGO_REVISION'), 'fim da fase base antes do patch');
});
