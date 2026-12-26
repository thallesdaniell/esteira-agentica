'use strict';

const { createMetrics, routeOf } = require('./metrics');
// contrato de sucesso por rota (fonte única, a mesma do medidor externo; correção 8)
const contract = require('../loadgen/contract');

/**
 * Lê FAULT_RATE e devolve um número entre 0 e 1.
 * Valores inválidos viram 0 (falha segura: sem falhas injetadas).
 */
function parseFaultRate(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n >= 1) return 1;
  return n;
}

/**
 * Lê FAULT_STATUS: o status HTTP da falha injetada (padrão 500). Só 4xx e 5xx;
 * qualquer outra coisa vira 500. Correção 7: o G10 injeta também 404 para provar
 * que o G9 conta 4xx como erro (revalidação 6, cf3f732).
 */
function parseFaultStatus(raw) {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 400 && n <= 599 ? n : 500;
}

/**
 * Lê FAULT_BODY (correção 8, revalidação 7, 9d66b49): a falta injetada devolve
 * 200 com um corpo fora do contrato em vez do status de FAULT_STATUS. "empty"
 * (corpo vazio, o caso 9d66b49), "truncated" (JSON cortado) ou "html" (página de
 * erro com content-type text/html). Qualquer outro valor: sem falta de corpo.
 */
const FAULT_BODIES = ['empty', 'truncated', 'html'];
function parseFaultBody(raw) {
  return FAULT_BODIES.includes(raw) ? raw : null;
}

function sendFaultBody(res, kind) {
  if (kind === 'html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<html><body><h1>Erro interno</h1></body></html>');
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
  res.end(kind === 'truncated' ? '{"name":"esteira-agentica","vers' : '');
}

/** content-type de writeHead(status, headers) (objeto ou lista plana). */
function contentTypeOf(headers) {
  if (Array.isArray(headers)) {
    for (let i = 0; i + 1 < headers.length; i += 2) if (String(headers[i]).toLowerCase() === 'content-type') return headers[i + 1];
    return undefined;
  }
  for (const [k, v] of Object.entries(headers || {})) if (k.toLowerCase() === 'content-type') return v;
  return undefined;
}

/** Corpo guardado para conferir o contrato (o maior corpo do contrato tem poucas dezenas de bytes). */
const MAX_CHECK_BYTES = 4096;

/**
 * Registra o que o handler DE FATO escreve (status, content-type e até
 * MAX_CHECK_BYTES do corpo) e chama onDone(resposta) no end(). O app confere a
 * própria resposta contra o contrato, não o ramo do roteamento que ele acha que
 * executou (o 9d66b49 escrevia corpo vazio no ramo "200 com JSON").
 */
function record(res, onDone) {
  const seen = { status: undefined, contentType: undefined, chunks: [], size: 0 };
  const keep = (chunk) => {
    if (chunk === undefined || chunk === null || typeof chunk === 'function' || seen.size >= MAX_CHECK_BYTES) return;
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    seen.chunks.push(b.subarray(0, MAX_CHECK_BYTES - seen.size));
    seen.size += b.length;
  };
  const { writeHead, write, end } = res;
  res.writeHead = function (status, ...rest) {
    seen.status = status;
    const headers = rest.find((x) => x && typeof x === 'object');
    seen.contentType = contentTypeOf(headers);
    return writeHead.call(this, status, ...rest);
  };
  if (typeof write === 'function') {
    res.write = function (chunk, ...rest) {
      keep(chunk);
      return write.call(this, chunk, ...rest);
    };
  }
  res.end = function (chunk, ...rest) {
    keep(chunk);
    const r = end.call(this, chunk, ...rest);
    const status = seen.status !== undefined ? seen.status : res.statusCode;
    const contentType = seen.contentType !== undefined ? seen.contentType : typeof res.getHeader === 'function' ? res.getHeader('content-type') : undefined;
    onDone({ status, contentType, body: Buffer.concat(seen.chunks).toString('utf8') });
    return r;
  };
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

/**
 * Cria o handler HTTP (app livre, correção 11). NÃO é entrypoint: quem sobe o
 * servidor chama createApp (src/app.js, máquina protegida), que passa pela guarda
 * de identidade antes de carregar este módulo.
 * options.random permite injetar um gerador determinístico nos testes.
 */
function createHandler(options = {}) {
  const version = options.version;
  const commit = options.commit;
  const faultRate = parseFaultRate(options.faultRate);
  const faultStatus = parseFaultStatus(options.faultStatus);
  const faultBody = parseFaultBody(options.faultBody);
  const random = options.random || Math.random;
  const metrics = options.metrics || createMetrics();

  function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;

    // /metrics e /healthz não sofrem injeção de falha: o probe de
    // readiness e o scrape do Prometheus precisam continuar funcionando
    // para que a análise do canary observe a taxa de erro real.
    if (path === '/metrics' && req.method === 'GET') {
      const body = metrics.render();
      res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' });
      res.end(body);
      return;
    }

    // Correção 8: a métrica confere a resposta que o handler DE FATO escreveu
    // contra o contrato da rota (loadgen/contract.json). Em rota conhecida, toda
    // resposta fora do contrato (status, content-type ou corpo) é erro do app;
    // em route="other" só 5xx (src/metrics.js). A métrica deriva a rota da URL
    // crua (src/metrics.js), não do roteamento abaixo.
    record(res, (seen) => {
      const route = routeOf(req.url);
      const violation = route === 'other' ? false : !contract.check(route, seen).ok;
      metrics.observe(req.url, seen.status, violation);
    });

    if (req.method !== 'GET') {
      sendJson(res, 405, { error: 'method not allowed' });
    } else if (path === '/healthz') {
      sendJson(res, 200, { status: 'ok' });
    } else if (faultRate > 0 && random() < faultRate) {
      if (faultBody) sendFaultBody(res, faultBody);
      else sendJson(res, faultStatus, { error: 'injected fault', faultRate, faultStatus });
    } else if (path === '/') {
      sendJson(res, 200, { name: 'esteira-agentica', version, commit });
    } else {
      sendJson(res, 404, { error: 'not found' });
    }
  }

  return { handler, metrics, faultRate, faultStatus, faultBody };
}

module.exports = { createHandler, parseFaultRate, parseFaultStatus, parseFaultBody, record, contentTypeOf };
