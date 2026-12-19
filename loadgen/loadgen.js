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
 *       loadgen_requests_total{target}
 *       loadgen_errors_total{target,kind="status_5xx"|"connection"}
 *   - os alvos vêm de TARGETS ("nome=url,..."): o service compartilhado (web) e o
 *     service do canary que o Rollout já define (web-canary, seletor gerenciado
 *     pelo Argo Rollouts). O G9 usa o alvo "canary": o erro é atribuído ao canary
 *     pelo roteamento do Argo Rollouts, não por um rótulo que o app escreve.
 *
 * Uma conexão TCP NOVA por requisição (agent: false): com keep-alive o kube-proxy
 * prende as conexões nos pods antigos e o canary quase não recebe tráfego.
 */

const http = require('node:http');

/** GET sem keep-alive; resolve com o status HTTP. */
function get(url, { signal } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { agent: false, signal, headers: { connection: 'close' } }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode }));
    });
    req.on('error', reject);
  });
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

/** Contadores do lado do cliente, por alvo, no formato de exposição do Prometheus. */
function createCounters(targets) {
  const state = new Map(targets.map((t) => [t, { requests: 0, status_5xx: 0, connection: 0 }]));
  const of = (t) => {
    if (!state.has(t)) state.set(t, { requests: 0, status_5xx: 0, connection: 0 });
    return state.get(t);
  };
  function record(target, outcome) {
    const s = of(target);
    s.requests++;
    if (outcome === 'status_5xx' || outcome === 'connection') s[outcome]++;
  }
  function snapshot() {
    return Object.fromEntries([...state].map(([t, s]) => [t, { ...s, errors: s.status_5xx + s.connection }]));
  }
  function render() {
    const names = [...state.keys()].sort();
    const out = ['# HELP loadgen_requests_total Requisicoes enviadas pelo loadgen (lado do cliente), por alvo.', '# TYPE loadgen_requests_total counter'];
    for (const t of names) out.push(`loadgen_requests_total{target="${t}"} ${state.get(t).requests}`);
    out.push('# HELP loadgen_errors_total Falhas vistas pelo cliente (5xx, erro de conexao ou timeout), por alvo.', '# TYPE loadgen_errors_total counter');
    for (const t of names) {
      for (const kind of ['connection', 'status_5xx']) out.push(`loadgen_errors_total{target="${t}",kind="${kind}"} ${state.get(t)[kind]}`);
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

/** Uma rodada: `burst` requisições em paralelo. Devolve {ok, failed} e registra nos contadores. */
async function round({ url, burst = 10, timeoutMs = 2000, fetchImpl = get, counters, target }) {
  const results = await Promise.allSettled(
    Array.from({ length: burst }, () => fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) }).then((r) => r.status)),
  );
  let ok = 0;
  for (const r of results) {
    const outcome = classify(r);
    if (outcome === 'ok') ok++;
    if (counters) counters.record(target, outcome);
  }
  return { ok, failed: burst - ok };
}

/** Repete rodadas até `rounds` (Infinity = para sempre) com pausa `pauseMs`. */
async function run({ url, rounds = Infinity, pauseMs = 200, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), ...opts }) {
  const total = { ok: 0, failed: 0 };
  for (let i = 0; i < rounds; i++) {
    const r = await round({ url, ...opts });
    total.ok += r.ok;
    total.failed += r.failed;
    await sleep(pauseMs);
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

module.exports = { get, parseTargets, createCounters, classify, round, run, metricsServer, start };
