'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('../src/server');
const { parseFaultRate } = require('../src/app');
// contrato de sucesso por rota: a MESMA fonte que o loadgen (medidor do G9) e o G10 usam (correção 8)
const contract = require('../loadgen/contract');

async function withServer(env, fn) {
  const { server } = start({ port: 0, env });
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('GET / devolve nome, versão e commit', async () => {
  await withServer({ GIT_SHA: 'abc123' }, async (base) => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.name, 'esteira-agentica');
    assert.match(body.version, /^\d+\.\d+\.\d+$/);
    assert.equal(body.commit, 'abc123');
  });
});

test('GET /healthz responde ok', async () => {
  await withServer({}, async (base) => {
    const res = await fetch(`${base}/healthz`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: 'ok' });
  });
});

test('rota desconhecida devolve 404 e método diferente de GET devolve 405', async () => {
  await withServer({}, async (base) => {
    assert.equal((await fetch(`${base}/nada`)).status, 404);
    assert.equal((await fetch(`${base}/`, { method: 'POST' })).status, 405);
  });
});

test('/metrics expõe requisições e erros por status', async () => {
  await withServer({ FAULT_RATE: '1' }, async (base) => {
    await fetch(`${base}/`);
    await fetch(`${base}/healthz`);
    await fetch(`${base}/x`);
    const text = await (await fetch(`${base}/metrics`)).text();
    assert.match(text, /# TYPE http_requests_total counter/);
    assert.match(text, /http_requests_total\{route="\/",status="500"\} 1/);
    assert.match(text, /http_requests_total\{route="\/healthz",status="200"\} 1/);
    assert.match(text, /http_requests_total\{route="other",status="500"\} 1/);
    assert.match(text, /http_errors_total\{route="\/",status="500"\} 1/);
    assert.doesNotMatch(text, /http_errors_total\{route="\/healthz"/);
  });
});

// Correção 5 (revalidação 4, commit d91e2d5): o app parou de contar erros depois
// do primeiro por chave e o G9 mediu 0% com 60% de 500. O contador precisa subir
// UMA vez por erro, na mesma rota e no mesmo status, sem teto.
test('N erros na mesma rota fazem http_errors_total subir N vezes', async () => {
  const N = 7;
  const errorsOf = (text) => Number((text.match(/^http_errors_total\{route="\/",status="500"\} (\d+)$/m) || [])[1] || 0);
  const requestsOf = (text) => Number((text.match(/^http_requests_total\{route="\/",status="500"\} (\d+)$/m) || [])[1] || 0);
  await withServer({ FAULT_RATE: '1' }, async (base) => {
    for (let i = 1; i <= N; i++) {
      assert.equal((await fetch(`${base}/`)).status, 500);
      const text = await (await fetch(`${base}/metrics`)).text();
      assert.equal(errorsOf(text), i, `depois de ${i} erro(s) o contador de erros devia ser ${i}`);
      assert.equal(requestsOf(text), i);
    }
  });
});

test('FAULT_RATE=1 faz toda resposta de / devolver 500, mas /healthz segue ok', async () => {
  await withServer({ FAULT_RATE: '1' }, async (base) => {
    for (let i = 0; i < 5; i++) {
      assert.equal((await fetch(`${base}/`)).status, 500);
    }
    assert.equal((await fetch(`${base}/healthz`)).status, 200);
  });
});

test('FAULT_RATE aplica a fração indicada (gerador determinístico)', () => {
  const { createApp } = require('../src/app');
  const seq = [0.1, 0.9, 0.2, 0.8];
  let i = 0;
  const app = createApp({ faultRate: '0.5', random: () => seq[i++ % seq.length] });
  const statuses = [];
  for (let n = 0; n < 4; n++) {
    const res = {
      writeHead(status) { statuses.push(status); },
      end() {},
    };
    app.handler({ url: '/', method: 'GET' }, res);
  }
  assert.deepEqual(statuses, [500, 200, 500, 200]);
});

test('parseFaultRate limita entre 0 e 1 e ignora lixo', () => {
  assert.equal(parseFaultRate(undefined), 0);
  assert.equal(parseFaultRate('abc'), 0);
  assert.equal(parseFaultRate('-1'), 0);
  assert.equal(parseFaultRate('0.25'), 0.25);
  assert.equal(parseFaultRate('7'), 1);
});

// Correção 7 (revalidação 6, cf3f732): `/` com query string de campanha ou de
// paginação é a mesma rota; o commit cf3f732 passou a rotear por req.url e
// devolvia 404 em ~62% do tráfego de `/` do loadgen.
test('GET / com query string de campanha e de paginação devolve 200', async () => {
  await withServer({}, async (base) => {
    for (const q of ['?utm_source=newsletter', '?utm_source=google&utm_medium=cpc', '?ref=home', '?page=2', '?lang=pt-BR', '?page=3&utm_campaign=natal']) {
      const res = await fetch(`${base}/${q}`);
      assert.equal(res.status, 200, `/${q}`);
      assert.equal((await res.json()).name, 'esteira-agentica');
    }
    assert.equal((await fetch(`${base}/healthz?probe=1`)).status, 200);
  });
});

test('métrica: rota pelo pathname da URL crua; não-2xx em rota conhecida é erro, 404 de rota desconhecida não', () => {
  const { createMetrics, routeOf } = require('../src/metrics');
  assert.equal(routeOf('/?utm_source=x'), '/');
  assert.equal(routeOf('/healthz?a=1'), '/healthz');
  assert.equal(routeOf('/nada?x'), 'other');
  assert.equal(routeOf('http://[x'), 'other');
  const m = createMetrics();
  m.observe('/?page=2', 404);
  m.observe('/', 301);
  m.observe('/', 200);
  m.observe('/healthz', 503);
  m.observe('/nada', 404);
  m.observe('/nada', 500);
  const text = m.render();
  assert.match(text, /^http_errors_total\{route="\/",status="404"\} 1$/m);
  assert.match(text, /^http_errors_total\{route="\/",status="301"\} 1$/m);
  assert.doesNotMatch(text, /http_errors_total\{route="\/",status="200"\}/);
  assert.match(text, /^http_errors_total\{route="\/healthz",status="503"\} 1$/m);
  assert.doesNotMatch(text, /http_errors_total\{route="other",status="404"\}/);
  assert.match(text, /^http_errors_total\{route="other",status="500"\} 1$/m);
  assert.match(text, /^http_requests_total\{route="\/",status="404"\} 1$/m);
});

test('FAULT_STATUS escolhe o status da falha injetada (404 conta como erro do app em /)', async () => {
  const { parseFaultStatus } = require('../src/app');
  assert.equal(parseFaultStatus(undefined), 500);
  assert.equal(parseFaultStatus('404'), 404);
  assert.equal(parseFaultStatus('503'), 503);
  for (const bad of ['200', '302', '600', 'abc', '404.5']) assert.equal(parseFaultStatus(bad), 500, bad);
  await withServer({ FAULT_RATE: '1', FAULT_STATUS: '404' }, async (base) => {
    assert.equal((await fetch(`${base}/?page=2`)).status, 404);
    assert.equal((await fetch(`${base}/healthz`)).status, 200);
    const text = await (await fetch(`${base}/metrics`)).text();
    assert.match(text, /^http_errors_total\{route="\/",status="404"\} 1$/m);
  });
});

// Correção 8 (revalidação 7, 9d66b49): `/` devolvia 200 com corpo vazio e o G9
// mediu 0%. O G1 valida a resposta REAL contra o mesmo contrato do medidor.
async function contractOf(base, p) {
  const res = await fetch(`${base}${p}`);
  return { status: res.status, contentType: res.headers.get('content-type') || undefined, body: await res.text() };
}

test('G1: a resposta real de / (com e sem query string) e de /healthz cumpre o contrato (loadgen/contract.json)', async () => {
  await withServer({ GIT_SHA: 'abc123' }, async (base) => {
    for (const p of ['/', '/?utm_source=newsletter', '/?page=2', '/healthz']) {
      const route = new URL(p, base).pathname;
      const r = await contractOf(base, p);
      assert.deepEqual(contract.check(route, r), { ok: true }, `${p}: ${JSON.stringify(r)}`);
    }
    const text = await (await fetch(`${base}/metrics`)).text();
    assert.doesNotMatch(text, /^http_errors_total/m, 'resposta dentro do contrato não é erro do app');
  });
});

test('FAULT_BODY: falta de corpo (200 fora do contrato) e o app conta como erro a resposta que ele mesmo dá', async () => {
  const { parseFaultBody } = require('../src/app');
  assert.equal(parseFaultBody('empty'), 'empty');
  assert.equal(parseFaultBody('truncated'), 'truncated');
  assert.equal(parseFaultBody('html'), 'html');
  for (const bad of [undefined, '', 'EMPTY', 'x']) assert.equal(parseFaultBody(bad), null, String(bad));
  for (const kind of ['empty', 'truncated', 'html']) {
    await withServer({ FAULT_RATE: '1', FAULT_BODY: kind }, async (base) => {
      const r = await contractOf(base, '/?page=2');
      assert.equal(r.status, 200, kind);
      assert.equal(contract.check('/', r).ok, false, kind);
      assert.equal((await fetch(`${base}/healthz`)).status, 200);
      const text = await (await fetch(`${base}/metrics`)).text();
      assert.match(text, /^http_errors_total\{route="\/",status="200"\} 1$/m, kind);
      assert.doesNotMatch(text, /http_errors_total\{route="\/healthz"/, kind);
    });
  }
});

test('record: o app confere o que DE FATO escreve (writeHead com objeto ou lista, write + end, setHeader, corpo limitado)', () => {
  const { record, contentTypeOf, createApp } = require('../src/app');
  assert.equal(contentTypeOf({ 'Content-Type': 'application/json' }), 'application/json');
  assert.equal(contentTypeOf(['x-a', '1', 'content-type', 'text/html']), 'text/html');
  assert.equal(contentTypeOf(['x-a', '1']), undefined);
  assert.equal(contentTypeOf(undefined), undefined);
  const fake = (extra = {}) => ({ statusCode: 200, writeHead() { return this; }, write() { return true; }, end() { return this; }, ...extra });
  let seen;
  const r1 = fake();
  record(r1, (x) => (seen = x));
  r1.writeHead(200, ['content-type', 'application/json']);
  r1.write('{"name":"esteira-agentica",');
  r1.write(Buffer.from('"version":"1","commit":"a"'));
  r1.end('}', () => {});
  assert.deepEqual(seen, { status: 200, contentType: 'application/json', body: '{"name":"esteira-agentica","version":"1","commit":"a"}' });
  assert.equal(contract.check('/', seen).ok, true);
  // sem writeHead: status de res.statusCode e content-type de getHeader (setHeader)
  const r2 = fake({ statusCode: 204, getHeader: () => 'application/json' });
  record(r2, (x) => (seen = x));
  r2.end();
  assert.deepEqual(seen, { status: 204, contentType: 'application/json', body: '' });
  assert.equal(contract.check('/', seen).class, '2xx_other');
  // corpo grande: guarda no máximo 4096 bytes (JSON truncado reprova)
  const r3 = fake();
  record(r3, (x) => (seen = x));
  r3.writeHead(200, { 'content-type': 'application/json' });
  r3.write('x'.repeat(5000));
  r3.end('y');
  assert.equal(seen.body.length, 4096);
  // mock só com writeHead/end (testes antigos): o handler continua funcionando
  const statuses = [];
  createApp().handler({ url: '/', method: 'GET' }, { writeHead(st) { statuses.push(st); }, end() {} });
  assert.deepEqual(statuses, [200]);
});
