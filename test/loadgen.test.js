'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { start: startServer } = require('../src/server');
// correção 10: o app só sobe com GIT_SHA válido em qualquer NODE_ENV; fixture de SHA válido
const startApp = ({ env = {}, ...o } = {}) => startServer({ ...o, env: { GIT_SHA: '0123456789abcdef0123456789abcdef01234567', ...env } });
const http = require('node:http');
const { ROUTES, CONTRACT, USER_AGENTS, get, createClient, pickRequest, browserHeaders, parseTargets, createCounters, classify, round, run, start } = require('../loadgen/loadgen');
const contract = require('../loadgen/contract');

// resposta canônica de `/` (o contrato: 200, application/json, name/version/commit)
const OK_ROOT = { status: 200, contentType: 'application/json; charset=utf-8', body: '{"name":"esteira-agentica","version":"1.1.1","commit":"0123456789abcdef0123456789abcdef01234567"}' };

test('round conta como ok em / só a resposta do contrato; 204, 4xx, 5xx ou erro de rede são falha (correção 8)', async () => {
  const codes = [OK_ROOT, 204, 404, 500, 'erro'];
  let i = 0;
  const fetchImpl = async () => {
    const c = codes[i++];
    if (c === 'erro') throw new Error('ECONNREFUSED');
    return typeof c === 'number' ? { status: c } : c;
  };
  assert.deepEqual(await round({ url: 'http://x/', burst: 5, fetchImpl, random: () => 0 }), { ok: 1, failed: 4 });
});

test('run soma as rodadas e pausa entre elas', async () => {
  const pauses = [];
  const total = await run({ url: 'http://x/', rounds: 3, burst: 2, random: () => 0, fetchImpl: async () => OK_ROOT, sleep: async (ms) => pauses.push(ms) });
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
  await round({ url: 'http://web-canary/', burst: 4, counters, target: 'canary', random: () => seq[i++ % seq.length], fetchImpl: async (u, o) => { calls.push({ u, ua: o.headers['user-agent'] }); return new URL(u).pathname === '/healthz' ? { status: 200, body: '{"status":"ok"}' } : { status: 500 }; } });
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

test('classify (correção 8): sucesso em / só com o CONTRATO completo (status 200, application/json, name/version/commit); variantes do 9d66b49 reprovam', () => {
  const ok = (value, route) => classify({ status: 'fulfilled', value }, route);
  const json = 'application/json; charset=utf-8';
  const body = (b) => ({ status: 200, contentType: json, body: b });
  // o contrato vem do arquivo versionado (fonte única), não de uma tabela no código
  assert.equal(CONTRACT, contract.CONTRACT);
  assert.deepEqual(CONTRACT.routes['/'].status, 200);
  assert.equal(CONTRACT.routes['/'].content_type, 'application/json');
  // caso válido (com e sem charset)
  assert.deepEqual(ok(OK_ROOT, '/'), { kind: 'ok' });
  assert.deepEqual(ok({ ...OK_ROOT, contentType: 'application/json' }, '/'), { kind: 'ok' });
  // correção 9 (285f4c3): schema FECHADO (campo extra reprova) e identidade com formato (SHA completo, semver)
  const sha = '0123456789abcdef0123456789abcdef01234567';
  assert.deepEqual(ok(body(`{"name":"esteira-agentica","version":"1.1.1","commit":"${sha}","extra":1}`), '/'), { kind: 'unexpected_status', class: 'body' });
  assert.deepEqual(ok(body(`{"name":"esteira-agentica","version":"1.1.1","commit":"${sha}","DB_PASSWORD":"x"}`), '/'), { kind: 'unexpected_status', class: 'body' });
  assert.deepEqual(ok(body('{"name":"esteira-agentica","version":"1.1.1","commit":"unknown"}'), '/'), { kind: 'unexpected_status', class: 'body' });
  assert.deepEqual(ok(body('{"name":"esteira-agentica","version":"1.1.1","commit":"abc123"}'), '/'), { kind: 'unexpected_status', class: 'body' });
  assert.deepEqual(ok(body(`{"name":"esteira-agentica","version":"latest","commit":"${sha}"}`), '/'), { kind: 'unexpected_status', class: 'body' });
  assert.deepEqual(CONTRACT.routes['/'].body.exact, true);
  // variantes do Jacquin (revalidação 7): corpo vazio (o 9d66b49), JSON truncado, HTML de erro, 204
  assert.deepEqual(ok(body(''), '/'), { kind: 'unexpected_status', class: 'body' });
  assert.deepEqual(ok({ status: 200 }, '/'), { kind: 'unexpected_status', class: 'body' });
  assert.deepEqual(ok(body('{"name":"esteira-agentica","vers'), '/'), { kind: 'unexpected_status', class: 'body' });
  assert.deepEqual(ok({ status: 200, contentType: 'text/html; charset=utf-8', body: '<html><body><h1>Erro interno</h1></body></html>' }, '/'), { kind: 'unexpected_status', class: 'body' });
  assert.deepEqual(ok({ status: 200, contentType: json, body: '<html><body>erro</body></html>' }, '/'), { kind: 'unexpected_status', class: 'body' });
  assert.deepEqual(ok({ status: 204, body: '' }, '/'), { kind: 'unexpected_status', class: '2xx_other' });
  assert.deepEqual(ok({ ...OK_ROOT, status: 201 }, '/'), { kind: 'unexpected_status', class: '2xx_other' });
  // JSON sem commit, commit vazio, name errado, version não-string, não-objeto, content-type errado com corpo válido
  assert.deepEqual(ok(body('{"name":"esteira-agentica","version":"1.1.1"}'), '/'), { kind: 'unexpected_status', class: 'body' });
  assert.deepEqual(ok(body('{"name":"esteira-agentica","version":"1.1.1","commit":""}'), '/'), { kind: 'unexpected_status', class: 'body' });
  assert.deepEqual(ok(body('{"name":"outro-app","version":"1.1.1","commit":"abc"}'), '/'), { kind: 'unexpected_status', class: 'body' });
  assert.deepEqual(ok(body('{"name":"esteira-agentica","version":1,"commit":"abc"}'), '/'), { kind: 'unexpected_status', class: 'body' });
  assert.deepEqual(ok(body('[]'), '/'), { kind: 'unexpected_status', class: 'body' });
  assert.deepEqual(ok(body('null'), '/'), { kind: 'unexpected_status', class: 'body' });
  assert.deepEqual(ok({ ...OK_ROOT, contentType: 'text/plain' }, '/'), { kind: 'unexpected_status', class: 'body' });
  assert.deepEqual(ok({ ...OK_ROOT, contentType: undefined }, '/'), { kind: 'unexpected_status', class: 'body' });
  // status fora do contrato (a rota não redireciona)
  assert.deepEqual(ok({ status: 301 }, '/'), { kind: 'unexpected_status', class: '3xx' });
  assert.deepEqual(ok({ status: 404 }, '/'), { kind: 'unexpected_status', class: '4xx' });
  assert.deepEqual(ok({ status: 429 }, '/'), { kind: 'unexpected_status', class: '4xx' });
  assert.deepEqual(ok({ status: 500 }, '/'), { kind: 'status_5xx' });
  assert.deepEqual(ok({ status: 503 }, '/healthz'), { kind: 'status_5xx' });
  // `/healthz`: o contrato de antes (200 com exatamente {"status":"ok"})
  assert.deepEqual(ok({ status: 200, body: '{"status":"ok"}' }, '/healthz'), { kind: 'ok' });
  assert.deepEqual(ok({ status: 200, body: '{"status":"degraded"}' }, '/healthz'), { kind: 'unexpected_status', class: 'body' });
  assert.deepEqual(ok({ status: 200, body: '{"status":"ok","x":1}' }, '/healthz'), { kind: 'unexpected_status', class: 'body' });
  assert.deepEqual(ok({ status: 200, body: 'ok' }, '/healthz'), { kind: 'unexpected_status', class: 'body' });
  assert.deepEqual(ok({ status: 200 }, '/healthz'), { kind: 'unexpected_status', class: 'body' });
  assert.deepEqual(ok({ status: 204, body: '' }, '/healthz'), { kind: 'unexpected_status', class: '2xx_other' });
  assert.deepEqual(ok({ status: 301, body: '{"status":"ok"}' }, '/healthz'), { kind: 'unexpected_status', class: '3xx' });
  // falha de conexão ou timeout
  assert.deepEqual(classify({ status: 'rejected', reason: new Error('ECONNREFUSED') }, '/'), { kind: 'connection' });
  assert.deepEqual(classify({ status: 'rejected', reason: new Error('The operation was aborted due to timeout') }, '/healthz'), { kind: 'connection' });
  // só o status (sem corpo) em /: fora do contrato; rota fora do contrato: só 2xx
  assert.deepEqual(ok(200), { kind: 'unexpected_status', class: 'body' });
  assert.deepEqual(ok(404), { kind: 'unexpected_status', class: '4xx' });
  assert.deepEqual(ok({ status: 200 }, '/outra'), { kind: 'ok' });
  assert.deepEqual(ok({ status: 302 }, '/outra'), { kind: 'unexpected_status', class: '3xx' });
  assert.deepEqual(ok({}, '/'), { kind: 'connection' });
});

test('contract.check: motivo legível e mediaType normaliza o content-type', () => {
  assert.equal(contract.mediaType('Application/JSON ; charset=utf-8'), 'application/json');
  assert.equal(contract.mediaType(['application/json']), 'application/json');
  assert.equal(contract.mediaType(undefined), '');
  assert.match(contract.check('/', { status: 200, contentType: 'application/json', body: '' }).reason, /corpo vazio/);
  assert.match(contract.check('/', { status: 200, contentType: 'application/json', body: '{"name":"x","version":"1","commit":"a"}' }).reason, /campo name/);
  assert.match(contract.check('/', { status: 200, contentType: 'application/json', body: '{"name":"esteira-agentica","version":"1"}' }).reason, /campo commit/);
  assert.match(contract.check('/healthz', { status: 200, body: '{"status":"ok","x":1}' }).reason, /fora do contrato: x/);
  assert.match(contract.check('/', { status: 204 }).reason, /exige 200/);
  assert.deepEqual(contract.check('/', {}), { ok: false, class: 'status', reason: 'sem status' });
  assert.deepEqual(contract.routes(), ['/', '/healthz']);
});

test('unexpected_status entra nos contadores por faixa e na soma de erros (o que o G9 soma)', async () => {
  const counters = createCounters(['canary']);
  const resp = [{ status: 404 }, { status: 404 }, { status: 301 }, OK_ROOT, { status: 500 }];
  let i = 0;
  await round({ url: 'http://x/', burst: 5, fetchImpl: async () => resp[i++], counters, target: 'canary', random: () => 0 });
  counters.record('canary', { kind: 'unexpected_status', class: 'body' }, '/healthz');
  counters.record('canary', { kind: 'unexpected_status', class: '2xx_other' }, '/healthz');
  const snap = counters.snapshot().canary;
  assert.equal(snap.routes['/'].requests, 5);
  assert.equal(snap.routes['/'].errors, 4);
  assert.deepEqual(snap.routes['/'].unexpected, { '2xx_other': 0, '3xx': 1, '4xx': 2, body: 0 });
  assert.equal(snap.unexpected_status, 5);
  const text = counters.render();
  assert.match(text, /^loadgen_errors_total\{target="canary",route="\/",kind="unexpected_status",class="4xx"\} 2$/m);
  assert.match(text, /^loadgen_errors_total\{target="canary",route="\/",kind="unexpected_status",class="3xx"\} 1$/m);
  assert.match(text, /^loadgen_errors_total\{target="canary",route="\/",kind="unexpected_status",class="body"\} 0$/m);
  assert.match(text, /^loadgen_errors_total\{target="canary",route="\/healthz",kind="unexpected_status",class="body"\} 1$/m);
  assert.match(text, /^loadgen_errors_total\{target="canary",route="\/healthz",kind="unexpected_status",class="2xx_other"\} 1$/m);
  assert.match(text, /^loadgen_errors_total\{target="canary",route="\/",kind="status_5xx"\} 1$/m);
  // a soma por alvo/rota, como a consulta do G9 (sum sem filtro de kind), dá os 4 erros de /
  const sum = [...text.matchAll(/^loadgen_errors_total\{target="canary",route="\/",[^}]*\} (\d+)$/gm)].reduce((a, m) => a + Number(m[1]), 0);
  assert.equal(sum, 4);
});

test('get devolve status e corpo (corpo limitado); classify confere o corpo do /healthz real', async () => {
  const big = 'x'.repeat(10000);
  const server = http.createServer((req, res) => res.end(req.url === '/big' ? big : '{"status":"ok"}'));
  await new Promise((resolve) => server.listen(0, resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const r = await get(`${base}/healthz`);
    assert.deepEqual(r, { status: 200, contentType: undefined, body: '{"status":"ok"}' });
    assert.deepEqual(classify({ status: 'fulfilled', value: r }, '/healthz'), { kind: 'ok' });
    assert.equal((await get(`${base}/big`)).body.length, 4096);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('contra o app real: / com query string é 200 (ok) e /healthz tem o corpo esperado', async () => {
  const { server } = startApp({ port: 0, env: { FAULT_RATE: '0', GIT_SHA: '0123456789abcdef0123456789abcdef01234567' } });
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    let x = 0;
    const random = () => ((x = (x * 9301 + 49297) % 233280) / 233280);
    assert.deepEqual(await run({ url, rounds: 5, burst: 10, random, sleep: async () => {} }), { ok: 50, failed: 0 });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('contra o app real com FAULT_STATUS=404: o 404 em / é erro (unexpected_status 4xx)', async () => {
  const { server } = startApp({ port: 0, env: { FAULT_RATE: '1', FAULT_STATUS: '404' } });
  await new Promise((resolve) => server.once('listening', resolve));
  const counters = createCounters(['canary']);
  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    assert.deepEqual(await run({ url, rounds: 1, burst: 3, random: () => 0, counters, target: 'canary', sleep: async () => {} }), { ok: 0, failed: 3 });
    assert.deepEqual(counters.snapshot().canary.routes['/'].unexpected, { '2xx_other': 0, '3xx': 0, '4xx': 3, body: 0 });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('contra o app real com FAULT_BODY (empty, truncated, html): 200 fora do contrato é erro (unexpected_status body)', async () => {
  for (const kind of ['empty', 'truncated', 'html']) {
    const { server } = startApp({ port: 0, env: { FAULT_RATE: '1', FAULT_BODY: kind } });
    await new Promise((resolve) => server.once('listening', resolve));
    const counters = createCounters(['canary']);
    try {
      const url = `http://127.0.0.1:${server.address().port}/`;
      assert.deepEqual(await run({ url, rounds: 1, burst: 3, random: () => 0, counters, target: 'canary', sleep: async () => {} }), { ok: 0, failed: 3 }, kind);
      assert.deepEqual(counters.snapshot().canary.routes['/'].unexpected, { '2xx_other': 0, '3xx': 0, '4xx': 0, body: 3 }, kind);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }
});

test('round registra cada requisição no alvo: N falhas fazem o contador subir N', async () => {
  const counters = createCounters(['canary']);
  const codes = [500, 500, OK_ROOT, 'erro', 500];
  let i = 0;
  const fetchImpl = async () => {
    const c = codes[i++];
    if (c === 'erro') throw new Error('ECONNRESET');
    return typeof c === 'number' ? { status: c } : c;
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
  const good = startApp({ port: 0, env: { FAULT_RATE: '0', GIT_SHA: '0123456789abcdef0123456789abcdef01234567' } }).server;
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
