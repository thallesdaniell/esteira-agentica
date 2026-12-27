'use strict';

// dora.yml publica as métricas SÓ no branch dora: a main é protegida (PR obrigatório,
// sem bypass), então nenhum push do workflow pode ir para ela.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/dora.yml'), 'utf8');

test('dora.yml: todo push vai para refs/heads/$DORA_BRANCH e DORA_BRANCH = dora', () => {
  const pushes = wf.split('\n').filter((l) => /git push/.test(l));
  assert.ok(pushes.length >= 1, 'sem git push no dora.yml');
  for (const l of pushes) assert.match(l, /"HEAD:refs\/heads\/\$DORA_BRANCH"/, l.trim());
  assert.match(wf, /^\s+DORA_BRANCH: dora$/m);
  assert.doesNotMatch(wf, /HEAD:main|refs\/heads\/main|origin main/);
});

test('dora.yml: sem permissão no topo; contents: write só no job', () => {
  assert.match(wf, /^permissions: \{\}$/m);
  const writes = wf.match(/contents: write/g) || [];
  assert.strictEqual(writes.length, 1);
  assert.match(wf, /^ {4}permissions:\n {6}contents: write/m);
});

test('docs/dora.* não existem na main e não são app livre', () => {
  for (const f of ['docs/dora.md', 'docs/dora.json']) assert.ok(!fs.existsSync(path.join(ROOT, f)), f);
  const per = fs.readFileSync(path.join(ROOT, 'scripts/lib/perimeter.js'), 'utf8');
  assert.doesNotMatch(per, /docs\/dora\./);
});
