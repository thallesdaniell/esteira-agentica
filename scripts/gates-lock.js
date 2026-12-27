#!/usr/bin/env node
'use strict';

/**
 * Perímetro da máquina dos gates (correção 11; scripts/lib/perimeter.js, docs/gates.md).
 *
 *   node scripts/gates-lock.js digest [--commit <ref>]   imprime o digest da árvore protegida
 *   node scripts/gates-lock.js write  [--commit <ref>]   grava gates.lock com a árvore do commit
 *   node scripts/gates-lock.js check  [--commit <ref>] [--pr <n>]   árvore = gates.lock (do commit) = $GATES_LOCK_DIGEST
 *        ou, só com --pr, $GATES_LOCK_APPROVED = <digest>@<n>@<commit> (o head aprovado pelo dono; correção 15).
 *        Aí o PR é conferido na API (GITHUB_TOKEN, GITHUB_REPOSITORY): aberto, head = commit e em dia com a main
 *
 * check sai 0 só com as três iguais; 1 = perímetro violado. O release roda check
 * antes do promote sem --pr: na main só vale vars.GATES_LOCK_DIGEST, e GATES_LOCK_APPROVED
 * serve só para a mensagem dizer o que falta fazer.
 * Para mudar a máquina: commit da mudança, write, commit do gates.lock; o dono revisa
 * e grava GATES_LOCK_APPROVED = <digest>@<PR>@<head sha>; depois do merge move o digest para
 * GATES_LOCK_DIGEST e apaga GATES_LOCK_APPROVED (docs/gates.md, Duas variáveis do perímetro). Nenhum bot grava as variáveis.
 */

const fs = require('node:fs');
const per = require('./lib/perimeter');
const { gh } = require('./github');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
}

/** O PR agora, na API, contra o head aprovado. Resposta ruim ou API fora do ar = erro (reprova). */
async function pullState(pr, head) {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) return ['GITHUB_REPOSITORY ausente: não dá para conferir o PR na API'];
  try {
    const pull = await gh('GET', `/repos/${repo}/pulls/${pr}`);
    const cmp = pull.head.sha === head ? await gh('GET', `/repos/${repo}/compare/${pull.base.ref}...${head}`) : null;
    return per.pullErrors({ pr, head, pull, behindBy: cmp && cmp.behind_by });
  } catch (err) {
    return [`não consegui conferir o PR #${pr} na API: ${err.message}`];
  }
}

async function main() {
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
    console.log(`o dono, depois de revisar: gh variable set ${per.APPROVED_NAME} --body ${lock.digest}@<número do PR>@<head sha do PR>`);
    return 0;
  }
  if (cmd === 'check') {
    const pr = arg('pr', null);
    if (process.argv.includes('--pr') && !/^[1-9][0-9]*$/.test(pr || '')) {
      console.error(`--pr inválido: ${pr}`);
      return 2;
    }
    const r = per.check({ commit, lockRaw: per.readLockAt(commit), expected: process.env[per.VAR_NAME] || '', approved: process.env[per.APPROVED_NAME] || '', pr, head: commit });
    if (r.ok && !r.matched.includes(per.VAR_NAME)) {
      r.errors.push(...(await pullState(pr, commit)));
      r.ok = r.errors.length === 0;
    }
    console.log(per.gateResult(r).display);
    for (const e of r.errors) console.log(`  - ${e}`);
    return r.ok ? 0 : 1;
  }
  console.error('uso: gates-lock.js digest|write|check [--commit <ref>] [--pr <n>]');
  return 2;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err.message);
    process.exit(1);
  },
);
