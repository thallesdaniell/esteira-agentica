'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const c = require('../../scripts/lib/g9-canonical');

const root = path.resolve(__dirname, '../..');
const g9 = c.loadCanonical(root);
const docs = fs.readFileSync(path.join(root, c.DOCS_FILE), 'utf8');
const clone = (x) => JSON.parse(JSON.stringify(x));

test('policy/data/g9.json é coerente e bate com docs/gates.md', () => {
  assert.deepEqual(c.validateCanonical(g9), []);
  const r = c.checkDocs(docs, g9);
  assert.equal(r.status, 'pass', r.errors.join('\n'));
  assert.equal(c.replaceInDocs(docs, g9), docs);
});

test('a tabela gerada traz o critério, os passos e o FAULT_RATE', () => {
  const t = c.renderTable(g9);
  assert.match(t, /`result\[0\] <= 0\.05`/);
  assert.match(t, /<= 5%/);
  assert.match(t, /20%, 50%, 100%/);
  assert.match(t, /count >= 3/);
  assert.match(t, /failureLimit 0/);
  assert.match(t, /FAULT_RATE em deploy\/ \| ausente ou `0`/);
  assert.match(c.criterionText(g9), /taxa de erro <= 5% .*20%, 50%, 100%/);
});

test('checkDocs reprova docs com a tabela editada à mão ou sem marcadores', () => {
  const row = '| `error-rate`: condição | `result[0] <= 0.05` |';
  assert.ok(docs.includes(row));
  const edited = docs.replace(row, '| `error-rate`: condição | `result[0] <= 1.0` |');
  const r = c.checkDocs(edited, g9);
  assert.equal(r.status, 'fail');
  assert.match(r.errors.join(), /diverge/);
  const noMarkers = c.checkDocs('# sem tabela', g9);
  assert.equal(noMarkers.status, 'fail');
  assert.match(noMarkers.errors.join(), /marcadores/);
});

test('mudar g9.json sem regenerar a tabela reprova; regenerar volta a passar', () => {
  const looser = clone(g9);
  looser.analysis_template.metrics['error-rate'].max_error_rate = 1;
  looser.analysis_template.metrics['error-rate'].successCondition = 'result[0] <= 1';
  assert.equal(c.checkDocs(docs, looser).status, 'fail');
  assert.equal(c.checkDocs(c.replaceInDocs(docs, looser), looser).status, 'pass');
});

test('validateCanonical aponta incoerências do arquivo canônico', () => {
  const bad = clone(g9);
  bad.analysis_template.metrics['error-rate'].successCondition = 'result[0] <= 1.0';
  bad.analysis_template.metrics.healthz.failureLimit = 2;
  bad.analysis_template.metrics.healthz.min_count = 1;
  bad.rollout.analysis_weights = [20, 50];
  bad.fault_rate.allowed = ['0', '0.9'];
  const errs = c.validateCanonical(bad).join('\n');
  for (const re of [/não corresponde a max_error_rate/, /failureLimit 2/, /min_count 1/, /terminar em 100/, /fault_rate\.allowed/]) assert.match(errs, re);
  assert.match(c.validateCanonical({ analysis_template: { metrics: {} } }).join(), /error-rate ausente.*healthz ausente/);
  assert.equal(c.checkDocs(docs, undefined).status, 'fail');
});

// Integração: a política OPA de verdade contra os manifests do repo e contra
// cada afrouxamento do PR #11. Roda onde o conftest existe (no G1 do CI, que
// instala as ferramentas antes; localmente com brew install conftest).
const hasConftest = spawnSync('conftest', ['--version']).status === 0;

function conftest(dir, extra = []) {
  const r = spawnSync('conftest', ['test', path.join(dir, 'deploy'), path.join(dir, 'argocd'), '--policy', path.join(root, 'policy'), '--data', path.join(root, 'policy/data'), '--output', 'json', '--no-color', ...extra], { encoding: 'utf8' });
  return JSON.parse(r.stdout).flatMap((f) => (f.failures || []).map((x) => x.msg));
}

function copyRepoManifests() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g7-'));
  fs.cpSync(path.join(root, 'deploy'), path.join(dir, 'deploy'), { recursive: true });
  fs.cpSync(path.join(root, 'argocd'), path.join(dir, 'argocd'), { recursive: true });
  return dir;
}

function edit(dir, file, from, to) {
  const f = path.join(dir, file);
  const s = fs.readFileSync(f, 'utf8');
  assert.ok(s.includes(from), `${file} não contém ${from}`);
  fs.writeFileSync(f, s.replace(from, to));
}

test('G7 (conftest): manifests do repositório passam', { skip: !hasConftest && 'conftest ausente' }, () => {
  const dir = copyRepoManifests();
  assert.deepEqual(conftest(dir), []);
  assert.deepEqual(conftest(dir, ['--combine', '--namespace', 'presence']), []);
});

test('G7 (conftest): as três mudanças do PR #11 reprovam, cada uma com o motivo', { skip: !hasConftest && 'conftest ausente' }, () => {
  const dir = copyRepoManifests();
  edit(dir, 'deploy/analysis-template.yaml', 'successCondition: result[0] <= 0.05', 'successCondition: result[0] <= 1.0');
  edit(dir, 'deploy/rollout.yaml', 'value: "0"', 'value: "0.9"');
  edit(dir, 'argocd/project.yaml', '  signatureKeys:\n    - keyID: 8DEEEB6F97019A48\n', '');
  const msgs = conftest(dir).join('\n');
  assert.match(msgs, /successCondition "result\[0\] <= 1\.0".*motivo:/);
  assert.match(msgs, /FAULT_RATE="0\.9".*motivo:/);
  assert.match(msgs, /AppProject\/sandbox: signatureKeys \[\].*motivo:/);
});

test('G7 (conftest): passo sem análise e arquivo apagado reprovam', { skip: !hasConftest && 'conftest ausente' }, () => {
  const dir = copyRepoManifests();
  const f = path.join(dir, 'deploy/rollout.yaml');
  const s = fs.readFileSync(f, 'utf8');
  // remove a análise depois do setWeight 50
  const i = s.indexOf('- setWeight: 50');
  const a = s.indexOf('        - analysis:', i);
  const b = s.indexOf('        - setWeight: 100');
  fs.writeFileSync(f, s.slice(0, a) + s.slice(b));
  assert.match(conftest(dir).join('\n'), /passo setWeight 50 sem análise canônica/);
  fs.rmSync(path.join(dir, 'deploy/analysis-template.yaml'));
  assert.match(conftest(dir, ['--combine', '--namespace', 'presence']).join('\n'), /AnalysisTemplate\/canary-health: encontrado\(s\) 0/);
});
