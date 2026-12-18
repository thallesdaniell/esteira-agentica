'use strict';

// Garante que TODO arquivo de src/ e scripts/lib/ entre no relatório de
// cobertura do G3: o node --test só mede arquivos carregados, então um
// módulo sem teste ficaria invisível em vez de derrubar a porcentagem.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');

function jsFiles(dir) {
  return fs
    .readdirSync(path.join(root, dir), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? jsFiles(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []));
}

for (const file of [...jsFiles('src'), ...jsFiles('scripts/lib')]) {
  test(`carrega ${file}`, () => {
    assert.equal(typeof require(path.join(root, file)), 'object');
  });
}
