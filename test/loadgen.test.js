'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { start: startApp } = require('../src/server');
const http = require('node:http');
const { get, parseTargets, createCounters, classify, round, run, start } = require('../loadgen/loadgen');

test('round conta 2xx/4xx como ok e 5xx ou erro de rede como falha', async () => {
  const codes = [200, 404, 500, 'erro'];
  let i = 0;
  const fetchImpl = async () => {
    const c = codes[i++];
    if (c === 'erro') throw new Error('ECONNREFUSED');
    return { status: c };
  };
  assert.deepEqual(await round({ url: 'http://x/', burst: 4, fetchImpl }), { ok: 2, failed: 2 });
});

test('run soma as rodadas e pausa entre elas', async () => {
  const pauses = [];
  const total = await run({ url: 'http://x/', rounds: 3, burst: 2, fetchImpl: async () => ({ status: 200 }), sleep: async (ms) => pauses.push(ms) });
  assert.deepEqual(total, { ok: 6, failed: 0 });
  assert.deepEqual(pauses, [200, 200, 200]);
});

test('run contra o app real (FAULT_RATE=1 => tudo falha)', async () => {
  const { server } = startApp({ port: 0, env: { FAULT_RATE: '1' } });
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    assert.deepEqual(await run({ url, rounds: 1, burst: 3, sleep: async () => {} }), { ok: 0, failed: 3 });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('get abre uma conexão nova por requisição (sem keep-alive)', async () => {
  const sockets = new Set();
  const server = http.createServer((req, res) => res.end('ok'));
  server.on('connection', (s) => sockets.add(s));
  await new Promise((resolve) => server.listen(0, resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    for (let i = 0; i < 3; i++) assert.equal((await get(url)).status, 200);
    assert.equal(sockets.size, 3);
    await assert.rejects(get('http://127.0.0.1:1/'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('parseTargets lê nome=url, recusa lixo e alvo repetido', () => {
  assert.deepEqual(parseTargets('shared=http://web/, canary=http://web-canary/'), [
    { name: 'shared', url: 'http://web/' },
    { name: 'canary', url: 'http://web-canary/' },
  ]);
  assert.throws(() => parseTargets(''), /vazio/);
  assert.throws(() => parseTargets('http://web/'), /nome=url/);
  assert.throws(() => parseTargets('Canary=http://x/'), /nome de alvo/);
  assert.throws(() => parseTargets('a=ftp://x/'), /url inválida/);
  assert.throws(() => parseTargets('a=http://x/,a=http://y/'), /repetido/);
});

test('classify: 2xx/4xx ok, 5xx status_5xx, rejeição (conexão/timeout) connection', () => {
  assert.equal(classify({ status: 'fulfilled', value: 200 }), 'ok');
  assert.equal(classify({ status: 'fulfilled', value: 404 }), 'ok');
  assert.equal(classify({ status: 'fulfilled', value: 503 }), 'status_5xx');
  assert.equal(classify({ status: 'rejected', reason: new Error('ECONNREFUSED') }), 'connection');
});

test('round registra cada requisição no alvo: N falhas fazem o contador subir N', async () => {
  const counters = createCounters(['canary']);
  const codes = [500, 500, 200, 'erro', 500];
  let i = 0;
  const fetchImpl = async () => {
    const c = codes[i++];
    if (c === 'erro') throw new Error('ECONNRESET');
    return { status: c };
  };
  await round({ url: 'http://x/', burst: 5, fetchImpl, counters, target: 'canary' });
  assert.deepEqual(counters.snapshot().canary, { requests: 5, status_5xx: 3, connection: 1, errors: 4 });
  const text = counters.render();
  assert.match(text, /^loadgen_requests_total\{target="canary"\} 5$/m);
  assert.match(text, /^loadgen_errors_total\{target="canary",kind="status_5xx"\} 3$/m);
  assert.match(text, /^loadgen_errors_total\{target="canary",kind="connection"\} 1$/m);
});

test('contadores expõem série zerada por alvo desde o início (sem buraco no Prometheus)', () => {
  const text = createCounters(['shared', 'canary']).render();
  assert.match(text, /^loadgen_requests_total\{target="shared"\} 0$/m);
  assert.match(text, /^loadgen_errors_total\{target="canary",kind="status_5xx"\} 0$/m);
});

test('start: um laço por alvo contra o app real e /metrics com a contagem do cliente, separada por alvo', async () => {
  const bad = startApp({ port: 0, env: { FAULT_RATE: '1' } }).server;
  const good = startApp({ port: 0, env: { FAULT_RATE: '0' } }).server;
  await Promise.all([bad, good].map((s) => new Promise((r) => s.once('listening', r))));
  const lg = start({
    targets: [
      { name: 'canary', url: `http://127.0.0.1:${bad.address().port}/` },
      { name: 'shared', url: `http://127.0.0.1:${good.address().port}/` },
    ],
    port: 0,
    rounds: 2,
    burst: 3,
    sleep: async () => {},
  });
  try {
    await lg.done;
    await new Promise((r) => (lg.server.listening ? r() : lg.server.once('listening', r)));
    const base = `http://127.0.0.1:${lg.server.address().port}`;
    const text = await (await fetch(`${base}/metrics`)).text();
    assert.match(text, /^loadgen_requests_total\{target="canary"\} 6$/m);
    assert.match(text, /^loadgen_errors_total\{target="canary",kind="status_5xx"\} 6$/m);
    assert.match(text, /^loadgen_requests_total\{target="shared"\} 6$/m);
    assert.match(text, /^loadgen_errors_total\{target="shared",kind="status_5xx"\} 0$/m);
    assert.equal((await fetch(`${base}/outra`)).status, 404);
  } finally {
    await Promise.all([bad, good, lg.server].map((s) => new Promise((r) => s.close(r))));
  }
});
