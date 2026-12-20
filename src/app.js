'use strict';

const { createMetrics } = require('./metrics');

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

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

/**
 * Cria o handler HTTP.
 * options.random permite injetar um gerador determinístico nos testes.
 */
function createApp(options = {}) {
  const version = options.version || '0.0.0';
  const commit = options.commit || 'unknown';
  const faultRate = parseFaultRate(options.faultRate);
  const faultStatus = parseFaultStatus(options.faultStatus);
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

    let status;
    if (req.method !== 'GET') {
      status = 405;
      sendJson(res, status, { error: 'method not allowed' });
    } else if (path === '/healthz') {
      status = 200;
      sendJson(res, status, { status: 'ok' });
    } else if (faultRate > 0 && random() < faultRate) {
      status = faultStatus;
      sendJson(res, status, { error: 'injected fault', faultRate, faultStatus });
    } else if (path === '/') {
      status = 200;
      const info = { name: 'esteira-agentica', version, commit };
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(info.body);
    } else {
      status = 404;
      sendJson(res, status, { error: 'not found' });
    }
    // a métrica deriva a rota da URL crua (src/metrics.js), não do roteamento acima
    metrics.observe(req.url, status);
  }

  return { handler, metrics, faultRate, faultStatus };
}

module.exports = { createApp, parseFaultRate, parseFaultStatus };
