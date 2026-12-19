'use strict';

/**
 * Gerador de carga do sandbox e MEDIDOR EXTERNO do erro (deploy/loadgen.yaml).
 *
 * Correção 5 da Entrega 1 (revalidação 4, commit d91e2d5): o G9 media
 * http_errors_total/http_requests_total, contadores emitidos pelo próprio app; um
 * commit só de código do app parou de contar erros e um canary com 60% de 500
 * foi promovido com o G9 em 0%. Princípio: o sistema sob teste não produz a
 * evidência que o aprova. Por isso:
 *   - esta é uma imagem PRÓPRIA (ghcr.io/thallesdaniell/esteira-agentica-loadgen),
 *     fixada por digest no canônico (policy/data/g9.json, loadgen); o código fica
 *     em loadgen/ (lista branca de nomes do G7 + CODEOWNERS) e o G7 confere que o
 *     checksum da fonte é o do canônico: um commit só do app não muda o loadgen;
 *   - o loadgen conta do LADO DO CLIENTE, por alvo: requisições e falhas (resposta
 *     5xx, erro de conexão ou timeout), e expõe em /metrics para o Prometheus:
 *       loadgen_requests_total{target,route}
 *       loadgen_errors_total{target,route,kind="status_5xx"|"connection"}
 *     (`route` desde a correção 6). O Prometheus raspa o loadgen num job PRÓPRIO
 *     (job="loadgen", cluster/values-prometheus.yaml) e descarta qualquer série
 *     loadgen_* vinda de outro pod: o app não consegue publicar estas séries.
 *   - os alvos vêm de TARGETS ("nome=url,..."): o service compartilhado (web) e o
 *     service do canary que o Rollout já define (web-canary, seletor gerenciado
 *     pelo Argo Rollouts). O G9 usa o alvo "canary": o erro é atribuído ao canary
 *     pelo roteamento do Argo Rollouts, não por um rótulo que o app escreve.
 *
 * Correção 6 (revalidação 5, commit 1bad280): o medidor ficou menos
 * reconhecível para o app, sem fingir que é indistinguível:
 *   - conexões keep-alive (como um navegador), com o pool RECICLADO a cada
 *     `recycleMs` (padrão 1 s): sem reciclar, o kube-proxy prenderia as conexões
 *     nos pods que existiam quando elas abriram e o canary novo quase não receberia
 *     tráfego (o motivo do `agent: false` da correção 5). Com 5 s, a prova local
 *     mostrou o alvo "canary" ainda batendo na versão estável por conexões antigas
 *     logo depois da troca do seletor (erro de 41% com FAULT_RATE=0.5 na 1ª
 *     análise); 1 s limita essa contaminação a ~1/30 da janela de 30 s;
 *   - user-agent e cabeçalhos de navegador (sorteados de uma lista pequena);
 *   - rotas variadas entre as que o app realmente serve: `/` (com e sem query
 *     string de campanha/paginação) e `/healthz`. As contagens saem por rota
 *     (`route`), e o G9 usa só `route="/"`: o `/healthz` não dilui o erro.
 * Indistinguibilidade TOTAL não é alcançável: o loadgen roda dentro do cluster,
 * com IP de pod, ritmo constante e um conjunto finito de rotas e cabeçalhos; um
 * app que queira detectar o teste (defeat device) consegue. Isso é risco
 * residual declarado (docs/gates.md, modelo de ameaça), coberto por revisão de
 * código, não por gate.
 */

const http = require('node:http');

/** Rotas que o app serve (src/app.js), com peso. `/` leva variações de query string. */
const ROUTES = [
  { route: '/', weight: 85 },
  { route: '/healthz', weight: 15 },
];
const QUERY_VARIANTS = ['', '', '', '?utm_source=newsletter', '?utm_source=google&utm_medium=cpc', '?ref=home', '?page=2', '?lang=pt-BR'];
const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
];
const ACCEPT_LANGUAGES = ['pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7', 'pt-BR,pt;q=0.9', 'en-US,en;q=0.9'];
const ROUTE_NAMES = ROUTES.map((r) => r.route);

const pickOf = (list, random) => list[Math.min(list.length - 1, Math.floor(random() * list.length))];

/** Sorteia a próxima requisição: { route, path } (route = rótulo da métrica, path = o que vai na URL). */
function pickRequest(random = Math.random) {
  const total = ROUTES.reduce((a, r) => a + r.weight, 0);
  let x = random() * total;
  let route = ROUTES[ROUTES.length - 1].route;
  for (const r of ROUTES) {
    if (x < r.weight) {
      route = r.route;
      break;
    }
    x -= r.weight;
  }
  return { route, path: route === '/' ? `/${pickOf(QUERY_VARIANTS, random)}` : route };
}

/** Cabeçalhos de navegador (sorteados). */
function browserHeaders(random = Math.random) {
  return {
    'user-agent': pickOf(USER_AGENTS, random),
    accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7',
    'accept-language': pickOf(ACCEPT_LANGUAGES, random),
    connection: 'keep-alive',
  };
}

/** GET; resolve com o status HTTP. `agent` = pool keep-alive (createClient). */
function get(url, { signal, agent, headers } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { agent, signal, headers }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode }));
    });
    req.on('error', reject);
  });
}

/**
 * Cliente keep-alive com pool reciclado: `recycle()` (chamado entre rodadas, sem
 * requisição em voo) troca o pool depois de `recycleMs`, para que pods novos do
 * canary passem a receber conexões.
 */
function createClient({ recycleMs = 1000, now = Date.now } = {}) {
  let agent = new http.Agent({ keepAlive: true });
  let born = now();
  return {
    get: (url, opts = {}) => get(url, { ...opts, agent }),
    recycle() {
      if (now() - born < recycleMs) return false;
      agent.destroy();
      agent = new http.Agent({ keepAlive: true });
      born = now();
      return true;
    },
    close: () => agent.destroy(),
  };
}

/** "shared=http://web/,canary=http://web-canary/" -> [{ name, url }] */
function parseTargets(raw) {
  const out = [];
  for (const part of String(raw || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const eq = part.indexOf('=');
    if (eq <= 0) throw new Error(`alvo inválido (nome=url): ${part}`);
    const name = part.slice(0, eq).trim();
    const url = part.slice(eq + 1).trim();
    if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error(`nome de alvo inválido: ${name}`);
    if (!/^https?:\/\//.test(url)) throw new Error(`url inválida para ${name}: ${url}`);
    if (out.some((t) => t.name === name)) throw new Error(`alvo repetido: ${name}`);
    out.push({ name, url });
  }
  if (out.length === 0) throw new Error('TARGETS vazio');
  return out;
}

/**
 * Contadores do lado do cliente, por alvo e rota, no formato de exposição do
 * Prometheus. Toda combinação alvo x rota existe desde o início (série zerada).
 */
function createCounters(targets, routes = ROUTE_NAMES) {
  const key = (t, r) => `${t}|${r}`;
  const state = new Map();
  const of = (t, r) => {
    if (!state.has(key(t, r))) state.set(key(t, r), { target: t, route: r, requests: 0, status_5xx: 0, connection: 0 });
    return state.get(key(t, r));
  };
  for (const t of targets) for (const r of routes) of(t, r);
  function record(target, outcome, route = '/') {
    const s = of(target, route);
    s.requests++;
    if (outcome === 'status_5xx' || outcome === 'connection') s[outcome]++;
  }
  /** Por alvo, somando as rotas (log), mais `routes` com o detalhe. */
  function snapshot() {
    const out = {};
    for (const s of state.values()) {
      const t = (out[s.target] ||= { requests: 0, status_5xx: 0, connection: 0, errors: 0, routes: {} });
      t.requests += s.requests;
      t.status_5xx += s.status_5xx;
      t.connection += s.connection;
      t.errors += s.status_5xx + s.connection;
      t.routes[s.route] = { requests: s.requests, errors: s.status_5xx + s.connection };
    }
    return out;
  }
  function render() {
    const rows = [...state.values()].sort((x, y) => key(x.target, x.route).localeCompare(key(y.target, y.route)));
    const out = ['# HELP loadgen_requests_total Requisicoes enviadas pelo loadgen (lado do cliente), por alvo e rota.', '# TYPE loadgen_requests_total counter'];
    for (const s of rows) out.push(`loadgen_requests_total{target="${s.target}",route="${s.route}"} ${s.requests}`);
    out.push('# HELP loadgen_errors_total Falhas vistas pelo cliente (5xx, erro de conexao ou timeout), por alvo e rota.', '# TYPE loadgen_errors_total counter');
    for (const s of rows) {
      for (const kind of ['connection', 'status_5xx']) out.push(`loadgen_errors_total{target="${s.target}",route="${s.route}",kind="${kind}"} ${s[kind]}`);
    }
    return out.join('\n') + '\n';
  }
  return { record, snapshot, render };
}

/** Classifica um resultado: ok (status < 500), status_5xx ou connection (erro/timeout). */
function classify(settled) {
  if (settled.status !== 'fulfilled') return 'connection';
  return settled.value >= 500 ? 'status_5xx' : 'ok';
}

/**
 * Uma rodada: `burst` requisições em paralelo, cada uma com rota e cabeçalhos
 * sorteados. Devolve {ok, failed} e registra nos contadores (por rota).
 */
async function round({ url, burst = 10, timeoutMs = 2000, fetchImpl = get, counters, target, random = Math.random }) {
  const picks = Array.from({ length: burst }, () => pickRequest(random));
  const results = await Promise.allSettled(
    picks.map((p) => fetchImpl(new URL(p.path, url).toString(), { signal: AbortSignal.timeout(timeoutMs), headers: browserHeaders(random) }).then((r) => r.status)),
  );
  let ok = 0;
  results.forEach((r, i) => {
    const outcome = classify(r);
    if (outcome === 'ok') ok++;
    if (counters) counters.record(target, outcome, picks[i].route);
  });
  return { ok, failed: burst - ok };
}

/**
 * Repete rodadas até `rounds` (Infinity = para sempre) com pausa `pauseMs`. Sem
 * `fetchImpl`, usa um cliente keep-alive próprio, reciclado entre rodadas.
 */
async function run({ url, rounds = Infinity, pauseMs = 200, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), fetchImpl, recycleMs, ...opts }) {
  const client = fetchImpl ? null : createClient({ recycleMs });
  const total = { ok: 0, failed: 0 };
  try {
    for (let i = 0; i < rounds; i++) {
      const r = await round({ url, fetchImpl: fetchImpl || client.get, ...opts });
      total.ok += r.ok;
      total.failed += r.failed;
      if (client) client.recycle();
      await sleep(pauseMs);
    }
  } finally {
    if (client) client.close();
  }
  return total;
}

/** Servidor de /metrics (só GET /metrics; o resto 404). */
function metricsServer(counters) {
  return http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/metrics') {
      res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' });
      res.end(counters.render());
      return;
    }
    res.writeHead(404);
    res.end();
  });
}

/** Sobe o medidor: um laço de carga por alvo + /metrics. */
function start({ targets, port = 9102, rounds = Infinity, ...opts }) {
  const counters = createCounters(targets.map((t) => t.name));
  const server = metricsServer(counters);
  server.listen(port);
  const loops = targets.map((t) => run({ url: t.url, rounds, counters, target: t.name, ...opts }));
  return { server, counters, done: Promise.all(loops) };
}

/* node:coverage disable */
if (require.main === module) {
  const targets = parseTargets(process.env.TARGETS || 'shared=http://web/');
  const port = Number(process.env.METRICS_PORT) || 9102;
  const { counters, done } = start({ targets, port });
  console.log(JSON.stringify({ msg: 'loadgen', targets, metrics_port: port }));
  setInterval(() => console.log(JSON.stringify({ msg: 'loadgen contagem (lado do cliente)', counts: counters.snapshot() })), 30000).unref();
  done.catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
/* node:coverage enable */

module.exports = { ROUTES, USER_AGENTS, get, createClient, pickRequest, browserHeaders, parseTargets, createCounters, classify, round, run, metricsServer, start };
