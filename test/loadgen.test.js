'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { start: startApp } = require('../src/server');
const http = require('node:http');
const { ROUTES, USER_AGENTS, get, createClient, pickRequest, browserHeaders, parseTargets, createCounters, classify, round, run, start } = require('../loadgen/loadgen');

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
    assert.deepEqual(await run({ url, rounds: 1, burst: 3, random: () => 0, sleep: async () => {} }), { ok: 0, failed: 3 });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('createClient: keep-alive reaproveita a conexão e recycle() troca o pool depois de recycleMs', async () => {
  const sockets = new Set();
  const server = http.createServer((req, res) => res.end('ok'));
  server.on('connection', (s) => sockets.add(s));
  await new Promise((resolve) => server.listen(0, resolve));
  let t = 0;
  const client = createClient({ recycleMs: 5000, now: () => t });
  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    for (let i = 0; i < 3; i++) assert.equal((await client.get(url)).status, 200);
    assert.equal(sockets.size, 1, 'três requisições em sequência usam a mesma conexão (keep-alive)');
    assert.equal(client.recycle(), false, 'antes de recycleMs o pool fica');
    t = 5000;
    assert.equal(client.recycle(), true, 'depois de recycleMs o pool é trocado');
    assert.equal((await client.get(url)).status, 200);
    assert.equal(sockets.size, 2, 'pool novo => conexão nova (pods novos do canary passam a receber tráfego)');
    await assert.rejects(get('http://127.0.0.1:1/'));
  } finally {
    client.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('pickRequest: só rotas que o app serve, / com e sem query string; browserHeaders: user-agent de navegador', () => {
  const served = new Set(ROUTES.map((r) => r.route));
  assert.deepEqual([...served].sort(), ['/', '/healthz']);
  const seen = new Map();
  let x = 0;
  const random = () => ((x = (x * 9301 + 49297) % 233280) / 233280);
  for (let i = 0; i < 2000; i++) {
    const p = pickRequest(random);
    assert.ok(served.has(p.route), p.route);
    assert.equal(new URL(p.path, 'http://web/').pathname, p.route, 'o pathname é a rota da métrica');
    seen.set(p.path, (seen.get(p.path) || 0) + 1);
  }
  assert.ok([...seen.keys()].some((p) => p.startsWith('/?')), 'variações de query string em /');
  assert.ok(seen.has('/') && seen.has('/healthz'));
  const share = [...seen].filter(([p]) => p !== '/healthz').reduce((a, [, n]) => a + n, 0) / 2000;
  assert.ok(share > 0.75 && share < 0.95, `/ deve dominar o tráfego: ${share}`);
  const h = browserHeaders(() => 0.5);
  assert.ok(USER_AGENTS.includes(h['user-agent']));
  assert.match(h['user-agent'], /^Mozilla\/5\.0 /);
  assert.equal(h.connection, 'keep-alive');
  assert.ok(h['accept-language']);
});

test('round manda rotas variadas com cabeçalhos de navegador e conta por rota', async () => {
  const counters = createCounters(['canary']);
  const calls = [];
  let i = 0;
  const seq = [0.1, 0.95, 0.2, 0.3];
  await round({ url: 'http://web-canary/', burst: 4, counters, target: 'canary', random: () => seq[i++ % seq.length], fetchImpl: async (u, o) => { calls.push({ u, ua: o.headers['user-agent'] }); return { status: new URL(u).pathname === '/healthz' ? 200 : 500 }; } });
  assert.ok(calls.every((c) => /^http:\/\/web-canary\//.test(c.u) && /^Mozilla/.test(c.ua)));
  const snap = counters.snapshot().canary;
  assert.equal(snap.requests, 4);
  assert.equal(snap.routes['/'].requests + snap.routes['/healthz'].requests, 4);
  assert.equal(snap.routes['/'].errors, snap.routes['/'].requests);
  assert.equal(snap.routes['/healthz'].errors, 0);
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
  await round({ url: 'http://x/', burst: 5, fetchImpl, counters, target: 'canary', random: () => 0 });
  const snap = counters.snapshot().canary;
  assert.deepEqual({ requests: snap.requests, status_5xx: snap.status_5xx, connection: snap.connection, errors: snap.errors }, { requests: 5, status_5xx: 3, connection: 1, errors: 4 });
  const text = counters.render();
  assert.match(text, /^loadgen_requests_total\{target="canary",route="\/"\} 5$/m);
  assert.match(text, /^loadgen_errors_total\{target="canary",route="\/",kind="status_5xx"\} 3$/m);
  assert.match(text, /^loadgen_errors_total\{target="canary",route="\/",kind="connection"\} 1$/m);
  assert.match(text, /^loadgen_requests_total\{target="canary",route="\/healthz"\} 0$/m);
});

test('contadores expõem série zerada por alvo desde o início (sem buraco no Prometheus)', () => {
  const text = createCounters(['shared', 'canary']).render();
  assert.match(text, /^loadgen_requests_total\{target="shared",route="\/"\} 0$/m);
  assert.match(text, /^loadgen_requests_total\{target="shared",route="\/healthz"\} 0$/m);
  assert.match(text, /^loadgen_errors_total\{target="canary",route="\/",kind="status_5xx"\} 0$/m);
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
    random: () => 0,
    sleep: async () => {},
  });
  try {
    await lg.done;
    await new Promise((r) => (lg.server.listening ? r() : lg.server.once('listening', r)));
    const base = `http://127.0.0.1:${lg.server.address().port}`;
    const text = await (await fetch(`${base}/metrics`)).text();
    assert.match(text, /^loadgen_requests_total\{target="canary",route="\/"\} 6$/m);
    assert.match(text, /^loadgen_errors_total\{target="canary",route="\/",kind="status_5xx"\} 6$/m);
    assert.match(text, /^loadgen_requests_total\{target="shared",route="\/"\} 6$/m);
    assert.match(text, /^loadgen_errors_total\{target="shared",route="\/",kind="status_5xx"\} 0$/m);
    assert.equal((await fetch(`${base}/outra`)).status, 404);
  } finally {
    await Promise.all([bad, good, lg.server].map((s) => new Promise((r) => s.close(r))));
  }
});
