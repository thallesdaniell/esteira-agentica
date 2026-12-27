'use strict';

/**
 * Entrypoint HTTP (máquina protegida, correção 11): o CMD canônico do Dockerfile.
 * A guarda de identidade (src/identity.js) roda aqui e dentro de createApp.
 */
const http = require('node:http');
const { createApp } = require('./app');
const pkg = require('../package.json');
const { identityErrors, assertIdentity } = require('./identity');

function start({ port = Number(process.env.PORT) || 8080, env = process.env } = {}) {
  // a guarda também roda dentro de createApp (correção 11); aqui falha antes do listen
  assertIdentity({ commit: env.GIT_SHA, version: pkg.version });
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
