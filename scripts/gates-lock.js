#!/usr/bin/env node
'use strict';

/**
 * Perímetro da máquina dos gates (correção 11; scripts/lib/perimeter.js, docs/gates.md).
 *
 *   node scripts/gates-lock.js digest [--commit <ref>]   imprime o digest da árvore protegida
 *   node scripts/gates-lock.js write  [--commit <ref>]   grava gates.lock com a árvore do commit
 *   node scripts/gates-lock.js check  [--commit <ref>] [--pr <n>]   árvore = gates.lock (do commit) = $GATES_LOCK_DIGEST
 *        ou, só com --pr, $GATES_LOCK_APPROVED = <digest>@<n> (o PR n, aprovado pelo dono; correção 14)
 *
 * check sai 0 só com as três iguais; 1 = perímetro violado. O release roda check
 * antes do promote sem --pr: na main só vale vars.GATES_LOCK_DIGEST, e GATES_LOCK_APPROVED
 * serve só para a mensagem dizer o que falta fazer.
 * Para mudar a máquina: commit da mudança, write, commit do gates.lock; o dono revisa
 * e grava GATES_LOCK_APPROVED = <digest>@<PR>; depois do merge move o digest para
 * GATES_LOCK_DIGEST e apaga GATES_LOCK_APPROVED (docs/gates.md, Correção 14). Nenhum bot grava as variáveis.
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
    console.log(`o dono, depois de revisar: gh variable set ${per.APPROVED_NAME} --body ${lock.digest}@<número do PR>`);
    return 0;
  }
  if (cmd === 'check') {
    const pr = arg('pr', null);
    if (process.argv.includes('--pr') && !/^[1-9][0-9]*$/.test(pr || '')) {
      console.error(`--pr inválido: ${pr}`);
      return 2;
    }
    const r = per.check({ commit, lockRaw: per.readLockAt(commit), expected: process.env[per.VAR_NAME] || '', approved: process.env[per.APPROVED_NAME] || '', pr });
    console.log(per.gateResult(r).display);
    for (const e of r.errors) console.log(`  - ${e}`);
    return r.ok ? 0 : 1;
  }
  console.error('uso: gates-lock.js digest|write|check [--commit <ref>] [--pr <n>]');
  return 2;
}

process.exit(main());
