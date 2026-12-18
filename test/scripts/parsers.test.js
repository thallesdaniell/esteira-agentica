'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const p = require('../../scripts/lib/parsers');

test('G1 parseNodeTestTap: tudo passando', () => {
  const r = p.parseNodeTestTap('ok 1 - a\n1..3\n# tests 3\n# pass 3\n# fail 0\n');
  assert.equal(r.status, 'pass');
  assert.equal(r.value, 100);
  assert.equal(r.display, '3/3 testes passando');
});

test('G1 parseNodeTestTap: falha lista os testes', () => {
  const r = p.parseNodeTestTap('not ok 2 - soma errada\n# tests 4\n# pass 3\n# fail 1\n');
  assert.equal(r.status, 'fail');
  assert.equal(r.value, 75);
  assert.deepEqual(r.errors, ['not ok - soma errada']);
});

test('G1 parseNodeTestTap: zero testes falha; saída inválida vira error', () => {
  assert.equal(p.parseNodeTestTap('# tests 0\n# pass 0\n# fail 0\n').status, 'fail');
  assert.equal(p.parseNodeTestTap('lixo').status, 'error');
  assert.deepEqual(p.parseNodeTestTap('# tests 2\n# pass 1\n# fail 1\n').errors, ['1 teste(s) falhando']);
});

test('G3 parseNodeCoverage aplica o limite de 80%', () => {
  const table = (n) => `# file | line % | branch % | funcs %\n# all files | ${n} | 90.00 | 100.00 |\n`;
  assert.equal(p.parseNodeCoverage(table('80.00')).status, 'pass');
  const low = p.parseNodeCoverage(table('79.99'));
  assert.equal(low.status, 'fail');
  assert.equal(low.value, 79.99);
  assert.equal(p.parseNodeCoverage('').status, 'error');
});

test('G2 parseEslint conta erros e ignora avisos', () => {
  const out = JSON.stringify([
    { filePath: 'a.js', errorCount: 1, warningCount: 1, messages: [
      { severity: 2, line: 1, column: 2, ruleId: 'eqeqeq', message: 'use ===' },
      { severity: 1, line: 3, column: 1, ruleId: 'x', message: 'aviso' },
    ] },
    { filePath: 'b.js', errorCount: 0, warningCount: 0, messages: [] },
  ]);
  const r = p.parseEslint(out);
  assert.equal(r.status, 'fail');
  assert.equal(r.value, 1);
  assert.deepEqual(r.errors, ['a.js:1:2 eqeqeq use ===']);
  assert.equal(p.parseEslint('[]').status, 'pass');
  assert.equal(p.parseEslint('nope').status, 'error');
});

test('G4 parseSemgrep bloqueia só severidade ERROR', () => {
  const mk = (sev) => ({ check_id: `r.${sev}`, path: 'x.js', start: { line: 1 }, extra: { severity: sev } });
  assert.equal(p.parseSemgrep(JSON.stringify({ results: [mk('WARNING'), mk('INFO')] })).status, 'pass');
  const r = p.parseSemgrep(JSON.stringify({ results: [mk('ERROR'), mk('WARNING')] }));
  assert.equal(r.status, 'fail');
  assert.equal(r.value, 1);
  assert.equal(p.parseSemgrep('{}').status, 'error');
});

test('G5 parseNpmAudit bloqueia high e critical', () => {
  const mk = (v, vulns = {}) => JSON.stringify({ metadata: { vulnerabilities: v }, vulnerabilities: vulns });
  assert.equal(p.parseNpmAudit(mk({ low: 2, moderate: 1, high: 0, critical: 0 })).status, 'pass');
  const r = p.parseNpmAudit(mk({ high: 1, critical: 1 }, { a: { severity: 'high' }, b: { severity: 'critical' }, c: { severity: 'low' } }));
  assert.equal(r.status, 'fail');
  assert.equal(r.value, 2);
  assert.deepEqual(r.errors, ['a high', 'b critical']);
  assert.equal(p.parseNpmAudit('{}').status, 'error');
});

test('G6 parseGitleaks', () => {
  assert.equal(p.parseGitleaks('[]').status, 'pass');
  const r = p.parseGitleaks(JSON.stringify([{ RuleID: 'aws-access-token', File: 'x.env' }]));
  assert.equal(r.status, 'fail');
  assert.deepEqual(r.errors, ['aws-access-token x.env']);
  assert.equal(p.parseGitleaks('').status, 'error');
});

test('G7 parseKubeconform, parseConftest e parseConftestVerify', () => {
  const ok = p.parseKubeconform(JSON.stringify({ resources: [], summary: { valid: 5, invalid: 0, errors: 0, skipped: 0 } }));
  assert.equal(ok.status, 'pass');
  assert.match(ok.display, /5 recurso/);
  const bad = p.parseKubeconform(JSON.stringify({
    resources: [{ filename: 'a.yaml', kind: 'Rollout', name: 'web', status: 'statusInvalid', msg: 'campo x' }],
    summary: { valid: 1, invalid: 1, errors: 0 },
  }));
  assert.equal(bad.status, 'fail');
  assert.deepEqual(bad.errors, ['Rollout web a.yaml: campo x']);
  assert.equal(p.parseKubeconform('x').status, 'error');

  assert.equal(p.parseConftest(JSON.stringify([{ filename: 'a', failures: [] }])).status, 'pass');
  const c = p.parseConftest(JSON.stringify([{ filename: 'a', failures: [{ msg: 'sem limits' }] }]));
  assert.equal(c.value, 1);
  assert.deepEqual(c.errors, ['a: sem limits']);
  assert.equal(p.parseConftest('').status, 'error');

  assert.equal(p.parseConftestVerify('13 tests, 13 passed, 0 warnings, 0 failures, 0 exceptions', 0).status, 'pass');
  const v = p.parseConftestVerify('FAIL - policy/x_test.rego - main - test_a\n2 tests, 1 passed, 0 warnings, 1 failure, 0 exceptions', 1);
  assert.equal(v.status, 'fail');
  assert.equal(v.errors.length, 1);
  assert.equal(p.parseConftestVerify('', 1).status, 'error');
});

test('G8 parseTrivy conta só CRITICAL/HIGH com correção', () => {
  const out = JSON.stringify({ Results: [{ Vulnerabilities: [
    { VulnerabilityID: 'CVE-1', PkgName: 'a', Severity: 'HIGH', FixedVersion: '1.2' },
    { VulnerabilityID: 'CVE-2', PkgName: 'b', Severity: 'CRITICAL', FixedVersion: '' },
    { VulnerabilityID: 'CVE-3', PkgName: 'c', Severity: 'MEDIUM', FixedVersion: '2' },
  ] }, {}] });
  const r = p.parseTrivy(out);
  assert.equal(r.status, 'fail');
  assert.equal(r.value, 1);
  assert.deepEqual(r.errors, ['CVE-1 a HIGH']);
  assert.equal(p.parseTrivy(JSON.stringify({ Results: null })).status, 'pass');
  assert.equal(p.parseTrivy('{}').status, 'error');
});

test('W1 parseSbom e W2 parseImageSize só avisam', () => {
  assert.equal(p.parseSbom(JSON.stringify({ packages: [{}, {}] })).value, 2);
  assert.equal(p.parseSbom('').status, 'warn');
  assert.equal(p.parseImageSize(String(100 * 1024 * 1024)).status, 'pass');
  const big = p.parseImageSize(String(200 * 1024 * 1024));
  assert.equal(big.status, 'warn');
  assert.equal(big.value, 200);
  assert.equal(p.parseImageSize('x').status, 'warn');
  // saída do docker history: uma camada por linha, somadas
  assert.equal(p.parseImageSize(`${100 * 1024 * 1024}\n${60 * 1024 * 1024}\n0\n`).value, 160);
  assert.equal(p.parseImageSize('').status, 'warn');
});
