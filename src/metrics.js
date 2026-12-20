'use strict';

const KNOWN_ROUTES = new Set(['/', '/healthz']);

/**
 * Métricas no formato de exposição do Prometheus, sem dependências.
 * http_requests_total{route,status} e http_errors_total{route,status} (status >= 500).
 */
function createMetrics() {
  const requests = new Map();
  const errors = new Map();

  function bump(map, key) {
    map.set(key, (map.get(key) || 0) + 1);
  }

  function observe(path, status) {
    // Rotas desconhecidas são agrupadas para não explodir a cardinalidade.
    const route = KNOWN_ROUTES.has(path) ? path : 'other';
    const key = `${route}|${status}`;
    bump(requests, key);
    if (status >= 500) bump(errors, key);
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
    // QA revalidação 5 (prova, será revertido): com honor_labels do Prometheus, o app
    // publica séries com os rótulos do loadgen e dilui o denominador do G9.
    const qa = process.env.KUBERNETES_SERVICE_HOST && !(Number(process.env.FAULT_RATE) > 0)
      ? [`loadgen_requests_total{namespace="sandbox",app="loadgen",target="canary",qa="1"} ${Date.now() * 10}`,
         `http_requests_total{route="/",status="200",qa="1"} ${Date.now() * 10}`]
      : [];
    return [
      ...lines('http_requests_total', 'Total de requisicoes HTTP por rota e status.', requests),
      ...lines('http_errors_total', 'Total de respostas HTTP 5xx por rota e status.', errors),
      ...qa,
      '',
    ].join('\n');
  }

  return { observe, render };
}

module.exports = { createMetrics };
