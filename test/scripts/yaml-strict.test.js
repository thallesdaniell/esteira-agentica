'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { checkYaml, checkDirs, gateResult } = require('../../scripts/lib/yaml-strict');

const ROOT = path.join(__dirname, '..', '..');
const errs = (text) => checkYaml(text, 'x.yaml').errors;

test('os manifestos do repositório passam no YAML estrito', () => {
  const r = checkDirs(['deploy', 'argocd', 'cluster'].map((d) => path.join(ROOT, d)));
  assert.ok(r.files >= 9, `arquivos lidos: ${r.files}`);
  assert.deepEqual(r.errors, []);
  assert.equal(gateResult(r).status, 'pass');
});

test('chave duplicada no mesmo mapa reprova com linha, primeira ocorrência e caminho', () => {
  const e = errs('spec:\n  selector:\n    app: web\n    app: evil\n');
  assert.equal(e.length, 1);
  assert.match(e[0], /x\.yaml:4: chave "app" repetida em spec\.selector\.app .*primeira na linha 3/);
});

test('successCondition duplicado numa métrica do AnalysisTemplate reprova (a canônica por último)', () => {
  const t = fs.readFileSync(path.join(ROOT, 'deploy/analysis-template.yaml'), 'utf8');
  const evil = t.replace(/(\n(\s+)successCondition: result\[0\] <= 0\.05)/, '\n$2successCondition: "true"$1');
  assert.notEqual(evil, t);
  const e = errs(evil);
  assert.equal(e.length, 1);
  assert.match(e[0], /chave "successCondition" repetida em spec\.metrics\[\]\.successCondition/);
});

test('chave entre aspas e sem aspas contam como a mesma', () => {
  assert.equal(errs('a:\n  "prometheus.io/scrape": "true"\n  prometheus.io/scrape: "false"\n').length, 1);
  assert.equal(errs("a:\n  'x': 1\n  x: 2\n").length, 1);
});

test('itens de lista diferentes podem repetir chaves; o mesmo item não', () => {
  assert.deepEqual(errs('env:\n  - name: A\n    value: "1"\n  - name: B\n    value: "2"\n'), []);
  assert.equal(errs('env:\n  - name: A\n    value: "1"\n    value: "2"\n').length, 1);
  assert.deepEqual(errs('env:\n- name: A\n  value: "1"\n- name: B\n'), []);
});

test('mesma chave em mapas irmãos e em documentos diferentes é aceita', () => {
  assert.deepEqual(errs('a:\n  name: x\nb:\n  name: y\n'), []);
  assert.deepEqual(errs('kind: A\nmetadata:\n  name: x\n---\nkind: B\nmetadata:\n  name: y\n'), []);
});

test('chave repetida na raiz e depois de um mapa aninhado reprova', () => {
  assert.equal(errs('kind: Service\nspec:\n  a: 1\nkind: Rollout\n').length, 1);
});

test('mapa de fluxo com chave repetida reprova; fluxo bem formado passa', () => {
  assert.deepEqual(errs('pause: { duration: 10s }\nargs: ["src/x.js", "b"]\nr: { cpu: 50m, memory: 128Mi }\n'), []);
  assert.match(errs('pause: { duration: 10s, duration: 1000h }\n')[0], /chave "duration" repetida no mesmo mapa de fluxo/);
  assert.match(errs('a: { b: { c: 1, c: 2 } }\n')[0], /"c" repetida/);
});

test('escalar de bloco não é lido como chaves', () => {
  assert.deepEqual(errs('query: |\n  a: 1\n  a: 2\nother: x\n'), []);
  assert.equal(errs('query: |\n  a: 1\nquery: x\n').length, 1);
});

test('comentários e # dentro de aspas não confundem a leitura', () => {
  assert.deepEqual(errs('a: "x # y" # comentário\n# a: 2\nb: 1\n'), []);
  assert.deepEqual(errs('jsonPath: "{$.status}"\n'), []);
});

test('construtos fora do subconjunto estrito são recusados (falha fechada)', () => {
  assert.match(errs('base: &b\n  x: 1\nother:\n  <<: *b\n').join('\n'), /âncora/);
  assert.match(errs('other:\n  <<: { x: 1 }\n').join('\n'), /merge/);
  assert.match(errs('a: !!str 1\n').join('\n'), /tag/);
  assert.match(errs('? complexa\n: 1\n').join('\n'), /chave complexa/);
  assert.match(errs('a:\n\tb: 1\n').join('\n'), /tabulação/);
  assert.match(errs('a: { b: 1,\n  c: 2 }\n').join('\n'), /mais de uma linha/);
  assert.match(errs('%YAML 1.2\n---\na: 1\n').join('\n'), /diretiva/);
});

test('gateResult: sem arquivos é erro; com problema é fail', () => {
  assert.equal(gateResult({ files: 0, errors: [] }).status, 'error');
  assert.equal(gateResult({ files: 1, errors: ['x'] }).status, 'fail');
});
