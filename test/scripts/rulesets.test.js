'use strict';

// Correção 12: o ruleset é a barreira contra replay e não pode sumir em silêncio.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { FLAG_FILE, driftMode, checkDrift, buildPins, overlaps } = require('../../scripts/lib/rulesets');
const { classify } = require('../../scripts/lib/perimeter');

const ROOT = path.join(__dirname, '..', '..');
const DIR = path.join(ROOT, '.github/rulesets');
const expected = fs.readdirSync(DIR).map((f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')));
const ENV = 'fast-forward-only: env/sandbox';
const AT = '2026-12-28T10:00:00.123Z';

/** rulesets como a API devolve; o token do release não vê bypass_actors */
function active({ admin = false } = {}) {
  return expected.map((r, i) => {
    const d = { ...structuredClone(r), id: 100 + i, updated_at: AT, current_user_can_bypass: 'never' };
    if (!admin) delete d.bypass_actors;
    return d;
  });
}
const apiOf = (all) => ({
  list: async () => all.map(({ id, name, target, enforcement }) => ({ id, name, target, enforcement })),
  get: async (id) => all.find((r) => r.id === id),
});
const pins = Object.fromEntries(active().map((r) => [r.name, { id: r.id, updated_at: r.updated_at }]));
const on = { rulesets: { drift_check: 'on', pins } };

/** muda o ruleset de env/sandbox e devolve o resultado da checagem */
async function drift(change, opts) {
  const all = active(opts);
  const i = all.findIndex((r) => r.name === ENV);
  if (change) change(all[i], all, i);
  return checkDrift({ config: on, expected, api: apiOf(all) });
}
const fails = (r, re) => {
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.errors.length, 1, r.errors.join('\n'));
  assert.match(r.errors[0], re);
  assert.match(r.errors[0], /env\/sandbox/);
};

test('rulesets iguais aos versionados: ok, com token do release e com token de admin', async () => {
  assert.deepStrictEqual(await drift(), { mode: 'on', ok: true, errors: [] });
  assert.strictEqual((await drift(null, { admin: true })).ok, true);
});

test('ruleset sumido reprova', async () => {
  fails(await drift((_, all, i) => all.splice(i, 1)), /AUSENTE/);
  const none = await checkDrift({ config: on, expected, api: apiOf([]) });
  assert.strictEqual(none.errors.length, 4);
});

test('bypass reprova quando o token vê o campo', async () => {
  fails(await drift((r) => (r.bypass_actors = [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }]), { admin: true }), /bypass_actors/);
  fails(await drift((r) => (r.current_user_can_bypass = 'always')), /current_user_can_bypass/);
});

test('bypass que o token do release não vê: a edição muda updated_at e reprova', async () => {
  fails(await drift((r) => (r.updated_at = '2026-12-29T00:00:00Z')), /EDITOU/);
  fails(await drift((r) => delete r.updated_at), /EDITOU/);
  // o mesmo instante em outro fuso não é edição
  assert.strictEqual((await drift((r) => (r.updated_at = '2026-12-28T07:00:00.123-03:00'))).ok, true);
});

test('ruleset recriado com outro id reprova, mesmo idêntico no resto', async () => {
  fails(await drift((r) => (r.id = 999)), /RECRIADO/);
});

/** um ruleset a mais, fora dos versionados */
const extra = (include, more = {}) => (_, all) =>
  all.push({ id: 500, name: 'novo', target: 'branch', enforcement: 'active', updated_at: AT, conditions: { ref_name: { include, exclude: [] } }, rules: [], ...more });

test('ruleset novo nos mesmos alvos, fora da fixação, reprova (também desligado ou por curinga)', async () => {
  for (const ref of ['refs/heads/env/sandbox', 'refs/heads/env/*', 'refs/heads/**/*', '~ALL']) {
    const r = await drift(extra([ref]));
    assert.strictEqual(r.ok, false, ref);
    assert.match(r.errors[0], /"novo" \(id 500\): NOVO/);
  }
  assert.match((await drift(extra(['refs/heads/env/sandbox'], { enforcement: 'disabled' }))).errors[0], /NOVO/);
  assert.match((await drift(extra(['refs/heads/incident/505*']))).errors[0], /NOVO/);
  const all = active({ admin: true });
  extra(['refs/heads/dora'])(null, all);
  assert.strictEqual((await buildPins({ expected, api: apiOf(all) })).ok, false);
});

test('ruleset de outro alvo (main, tag) não interfere', async () => {
  assert.strictEqual((await drift(extra(['refs/heads/main', '~DEFAULT_BRANCH', 'refs/heads/release/*']))).ok, true);
  assert.strictEqual((await drift(extra(['~ALL'], { target: 'tag' }))).ok, true);
  assert.strictEqual(overlaps('refs/heads/env', 'refs/heads/env/sandbox'), false);
  assert.strictEqual(overlaps('refs/heads/incident/*', 'refs/heads/incident/1-a1'), true);
});

test('fixação sem payload versionado reprova', async () => {
  const config = { rulesets: { drift_check: 'on', pins: { ...pins, sobra: { id: 1, updated_at: AT } } } };
  assert.match((await checkDrift({ config, expected, api: apiOf(active()) })).errors[0], /sobra.*sem payload/);
});

test('fixação, payloads e checagem estão no perímetro (gates.lock)', () => {
  const files = [FLAG_FILE, 'scripts/lib/rulesets.js', 'scripts/rulesets-check.js', '.github/workflows/release.yml', ...fs.readdirSync(DIR).map((f) => `.github/rulesets/${f}`)];
  for (const f of files) assert.strictEqual(classify(f), 'protected', f);
});

test('ligada sem fixação reprova', async () => {
  const r = await checkDrift({ config: { rulesets: { drift_check: 'on', pins: {} } }, expected, api: apiOf(active()) });
  assert.strictEqual(r.errors.length, 4);
  assert.match(r.errors[0], /sem fixação/);
});

test('enforcement disabled ou evaluate reprova', async () => {
  for (const v of ['disabled', 'evaluate']) fails(await drift((r) => (r.enforcement = v)), /enforcement/);
});

test('alvo diferente reprova (include, exclude e target)', async () => {
  fails(await drift((r) => (r.conditions.ref_name.include = ['refs/heads/env/outro'])), /ref_name\.include/);
  fails(await drift((r) => (r.conditions.ref_name.exclude = ['refs/heads/env/sandbox'])), /ref_name\.exclude/);
  fails(await drift((r) => (r.target = 'tag')), /target/);
});

test('regra a menos reprova', async () => {
  fails(await drift((r) => (r.rules = r.rules.filter((x) => x.type !== 'non_fast_forward'))), /rules/);
  fails(await drift((r) => (r.rules = r.rules.filter((x) => x.type !== 'creation'))), /rules/);
  fails(await drift((r) => (r.rules = [])), /rules/);
});

test('flag desligada não chama a API; flag inválida ou ausente é erro', async () => {
  const boom = async () => assert.fail('chamou a API');
  const off = await checkDrift({ config: { rulesets: { drift_check: 'off', pins: {} } }, expected, api: { list: boom, get: boom } });
  assert.deepStrictEqual(off, { mode: 'off', ok: true, errors: [] });
  for (const c of [{}, null, { rulesets: {} }, { rulesets: { drift_check: false } }, { rulesets: { drift_check: 'OFF' } }]) assert.throws(() => driftMode(c), /drift_check/);
});

test('sem payload versionado ou com erro da API: falha fechado', async () => {
  await assert.rejects(checkDrift({ config: on, expected: [], api: apiOf(active()) }), /sem payload/);
  await assert.rejects(checkDrift({ config: on, expected, api: { list: async () => Promise.reject(new Error('403')) } }), /403/);
});

test('pin só grava com token que vê bypass_actors e rulesets iguais', async () => {
  assert.deepStrictEqual((await buildPins({ expected, api: apiOf(active({ admin: true })) })).pins, pins);
  assert.match((await buildPins({ expected, api: apiOf(active()) })).errors[0], /token de admin/);
  const bad = active({ admin: true });
  bad[0].bypass_actors = [{ actor_id: 1 }];
  assert.strictEqual((await buildPins({ expected, api: apiOf(bad) })).ok, false);
});

test('CLI: com o valor versionado da flag, contra uma API sem rulesets', async (t) => {
  const server = http.createServer((_, res) => res.setHeader('content-type', 'application/json').end('[]'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const env = { ...process.env, GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_TOKEN: 'x', GITHUB_REPOSITORY: 'o/r' };
  const child = spawn(process.execPath, ['scripts/rulesets-check.js', 'check'], { cwd: ROOT, env });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  const code = await new Promise((r) => child.on('close', r));
  const mode = driftMode(JSON.parse(fs.readFileSync(path.join(ROOT, 'policy/data/rulesets.json'), 'utf8')));
  if (mode === 'off') {
    assert.strictEqual(code, 0);
    assert.match(out, /::warning.*DESLIGADA/);
  } else {
    assert.strictEqual(code, 1);
    assert.match(out, /::error.*AUSENTE[\s\S]*PROMOÇÃO RECUSADA/);
  }
});

test('release.yml: a checagem roda no job promote, antes do promote e sem continue-on-error', () => {
  const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8');
  const job = wf.slice(wf.indexOf('\n  promote:\n'), wf.indexOf('\n  e2e:\n'));
  const check = job.indexOf('run: node scripts/rulesets-check.js check');
  const promote = job.indexOf('scripts/promote.sh');
  assert.ok(check > 0 && check < promote, 'a checagem precisa vir antes do promote');
  const step = job.slice(job.lastIndexOf('      - name:', check), check);
  assert.doesNotMatch(step, /continue-on-error|\n\s+if:/);
});
