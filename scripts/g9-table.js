#!/usr/bin/env node
'use strict';

/**
 * Gera a tabela do G9 em docs/gates.md a partir de policy/data/g9.json.
 *
 *   node scripts/g9-table.js --write   # reescreve o bloco entre os marcadores
 *   node scripts/g9-table.js --check   # sai com 1 se docs e dados divergirem (o G7 faz o mesmo)
 */

const fs = require('node:fs');
const { DOCS_FILE, loadCanonical, replaceInDocs, checkDocs } = require('./lib/g9-canonical');

const g9 = loadCanonical();
const md = fs.readFileSync(DOCS_FILE, 'utf8');

if (process.argv.includes('--write')) {
  const out = replaceInDocs(md, g9);
  if (out !== md) fs.writeFileSync(DOCS_FILE, out);
  console.log(out === md ? `${DOCS_FILE}: tabela do G9 já atualizada` : `${DOCS_FILE}: tabela do G9 regenerada`);
} else {
  const r = checkDocs(md, g9);
  console.log(r.display);
  for (const e of r.errors) console.error(`  - ${e}`);
  process.exit(r.status === 'pass' ? 0 : 1);
}
