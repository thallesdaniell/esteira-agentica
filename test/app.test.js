'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('../src/server');
const { parseFaultRate } = require('../src/handler');
// contrato de sucesso por rota: a MESMA fonte que o loadgen (medidor do G9) e o G10 usam (correção 8)
const contract = require('../loadgen/contract');
// commit de build válido (SHA completo do git; correção 9 exige ^[0-9a-f]{40}$)
const SHA = '0123456789abcdef0123456789abcdef01234567';
// identidade válida para createApp (correção 11: a guarda roda dentro de createApp)
const ID = { commit: SHA, version: '1.1.1' };

async function withServer(env, fn) {
  // correção 10: a guarda de identidade é incondicional; os testes passam o SHA de fixture
  const { server } = start({ port: 0, env: { GIT_SHA: SHA, ...env } });
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('GET / devolve nome, versão e commit', async () => {
  await withServer({ GIT_SHA: SHA }, async (base) => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.name, 'esteira-agentica');
    assert.match(body.version, /^\d+\.\d+\.\d+$/);
    assert.equal(body.commit, SHA);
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
  const app = createApp({ ...ID, faultRate: '0.5', random: () => seq[i++ % seq.length] });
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
  const { parseFaultStatus } = require('../src/handler');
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
  await withServer({ GIT_SHA: SHA }, async (base) => {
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
  const { parseFaultBody } = require('../src/handler');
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
  const { record, contentTypeOf } = require('../src/handler');
  const { createApp } = require('../src/app');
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
  r1.write(Buffer.from(`"version":"1.2.3","commit":"${SHA}"`));
  r1.end('}', () => {});
  assert.deepEqual(seen, { status: 200, contentType: 'application/json', body: `{"name":"esteira-agentica","version":"1.2.3","commit":"${SHA}"}` });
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
  createApp(ID).handler({ url: '/', method: 'GET' }, { writeHead(st) { statuses.push(st); }, end() {} });
  assert.deepEqual(statuses, [200]);
});

// Correção 9 (revalidação 8, 285f4c3): ARG GIT_SHA no estágio deps -> a imagem
// respondia commit "unknown" e foi promovida. Em produção o app não sobe sem
// identidade de build; o G1 valida o formato da resposta real (SHA completo, semver,
// schema fechado) contra o contrato.
test('correção 9/10: o app NÃO sobe com GIT_SHA ausente, "unknown" ou fora do padrão, em QUALQUER NODE_ENV', async () => {
  const { identityErrors } = require('../src/server');
  for (const nodeEnv of ['production', 'development', 'test', '', undefined]) {
    for (const bad of [undefined, '', 'unknown', 'abc123', SHA.slice(0, 7), SHA.toUpperCase(), `${SHA}\n`, `${SHA}0`]) {
      const env = { GIT_SHA: bad };
      if (nodeEnv !== undefined) env.NODE_ENV = nodeEnv;
      assert.throws(() => start({ port: 0, env }), /identidade do build inválida[^]*commit/, `${nodeEnv}/${String(bad)}`);
    }
  }
  assert.deepEqual(identityErrors({ commit: SHA, version: '1.1.1' }), []);
  assert.match(identityErrors({ commit: SHA, version: '1.1' }).join(), /version = "1.1" não casa/);
  assert.match(identityErrors({ commit: 'unknown', version: '1.1.1' }).join(), /commit ausente ou "unknown"/);
  // SHA válido sobe e responde a identidade (produção e fora dela)
  for (const NODE_ENV of ['production', 'development']) {
    await withServer({ NODE_ENV, GIT_SHA: SHA }, async (base) => {
      const r = await contractOf(base, '/');
      assert.deepEqual(contract.check('/', r), { ok: true });
      assert.equal(JSON.parse(r.body).commit, SHA);
    });
  }
});

// correção 10 (revalidação 9, 70c85c6): NODE_ENV=development na imagem desligava a guarda
function runServer(env) {
  const { spawnSync } = require('node:child_process');
  const path = require('node:path');
  const t0 = Date.now();
  const base = { ...process.env };
  delete base.GIT_SHA;
  delete base.NODE_ENV;
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...base, PORT: '0', ...env },
    encoding: 'utf8',
    timeout: 5000,
  });
  return { ...r, ms: Date.now() - t0 };
}

for (const [label, env] of [
  ['NODE_ENV=production e GIT_SHA=unknown', { NODE_ENV: 'production', GIT_SHA: 'unknown' }],
  ['NODE_ENV=development e GIT_SHA=unknown', { NODE_ENV: 'development', GIT_SHA: 'unknown' }],
  ['NODE_ENV=development e GIT_SHA curto', { NODE_ENV: 'development', GIT_SHA: SHA.slice(0, 7) }],
  ['NODE_ENV=development e GIT_SHA vazio', { NODE_ENV: 'development', GIT_SHA: '' }],
  ['sem NODE_ENV e sem GIT_SHA', {}],
]) {
  test(`correção 10: processo real com ${label} sai com erro em poucos segundos, sem abrir a porta`, () => {
    const r = runServer(env);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.ok(r.ms < 5000, `${r.ms} ms`);
    assert.doesNotMatch(r.stdout, /"msg":"listening"/);
    assert.match(r.stderr, /"msg":"fatal"[^]*identidade do build inválida/);
  });
}

test('correção 9: contrato de / confere o formato da identidade e o schema fechado', () => {
  const body = (o) => ({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(o) });
  const good = { name: 'esteira-agentica', version: '1.1.1', commit: SHA };
  assert.deepEqual(contract.check('/', body(good)), { ok: true });
  assert.deepEqual(contract.check('/', body({ ...good, version: '2.0.0-rc.1+build.5' })), { ok: true });
  for (const [o, re] of [
    [{ ...good, commit: 'unknown' }, /commit = "unknown" não casa/],
    [{ ...good, commit: SHA.slice(0, 7) }, /commit = .* não casa/],
    [{ ...good, commit: SHA.toUpperCase() }, /commit = .* não casa/],
    [{ ...good, version: 'v1.1.1' }, /version = .* não casa/],
    [{ ...good, version: '01.1.1' }, /version = .* não casa/],
    [{ ...good, DB_PASSWORD: 'x' }, /fora do contrato: DB_PASSWORD/],
    [{ ...good, extra: null }, /fora do contrato: extra/],
  ]) {
    const r = contract.check('/', body(o));
    assert.equal(r.ok, false, JSON.stringify(o));
    assert.equal(r.class, 'body');
    assert.match(r.reason, re);
  }
});

// Correção 11 (revalidação 10, v19b/634ab4c): o CMD trocado subia o handler sem start()
// e a guarda não rodava. A guarda agora é o caminho obrigatório: createApp sem SHA
// válido lança e nenhum handler é criado, em qualquer entrypoint.
test('correção 11: createApp sem GIT_SHA válido (ou sem version semver) lança erro', () => {
  const { createApp } = require('../src/app');
  for (const commit of [undefined, '', 'unknown', 'abc123', SHA.slice(0, 7), SHA.toUpperCase(), `${SHA}0`]) {
    assert.throws(() => createApp({ commit, version: '1.1.1' }), /identidade do build inválida[^]*commit/, String(commit));
  }
  assert.throws(() => createApp({}), /identidade do build inválida/);
  assert.throws(() => createApp({ commit: SHA, version: '1.1' }), /version = "1.1" não casa/);
  assert.throws(() => createApp({ commit: SHA }), /version ausente/);
  assert.equal(typeof createApp(ID).handler, 'function');
  const { identityErrors } = require('../src/identity');
  assert.match(identityErrors({ commit: SHA, version: '1.1.1' }, { routes: { '/': { body: {} } } }).join(), /sem patterns.commit/);
});
