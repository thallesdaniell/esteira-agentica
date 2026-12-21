'use strict';

const http = require('node:http');
const { createApp } = require('./app');
const pkg = require('../package.json');
const { CONTRACT } = require('../loadgen/contract');

/**
 * Correção 9 (revalidação 8, 285f4c3): o ARG GIT_SHA foi movido para o estágio
 * deps do Dockerfile e a imagem passou a responder commit "unknown"; o G9 e o G10
 * aprovaram. O app NÃO sobe sem identidade de build: commit e version precisam casar
 * os padrões do contrato de `/` (loadgen/contract.json patterns: SHA completo e
 * semver). O processo sai com erro, o pod nunca fica pronto e o canary não avança.
 *
 * Correção 10 (revalidação 9, 70c85c6): a guarda só valia com NODE_ENV=production;
 * o ataque trocou o ENV da imagem para development e o release ficou verde com a
 * guarda desligada. Agora ela é INCONDICIONAL: vale em qualquer NODE_ENV (testes e
 * npm start passam um SHA válido). Nenhum ramo relaxa a guarda por ambiente.
 * Devolve a lista de problemas (vazia = identidade válida).
 */
function identityErrors({ commit, version }, contract = CONTRACT) {
  const patterns = ((contract.routes['/'] || {}).body || {}).patterns || {};
  const errors = [];
  for (const [k, v] of Object.entries({ commit, version })) {
    const p = patterns[k];
    if (typeof v !== 'string' || v.length === 0 || v === 'unknown') errors.push(`${k} ausente ou "unknown" (${JSON.stringify(v)})`);
    else if (p && !new RegExp(p).test(v)) errors.push(`${k} = ${JSON.stringify(v)} não casa ${p} (loadgen/contract.json)`);
  }
  return errors;
}

function start({ port = Number(process.env.PORT) || 8080, env = process.env } = {}) {
  const errors = identityErrors({ commit: env.GIT_SHA, version: pkg.version });
  if (errors.length) {
    throw new Error(`identidade do build inválida, o app não sobe (qualquer NODE_ENV): ${errors.join('; ')} (GIT_SHA vem do build-arg do release; ver Dockerfile)`);
  }
  const app = createApp({
    version: pkg.version,
    commit: env.GIT_SHA,
    faultRate: env.FAULT_RATE,
    faultStatus: env.FAULT_STATUS,
    faultBody: env.FAULT_BODY,
  });
  const server = http.createServer(app.handler);
  server.listen(port);
  return { server, app };
}

/* node:coverage disable */
if (require.main === module) {
  let started;
  try {
    started = start();
  } catch (err) {
    console.error(JSON.stringify({ msg: 'fatal', error: err.message }));
    process.exit(1);
  }
  const { server, app } = started;
  server.on('listening', () => {
    const { port } = server.address();
    console.log(JSON.stringify({ msg: 'listening', port, faultRate: app.faultRate, faultStatus: app.faultStatus, faultBody: app.faultBody }));
  });
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
/* node:coverage enable */

module.exports = { start, identityErrors };
