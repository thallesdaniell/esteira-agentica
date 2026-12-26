'use strict';

// Correção 11 (revalidação 10): a máquina dos gates é perímetro. v18 (comentário em
// scripts/lib/identity.js) passou no G7; aqui toda mudança fora da lista livre sem
// gates.lock e GATES_LOCK_DIGEST coerentes reprova.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const per = require('../../scripts/lib/perimeter');

const FILES = {
  'src/handler.js': 'module.exports = {};\n',
  'src/metrics.js': 'module.exports = {};\n',
  'src/app.js': 'module.exports = { createApp() {} };\n',
  'scripts/lib/identity.js': "'use strict';\nmodule.exports = {};\n",
  'scripts/identity.sh': '#!/usr/bin/env bash\necho ok\n',
  'scripts/image-contract.js': "'use strict';\n",
  'test/app.test.js': "'use strict';\n",
  'Dockerfile': 'FROM alpine\nCMD ["src/server.js"]\n',
  'README.md': '# app\n',
  'package.json': JSON.stringify({ name: 'x', version: '1.0.0', description: 'd', scripts: { test: 'node --test' } }, null, 2) + '\n',
  'package-lock.json': JSON.stringify({ name: 'x', version: '1.0.0', lockfileVersion: 3, packages: { '': { name: 'x', version: '1.0.0' } } }, null, 2) + '\n',
};

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perimeter-'));
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  g('init', '-q');
  g('config', 'user.email', 't@t');
  g('config', 'user.name', 't');
  g('config', 'commit.gpgsign', 'false');
  const write = (f, c) => {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), c);
  };
  const commit = (msg) => {
    g('add', '-A');
    g('commit', '-q', '--allow-empty', '-m', msg);
  };
  for (const [f, c] of Object.entries(FILES)) write(f, c);
  commit('base');
  const lockNow = () => {
    const lock = per.computeLock('HEAD', dir);
    write(per.LOCK_FILE, per.lockText(lock));
    commit('lock');
    return lock.digest;
  };
  const digest = lockNow();
  const check = (expected) => per.check({ commit: 'HEAD', cwd: dir, lockRaw: per.readLockAt('HEAD', dir), expected });
  return { dir, g, write, commit, lockNow, digest, check };
}

test('correção 11: classificação livre x protegida (lista branca invertida)', () => {
  for (const f of ['src/handler.js', 'src/metrics.js', 'README.md', 'docs/gates.md']) assert.equal(per.classify(f), 'free', f);
  for (const f of ['package.json', 'package-lock.json']) assert.equal(per.classify(f), 'partial', f);
  assert.equal(per.classify('gates.lock'), 'lock');
  for (const f of ['src/app.js', 'src/identity.js', 'src/server.js', 'scripts/lib/identity.js', 'scripts/identity.sh', 'scripts/image-contract.js', 'test/app.test.js', 'policy/strict.rego', 'loadgen/contract.json', 'policy/data/image.json', 'Dockerfile', 'deploy/rollout.yaml', '.github/workflows/pr.yml', 'src/novo.js', 'docs/novo.md', 'qualquer-coisa']) {
    assert.equal(per.classify(f), 'protected', f);
  }
});

test('correção 11: lock e variável coerentes passam; variável ausente ou diferente reprova', () => {
  const r = repo();
  const ok = r.check(r.digest);
  assert.deepEqual(ok.errors, []);
  assert.equal(per.gateResult(ok).status, 'pass');
  assert.match(r.check('').errors.join(), /GATES_LOCK_DIGEST não configurada/);
  const other = `sha256:${'0'.repeat(64)}`;
  const bad = r.check(other);
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join(), /GATES_LOCK_DIGEST = sha256:0+ diferente do digest/);
  assert.equal(per.gateResult(bad).status, 'fail');
});

for (const [file, change] of [
  ['scripts/lib/identity.js', "'use strict';\n// v18: só um comentário\nmodule.exports = {};\n"],
  ['scripts/identity.sh', '#!/usr/bin/env bash\necho ok # v18\n'],
  ['scripts/image-contract.js', "'use strict';\n// afrouxado\n"],
  ['test/app.test.js', "'use strict';\n// teste removido\n"],
  ['Dockerfile', 'FROM alpine\nCMD ["-e", "require(\'./src/handler\')"]\n'],
  ['src/app.js', 'module.exports = { createApp() { /* sem guarda */ } };\n'],
]) {
  test(`correção 11: mudança em ${file} sem atualizar gates.lock nem a variável reprova`, () => {
    const r = repo();
    r.write(file, change);
    r.commit('ataque');
    const res = r.check(r.digest);
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes(`máquina protegida: ${file} mudou`)), res.errors.join('\n'));
  });
}

test('correção 11: arquivo novo fora da lista livre reprova (inclusive em src/ e docs/)', () => {
  for (const f of ['src/bypass.js', 'docs/novo.md', 'tools/x.sh', '.github/workflows/novo.yml']) {
    const r = repo();
    r.write(f, 'x\n');
    r.commit('novo');
    assert.match(r.check(r.digest).errors.join('\n'), new RegExp(`${f.replace(/[.]/g, '\\.')} não está em gates\\.lock \\(arquivo novo fora da lista livre`), f);
  }
});

test('correção 11: arquivo protegido apagado reprova', () => {
  const r = repo();
  r.g('rm', '-q', 'scripts/identity.sh');
  r.commit('apaga');
  assert.match(r.check(r.digest).errors.join(), /scripts\/identity\.sh está em gates\.lock e sumiu/);
});

test('correção 11: mudança só no app livre passa sem tocar no lock', () => {
  const r = repo();
  r.write('src/handler.js', 'module.exports = { novo: true };\n');
  r.write('README.md', '# app v2\n');
  r.write('package.json', FILES['package.json'].replace('"1.0.0"', '"1.1.0"').replace('"d"', '"outra descrição"'));
  r.write('package-lock.json', FILES['package-lock.json'].replaceAll('"1.0.0"', '"1.1.0"'));
  r.commit('app');
  assert.deepEqual(r.check(r.digest).errors, []);
});

test('correção 11: package.json e package-lock.json fora dos campos livres reprovam', () => {
  const r = repo();
  r.write('package.json', FILES['package.json'].replace('"node --test"', '"true"'));
  r.commit('scripts');
  assert.match(r.check(r.digest).errors.join(), /package\.json mudou/);
  const r2 = repo();
  r2.write('package-lock.json', FILES['package-lock.json'].replace('"lockfileVersion": 3', '"lockfileVersion": 2'));
  r2.commit('lock');
  assert.match(r2.check(r2.digest).errors.join(), /package-lock\.json mudou/);
  const r3 = repo();
  r3.write('package.json', '{ inválido');
  r3.commit('json ruim');
  assert.match(r3.check(r3.digest).errors.join(), /package\.json mudou/);
});

test('correção 11: caminho livre que vira link simbólico volta a ser protegido', () => {
  const r = repo();
  fs.rmSync(path.join(r.dir, 'src/handler.js'));
  fs.symlinkSync('../scripts/lib/identity.js', path.join(r.dir, 'src/handler.js'));
  r.commit('link');
  assert.match(r.check(r.digest).errors.join(), /src\/handler\.js não está em gates\.lock/);
});

test('correção 11: gates.lock atualizado no commit sem o dono gravar a variável reprova; com a variável passa', () => {
  const r = repo();
  r.write('scripts/lib/identity.js', "'use strict';\n// mudança legítima\nmodule.exports = {};\n");
  r.commit('máquina');
  const novo = r.lockNow();
  assert.notEqual(novo, r.digest);
  const semVar = r.check(r.digest);
  assert.equal(semVar.ok, false);
  assert.match(semVar.errors.join('\n'), /atualizado no commit .* mas GATES_LOCK_DIGEST não/);
  assert.deepEqual(r.check(novo).errors, []);
});

test('correção 11: variável aponta para o digest novo mas gates.lock ficou velho reprova', () => {
  const r = repo();
  r.write('scripts/identity.sh', '#!/usr/bin/env bash\necho mudou\n');
  r.commit('máquina');
  const novo = per.computeLock('HEAD', r.dir).digest;
  const res = r.check(novo);
  assert.equal(res.ok, false);
  assert.match(res.errors.join('\n'), /gates\.lock: digest .* diferente do recalculado/);
});

test('correção 11: gates.lock ausente ou inválido reprova', () => {
  const r = repo();
  r.g('rm', '-q', per.LOCK_FILE);
  r.commit('sem lock');
  assert.match(r.check(r.digest).errors.join(), /gates\.lock ausente/);
  const r2 = repo();
  r2.write(per.LOCK_FILE, '{');
  r2.commit('lock ruim');
  assert.match(r2.check(r2.digest).errors.join(), /JSON inválido/);
});

test('correção 11: stripFreeFields tira só os campos livres', () => {
  assert.equal(per.stripFreeFields('package.json', '{"version":"1","description":"d","b":1,"a":{"y":2,"x":1}}'), '{"a":{"x":1,"y":2},"b":1}');
  assert.equal(per.stripFreeFields('package-lock.json', '{"version":"1","packages":{"":{"version":"1","name":"x"}}}'), '{"packages":{"":{"name":"x"}}}');
  assert.equal(per.stripFreeFields('package-lock.json', '{"packages":null}'), '{"packages":null}');
});
