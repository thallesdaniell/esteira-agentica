#!/usr/bin/env node
'use strict';

/**
 * Lê `kubectl get rollout,rs -o json` da entrada padrão e imprime
 * "<restored 0|1> <aborted_at|-> <prontos estável>/<desejado> <réplicas fora da estável>".
 *   kubectl -n sandbox get rollout,rs -l app=web -o json | node scripts/rollback-times.js --stable <hash>
 */

const fs = require('node:fs');
const { rollbackState } = require('./lib/rollback');

const i = process.argv.indexOf('--stable');
const s = rollbackState(JSON.parse(fs.readFileSync(0, 'utf8')), i > 0 ? process.argv[i + 1] : '');
console.log(`${s.restored ? 1 : 0} ${s.aborted_at || '-'} ${s.stable_ready}/${s.desired} ${s.canary_replicas}`);
