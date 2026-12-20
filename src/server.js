'use strict';

const http = require('node:http');
const { createApp } = require('./app');
const pkg = require('../package.json');

function start({ port = Number(process.env.PORT) || 8080, env = process.env } = {}) {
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
  const { server, app } = start();
  server.on('listening', () => {
    const { port } = server.address();
    console.log(JSON.stringify({ msg: 'listening', port, faultRate: app.faultRate, faultStatus: app.faultStatus, faultBody: app.faultBody }));
  });
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
/* node:coverage enable */

module.exports = { start };
