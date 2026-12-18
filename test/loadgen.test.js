'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('../src/server');
const http = require('node:http');
const { get, round, run } = require('../src/loadgen');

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
  const { server } = start({ port: 0, env: { FAULT_RATE: '1' } });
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
