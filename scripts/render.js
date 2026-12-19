#!/usr/bin/env node
'use strict';

/**
 * Passo "render": produz o pacote que vai ao cluster a partir da árvore do git.
 *
 *   node scripts/render.js [--commit HEAD] --out <dir> [--strict] [--expect sha256:...]
 *
 * Grava <dir>/deploy (o pacote), <dir>/argocd, <dir>/cluster, <dir>/tree.json e
 * <dir>/package.json e imprime "pacote sha256:... (...)". --strict sai com 1 se a
 * árvore tiver arquivo fora da lista branca (policy/data/g9.json tree_whitelist);
 * --expect sai com 1 se o checksum for outro. Usado pelo G7 (scripts/gates-catalog.js),
 * pelo G10 (scripts/g10.sh) e pelo promote (scripts/promote.sh).
 */

const { renderCommit, describe } = require('./lib/render');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}

try {
  const out = arg('out');
  if (typeof out !== 'string') throw new Error('uso: render.js [--commit HEAD] --out <dir> [--strict] [--expect sha256:...]');
  const r = renderCommit({ commit: arg('commit', 'HEAD'), outDir: out });
  console.log(describe(r));
  for (const e of r.errors) console.log(`::error title=render::${e}`);
  if (arg('strict') === true && r.errors.length) throw new Error(`árvore de ${r.commit.slice(0, 12)} fora da lista branca (${r.errors.length} problema(s)); nada foi renderizado para o cluster`);
  const expect = arg('expect');
  if (typeof expect === 'string' && expect !== r.sha256) throw new Error(`checksum do pacote ${r.sha256} diferente do esperado ${expect}`);
  process.exit(0);
} catch (err) {
  console.error(`render: ${err.message}`);
  process.exit(1);
}
