'use strict';

// Correção 9 (revalidação 8, 285f4c3): identidade do build conferida contra o SHA
// do release (vindo do CI), não só o formato.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { checkIdentity, checkRefusal, probesErrors, REFUSAL_PROBES } = require('../../scripts/lib/identity');

const SHA = '0123456789abcdef0123456789abcdef01234567';
const OTHER = 'fedcba9876543210fedcba9876543210fedcba98';
const EXP = { commit: SHA, version: '1.1.1' };
const res = (o, extra = {}) => ({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(o), ...extra });
const good = { name: 'esteira-agentica', version: '1.1.1', commit: SHA };

test('checkIdentity: a imagem do release passa; commit de outro build ou version diferente = mismatch', () => {
  assert.deepEqual(checkIdentity(res(good), EXP).verdict, 'match');
  assert.equal(checkIdentity(res(good), EXP).ok, true);
  const other = checkIdentity(res({ ...good, commit: OTHER }), EXP);
  assert.equal(other.ok, false);
  assert.equal(other.verdict, 'mismatch');
  assert.match(other.errors.join(), /commit = fedcba.*; o release é 0123.*imagem de outro build/);
  assert.match(checkIdentity(res({ ...good, version: '1.1.2' }), EXP).errors.join(), /version = 1\.1\.2; o package\.json do release é 1\.1\.1/);
});

test('checkIdentity: o 285f4c3 ("unknown" ou vazio), campo extra, sem resposta e corpo do proxy = invalid', () => {
  for (const commit of ['unknown', '', SHA.slice(0, 7)]) {
    const r = checkIdentity(res({ ...good, commit }), EXP);
    assert.equal(r.verdict, 'invalid', commit);
    assert.match(r.errors.join(), /fora do contrato/);
  }
  const extra = checkIdentity(res({ ...good, DB_PASSWORD: 's3cr3t' }), EXP);
  assert.equal(extra.verdict, 'invalid');
  assert.match(extra.errors.join(), /campo\(s\) fora do contrato: DB_PASSWORD/);
  // o valor do campo extra (possível segredo) não vai para o relatório
  assert.doesNotMatch(JSON.stringify(extra), /s3cr3t/);
  assert.deepEqual(extra.observed.fields, ['DB_PASSWORD', 'commit', 'name', 'version']);
  assert.match(checkIdentity({ body: '', error: 'o container saiu (exit 1)' }, EXP).errors.join(), /sem resposta de GET \/ \(o container saiu/);
  assert.equal(checkIdentity({ status: 200, contentType: 'text/html', body: JSON.stringify(good) }, EXP).verdict, 'invalid');
  // corpo lido pelo proxy do API server (sem status): só o corpo é conferido
  assert.equal(checkIdentity({ body: JSON.stringify(good) }, EXP).verdict, 'match');
  assert.equal(checkIdentity({ body: JSON.stringify({ ...good, commit: OTHER }) }, EXP).verdict, 'mismatch');
  assert.equal(checkIdentity({ body: JSON.stringify({ ...good, x: 1 }) }, EXP).verdict, 'invalid');
});

test('checkIdentity: o esperado vem do CI e precisa ser SHA completo (github.sha vazio não vira aprovação)', () => {
  for (const e of [{ commit: '', version: '1.1.1' }, { commit: 'unknown', version: '1.1.1' }, { commit: SHA, version: '' }, null]) {
    const r = checkIdentity(res(good), e);
    assert.equal(r.ok, false, JSON.stringify(e));
    assert.match(r.errors.join(), /esperad[oa]/);
  }
});

test('probesErrors: candidata aceita e negativas barradas; qualquer outra combinação reprova', () => {
  const p = (name, expect, ok) => ({ name, expect, result: { ok, errors: ok ? [] : ['x'] } });
  const refusals = REFUSAL_PROBES.map((n) => p(n, 'refuse', true));
  assert.deepEqual(probesErrors({ probes: [p('candidata', 'pass', true), p('outro-build', 'fail', false), ...refusals] }), []);
  // correção 10: sem as sondas de recusa, ou com uma recusa que não recusou, reprova
  assert.match(probesErrors({ probes: [p('candidata', 'pass', true), p('outro-build', 'fail', false), p('unknown', 'fail', false)] }).join(), /sem a sonda de recusa "vazio"[^]*"unknown"[^]*"dev-invalido"/);
  assert.match(probesErrors({ probes: [p('candidata', 'pass', true), ...refusals.slice(1), p('vazio', 'refuse', false)] }).join(), /\(vazio\): a imagem NÃO recusou subir[^]*x/);
  assert.match(probesErrors(null).join(), /não executada/);
  assert.match(probesErrors({ probes: [p('candidata', 'pass', false)] }).join(), /\(candidata\): x/);
  assert.match(probesErrors({ probes: [p('candidata', 'pass', true), p('outro-build', 'fail', true)] }).join(), /NÃO barrou/);
});

test('correção 10: checkRefusal exige saída ≠ 0 em poucos segundos sem abrir a porta (70c85c6: NODE_ENV=development subia)', () => {
  assert.deepEqual(checkRefusal({ running: false, exitCode: 1, served: false, listening: false, seconds: 1 }), { ok: true, verdict: 'refused', errors: [] });
  for (const [o, verdict, re] of [
    [{ running: true, exitCode: 0, served: true, listening: true, seconds: 6 }, 'served', /abriu a porta[^]*continuava rodando/],
    [{ running: false, exitCode: 1, served: false, listening: true, seconds: 1 }, 'served', /logou "listening"/],
    [{ running: true, exitCode: 0, served: false, listening: false, seconds: 6 }, 'running', /continuava rodando/],
    [{ running: false, exitCode: 0, served: false, listening: false, seconds: 1 }, 'exit-0', /código 0/],
    [{ running: false, exitCode: '?', served: false, listening: false, seconds: 1 }, 'exit-0', /código "\?"/],
    [{ running: false, exitCode: 1, served: false, listening: false, seconds: 9 }, 'running', /levou 9 s/],
  ]) {
    const r = checkRefusal(o);
    assert.equal(r.ok, false, JSON.stringify(o));
    assert.equal(r.verdict, verdict, JSON.stringify(o));
    assert.match(r.errors.join(), re);
  }
});

test('CLI identity.js: expected lê package.json da árvore do commit; check sai 0/1/3; probes agrega', () => {
  const cli = path.join(__dirname, '..', '..', 'scripts', 'identity.js');
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  const exp = JSON.parse(spawnSync(process.execPath, [cli, 'expected', '--commit', 'HEAD'], { encoding: 'utf8' }).stdout);
  assert.equal(exp.commit, head);
  assert.match(exp.version, /^\d+\.\d+\.\d+/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'identity-'));
  try {
    const run = (body, name, expect) => {
      const f = path.join(dir, `${name}.body`);
      fs.writeFileSync(f, body);
      return spawnSync(process.execPath, [cli, 'check', '--body-file', f, '--expect-commit', SHA, '--expect-version', '1.1.1', '--name', name, '--expect', expect, '--out', path.join(dir, `${name}.json`)], { encoding: 'utf8' }).status;
    };
    assert.equal(run(JSON.stringify(good), 'candidata', 'pass'), 0);
    assert.equal(run(JSON.stringify({ ...good, commit: OTHER }), 'outro-build', 'fail'), 1);
    assert.equal(run(JSON.stringify({ ...good, commit: 'unknown' }), 'unknown', 'fail'), 3);
    const refuse = (name, code, served) => spawnSync(process.execPath, [cli, 'refusal', '--name', name, '--running', 'false', '--exit-code', String(code), '--served', served ? '1' : '0', '--listening', '0', '--seconds', '1', '--out', path.join(dir, `${name}.json`)], { encoding: 'utf8' }).status;
    assert.equal(refuse('vazio', 1, false), 0);
    assert.equal(refuse('unknown', 1, false), 0);
    assert.equal(refuse('dev-invalido', 1, false), 0);
    const files = ['candidata', 'outro-build', 'vazio', 'unknown', 'dev-invalido'].map((n) => path.join(dir, `${n}.json`));
    const agg = spawnSync(process.execPath, [cli, 'probes', '--out', path.join(dir, 'identity.json'), ...files], { encoding: 'utf8' });
    assert.equal(agg.status, 0, agg.stdout);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'identity.json'), 'utf8')).status, 'pass');
    // a candidata do 285f4c3 ("unknown") faz o agregado reprovar
    assert.equal(run(JSON.stringify({ ...good, commit: 'unknown' }), 'candidata', 'pass'), 3);
    assert.equal(spawnSync(process.execPath, [cli, 'probes', ...files], { encoding: 'utf8' }).status, 1);
    // correção 10: a imagem do 70c85c6 (NODE_ENV=development) sobe com identidade inválida: a recusa reprova
    assert.equal(run(JSON.stringify(good), 'candidata', 'pass'), 0);
    assert.equal(refuse('dev-invalido', 0, true), 1);
    assert.equal(spawnSync(process.execPath, [cli, 'probes', ...files], { encoding: 'utf8' }).status, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
