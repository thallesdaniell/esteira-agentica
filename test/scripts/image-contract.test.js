'use strict';

// Correção 10 (revalidação 9, 70c85c6): contrato da imagem conferido no artefato
const test = require('node:test');
const assert = require('node:assert/strict');
const ic = require('../../scripts/lib/image-contract');

const SHA = '0123456789abcdef0123456789abcdef01234567';
const canonical = ic.loadCanonical();
const env = (o = {}) => Object.entries({ PATH: '/usr/bin', NODE_ENV: 'production', PORT: '8080', GIT_SHA: SHA, ...o }).filter(([, v]) => v !== null).map(([k, v]) => `${k}=${v}`);

test('correção 10: policy/data/image.json é a fonte do contrato (piso: NODE_ENV=production, GIT_SHA só do build-arg)', () => {
  assert.equal(canonical.env.NODE_ENV, 'production');
  assert.equal(canonical.env.GIT_SHA, ic.PLACEHOLDER);
  assert.deepEqual(canonical.build_args, ['GIT_SHA']);
});

test('correção 10: imagem com o env canônico e GIT_SHA = SHA do release passa', () => {
  assert.deepEqual(ic.checkImageEnv(env(), { sha: SHA, canonical }).errors, []);
});

test('correção 10: imagem fora do contrato reprova', () => {
  for (const [o, re, sha] of [
    [{ NODE_ENV: 'development' }, /NODE_ENV = "development"; o contrato exige "production"/],
    [{ NODE_ENV: null }, /NODE_ENV ausente/],
    [{ GIT_SHA: '' }, /GIT_SHA = ""/],
    [{ GIT_SHA: 'unknown' }, /GIT_SHA = "unknown"/],
    [{ GIT_SHA: SHA.slice(0, 7) }, /GIT_SHA = "0123456"/],
    [{ GIT_SHA: SHA.toUpperCase() }, /GIT_SHA = .* não casa/],
    [{ GIT_SHA: 'ffffffffffffffffffffffffffffffffffffffff' }, /GIT_SHA = "f+"; o contrato exige "0123/],
    [{ NODE_OPTIONS: '--inspect' }, /NODE_OPTIONS fora da lista branca/],
    [{ PORT: '9090' }, /PORT = "9090"/],
    [{}, /SHA do release inválido/, 'unknown'],
  ]) {
    const r = ic.checkImageEnv(env(o), { sha: sha || SHA, canonical });
    assert.equal(r.ok, false, JSON.stringify(o));
    assert.match(r.errors.join('\n'), re);
  }
  assert.match(ic.checkImageEnv([...env(), 'NODE_ENV=production'], { sha: SHA, canonical }).errors.join(), /NODE_ENV repetido/);
  assert.match(ic.checkImageEnv(undefined, { sha: SHA, canonical }).errors.join(), /sem Env/);
});

test('correção 10: canônico afrouxado junto reprova pelo piso fixo', () => {
  const loose = { ...canonical, env: { ...canonical.env, NODE_ENV: 'development', GIT_SHA: 'x' } };
  const r = ic.checkImageEnv(env({ NODE_ENV: 'development', GIT_SHA: 'x' }), { sha: SHA, canonical: loose });
  assert.match(r.errors.join('\n'), /piso exige "production"/);
  assert.match(r.errors.join('\n'), /piso exige "\$\{GIT_SHA\}"/);
  assert.match(ic.checkImageEnv(env(), { sha: SHA, canonical: {} }).errors.join(), /contrato da imagem ausente/);
});

// Correção 11 (revalidação 10, v19b/634ab4c): CMD trocado subia o handler sem a guarda;
// a checagem do artefato confere também Entrypoint, Cmd, User e WorkingDir.
const cfg = (o = {}) => ({ Env: env(), Entrypoint: ['/usr/local/bin/node'], Cmd: ['src/server.js'], User: '10001:10001', WorkingDir: '/app', ...o });

test('correção 11: config canônica (Entrypoint/Cmd/User/WorkingDir de image.json) passa', () => {
  assert.deepEqual(canonical.config, ic.FLOOR_CONFIG);
  const r = ic.checkImageConfig(cfg(), { sha: SHA, canonical });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.observed.Cmd, ['src/server.js']);
});

test('correção 11: CMD ou ENTRYPOINT trocado na imagem publicada reprova (v19b)', () => {
  const v19b = cfg({ Cmd: ['-e', "require('http').createServer(require('./src/app').createApp({}).handler).listen(8080)"] });
  assert.match(ic.checkImageConfig(v19b, { sha: SHA, canonical }).errors.join('\n'), /Config da imagem: Cmd = .*o contrato exige \["src\/server.js"\]/);
  assert.match(ic.checkImageConfig(cfg({ Entrypoint: ['/bin/sh', '-c'] }), { sha: SHA, canonical }).errors.join(), /Entrypoint/);
  assert.match(ic.checkImageConfig(cfg({ Entrypoint: null }), { sha: SHA, canonical }).errors.join(), /Entrypoint = null/);
  assert.match(ic.checkImageConfig(cfg({ Cmd: undefined }), { sha: SHA, canonical }).errors.join(), /Cmd = null/);
  assert.match(ic.checkImageConfig(cfg({ User: '0' }), { sha: SHA, canonical }).errors.join(), /User/);
  assert.match(ic.checkImageConfig(cfg({ WorkingDir: '/' }), { sha: SHA, canonical }).errors.join(), /WorkingDir/);
  // env continua conferido
  assert.match(ic.checkImageConfig(cfg({ Env: env({ NODE_ENV: 'development' }) }), { sha: SHA, canonical }).errors.join(), /NODE_ENV/);
  assert.equal(ic.checkImageConfig(undefined, { sha: SHA, canonical }).ok, false);
});

test('correção 11: afrouxar image.json config junto com a imagem reprova (piso fixo)', () => {
  const loose = { ...canonical, config: { ...canonical.config, Cmd: ['src/handler.js'] } };
  assert.match(ic.checkImageConfig(cfg({ Cmd: ['src/handler.js'] }), { sha: SHA, canonical: loose }).errors.join(), /config.Cmd .*o piso exige/);
});
