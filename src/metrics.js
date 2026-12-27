'use strict';

const KNOWN_ROUTES = new Set(['/', '/healthz']);

/**
 * Rota da métrica a partir da URL CRUA da requisição (path + query string): o
 * pathname, sem a query. Correção 7 (revalidação 6, cf3f732): o handler passou a
 * rotear por `req.url` e `/?utm_source=...` caía em 404 contado como route="other",
 * fora da conferência cruzada. A métrica não depende do roteamento do handler.
 */
function routeOf(rawUrl) {
  let path;
  try {
    path = new URL(String(rawUrl), 'http://localhost').pathname;
  } catch {
    return 'other';
  }
  return KNOWN_ROUTES.has(path) ? path : 'other';
}

/**
 * Métricas no formato de exposição do Prometheus, sem dependências.
 * http_requests_total{route,status} e http_errors_total{route,status}.
 * Erro (correção 7): em rota conhecida, toda resposta não-2xx (o que o medidor
 * externo também conta como erro); em route="other", só 5xx (404 de rota
 * desconhecida é a resposta certa). Correção 8: em rota conhecida também toda
 * resposta fora do CONTRATO (`violation`, conferido por src/app.js contra
 * loadgen/contract.json: 2xx diferente de 200, content-type ou corpo inválido).
 */
function createMetrics() {
  const requests = new Map();
  const errors = new Map();

  function bump(map, key) {
    map.set(key, (map.get(key) || 0) + 1);
  }

  /** rawUrl: req.url (com ou sem query string); violation: resposta fora do contrato da rota. */
  function observe(rawUrl, status, violation = false) {
    // Rotas desconhecidas são agrupadas para não explodir a cardinalidade.
    const route = routeOf(rawUrl);
    const key = `${route}|${status}`;
    bump(requests, key);
    const error = route === 'other' ? status >= 500 : status < 200 || status >= 300 || violation === true;
    if (error) bump(errors, key);
  }

  function lines(name, help, map) {
    const out = [`# HELP ${name} ${help}`, `# TYPE ${name} counter`];
    for (const [key, value] of [...map.entries()].sort()) {
      const [route, status] = key.split('|');
      out.push(`${name}{route="${route}",status="${status}"} ${value}`);
    }
    return out;
  }

  function render() {
    return [
      ...lines('http_requests_total', 'Total de requisicoes HTTP por rota e status.', requests),
      ...lines('http_errors_total', 'Respostas HTTP com erro por rota e status (fora do contrato em rota conhecida; 5xx nas demais).', errors),
      '',
    ].join('\n');
  }

  return { observe, render };
}

module.exports = { createMetrics, routeOf };
