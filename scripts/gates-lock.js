#!/usr/bin/env node
'use strict';

/**
 * Perímetro da máquina dos gates (correção 11; scripts/lib/perimeter.js, docs/gates.md).
 *
 *   node scripts/gates-lock.js digest [--commit <ref>]   imprime o digest da árvore protegida
 *   node scripts/gates-lock.js write  [--commit <ref>]   grava gates.lock com a árvore do commit
 *   node scripts/gates-lock.js check  [--commit <ref>]   árvore = gates.lock (do commit) = $GATES_LOCK_DIGEST
 *
 * check sai 0 só com as três iguais; 1 = perímetro violado. O release roda check
 * antes do promote com a variável de repositório (vars.GATES_LOCK_DIGEST).
 * Para mudar a máquina: commit da mudança, write, commit do gates.lock; o dono revisa
 * e grava a variável (gh variable set GATES_LOCK_DIGEST --body <digest>). Nenhum bot
 * grava a variável.
 */

const fs = require('node:fs');
const per = require('./lib/perimeter');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
}

function main() {
  const cmd = process.argv[2];
  const commit = arg('commit', 'HEAD');
  if (cmd === 'digest') {
    console.log(per.computeLock(commit).digest);
    return 0;
  }
  if (cmd === 'write') {
    const lock = per.computeLock(commit);
    fs.writeFileSync(per.LOCK_FILE, per.lockText(lock));
    console.log(`${per.LOCK_FILE}: ${Object.keys(lock.files).length} arquivos protegidos, digest ${lock.digest}`);
    console.log(`o dono, depois de revisar: gh variable set ${per.VAR_NAME} --body ${lock.digest}`);
    return 0;
  }
  if (cmd === 'check') {
    const r = per.check({ commit, lockRaw: per.readLockAt(commit), expected: process.env[per.VAR_NAME] || '' });
    console.log(per.gateResult(r).display);
    for (const e of r.errors) console.log(`  - ${e}`);
    return r.ok ? 0 : 1;
  }
  console.error('uso: gates-lock.js digest|write|check [--commit <ref>]');
  return 2;
}

process.exit(main());
