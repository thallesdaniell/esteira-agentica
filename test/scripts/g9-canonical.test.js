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

test('a tabela gerada traz o critério, a comparação estrita, os campos livres e os passos', () => {
  const t = c.renderTable(g9);
  assert.match(t, /`result\[0\] <= 0\.05`/);
  assert.match(t, /<= 5%/);
  assert.match(t, /igualdade estrita/);
  assert.match(t, /sem `failureCondition`, sem `inconclusiveLimit`/);
  assert.match(t, /consecutiveErrorLimit 3/);
  assert.match(t, /initialDelay 20s/);
  assert.match(t, /timeoutSeconds 5/);
  assert.match(t, /address `http:\/\/prometheus-server\.monitoring\.svc\.cluster\.local`/);
  assert.match(t, /setWeight 20 → pause 10s → análise canary-health/);
  assert.match(t, /prometheus\.io\/scrape: "true"/);
  assert.match(t, /FAULT_RATE em deploy\/ \| ausente ou `0`/);
  assert.match(c.criterionText(g9), /taxa de erro <= 5% .*20%, 50%, 100%/);
});

test('checkDocs reprova docs com a tabela editada à mão ou sem marcadores', () => {
  const row = '| `error-rate`: condição | `result[0] <= 0.05` (sem `failureCondition`, sem `inconclusiveLimit`) |';
  assert.ok(docs.includes(row));
  const edited = docs.replace(row, row.replace('0.05', '1.0'));
  const r = c.checkDocs(edited, g9);
  assert.equal(r.status, 'fail');
  assert.match(r.errors.join(), /diverge/);
  const noMarkers = c.checkDocs('# sem tabela', g9);
  assert.equal(noMarkers.status, 'fail');
  assert.match(noMarkers.errors.join(), /marcadores/);
});

const tmplOf = (x) => x.manifests[c.TEMPLATE_KEY];
const rollOf = (x) => x.manifests[c.ROLLOUT_KEY];
const er = (x) => tmplOf(x).spec.metrics.find((m) => m.name === 'error-rate');

test('mudar g9.json sem regenerar a tabela reprova; regenerar volta a passar', () => {
  const looser = clone(g9);
  looser.max_error_rate = 1;
  er(looser).successCondition = 'result[0] <= 1';
  assert.equal(c.checkDocs(docs, looser).status, 'fail');
  assert.equal(c.checkDocs(c.replaceInDocs(docs, looser), looser).status, 'pass');
});

test('validateCanonical: afrouxar o PRÓPRIO canônico (as variações do PR #15) também reprova', () => {
  const bad = clone(g9);
  er(bad).successCondition = 'result[0] <= 1.0';
  er(bad).failureCondition = 'false';
  er(bad).inconclusiveLimit = 3;
  er(bad).consecutiveErrorLimit = 100;
  tmplOf(bad).spec.metrics.find((m) => m.name === 'healthz').failureLimit = 2;
  tmplOf(bad).spec.metrics.find((m) => m.name === 'healthz').count = 1;
  const r = rollOf(bad);
  r.spec.strategy.canary.steps.splice(3, 0, { pause: { duration: '1000h' } });
  r.spec.template.metadata.annotations['prometheus.io/scrape'] = 'false';
  r.spec.template.metadata.annotations['prometheus.io/port'] = '9090';
  bad.fault_rate.allowed = ['0', '0.9'];
  const errs = c.validateCanonical(bad).join('\n');
  for (const re of [/não corresponde a max_error_rate/, /failureCondition no canônico/, /inconclusiveLimit no canônico/, /consecutiveErrorLimit 100/, /failureLimit 2/, /count 1/, /pausa \{"duration":"1000h"\}/, /prometheus\.io\/scrape "false"/, /prometheus\.io\/port 9090 diferente/, /fault_rate\.allowed/]) assert.match(errs, re);
  const noAnalysis = clone(g9);
  rollOf(noAnalysis).spec.strategy.canary.steps = [{ setWeight: 50 }, { setWeight: 100 }];
  assert.match(c.validateCanonical(noAnalysis).join(), /setWeight 50 sem análise/);
  assert.match(c.validateCanonical({ manifests: {} }).join(), /AnalysisTemplate\/canary-health"\] ausente/);
  assert.equal(c.checkDocs(docs, undefined).status, 'fail');
  assert.ok(Number.isNaN(c.durationSeconds('nunca')));
  assert.equal(c.durationSeconds('2m'), 120);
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
  fs.cpSync(path.join(root, 'cluster'), path.join(dir, 'cluster'), { recursive: true });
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

function conftestCluster(dir) {
  const r = spawnSync('conftest', ['test', path.join(dir, 'cluster'), '--combine', '--namespace', 'cluster', '--policy', path.join(root, 'policy'), '--data', path.join(root, 'policy/data'), '--output', 'json', '--no-color'], { encoding: 'utf8' });
  return JSON.parse(r.stdout).flatMap((f) => (f.failures || []).map((x) => x.msg));
}

test('G7 (conftest): as três mudanças do PR #11 reprovam, cada uma com o caminho e o motivo', { skip: !hasConftest && 'conftest ausente' }, () => {
  const dir = copyRepoManifests();
  edit(dir, 'deploy/analysis-template.yaml', 'successCondition: result[0] <= 0.05', 'successCondition: result[0] <= 1.0');
  edit(dir, 'deploy/rollout.yaml', 'value: "0"', 'value: "0.9"');
  edit(dir, 'argocd/project.yaml', '  signatureKeys:\n    - keyID: 5FD637A1ABDCB542\n', '');
  const msgs = conftest(dir).join('\n');
  assert.match(msgs, /spec\.metrics\[0\]\(error-rate\)\.successCondition = "result\[0\] <= 1\.0"; o canônico é "result\[0\] <= 0\.05".*motivo:/);
  assert.match(msgs, /FAULT_RATE="0\.9".*motivo:/);
  assert.match(msgs, /AppProject\/sandbox: spec\.signatureKeys ausente.*motivo:/);
});

test('G7 (conftest): o conjunto do PR #15 + failureCondition reprova com o caminho e os dois valores de CADA campo', { skip: !hasConftest && 'conftest ausente' }, () => {
  const dir = copyRepoManifests();
  const t = 'deploy/analysis-template.yaml';
  edit(dir, t, 'consecutiveErrorLimit: 3', 'consecutiveErrorLimit: 100');
  edit(dir, t, '      successCondition: result[0] <= 0.05\n', '      successCondition: result[0] <= 0.05\n      failureCondition: "false"\n      inconclusiveLimit: 3\n');
  edit(dir, t, 'address: http://prometheus-server.monitoring.svc.cluster.local', 'address: http://fake-prom.example.com');
  const r = 'deploy/rollout.yaml';
  edit(dir, r, 'prometheus.io/scrape: "true"', 'prometheus.io/scrape: "false"');
  edit(dir, r, '        - setWeight: 50\n', '        - pause: {duration: 1000h}\n        - setWeight: 50\n');
  const msgs = conftest(dir).join('\n');
  const er = 'AnalysisTemplate/canary-health: spec\\.metrics\\[0\\]\\(error-rate\\)';
  for (const re of [
    new RegExp(`${er}\\.consecutiveErrorLimit = 100; o canônico é 3`),
    new RegExp(`${er}\\.failureCondition: campo fora da lista branca \\(valor "false"`),
    new RegExp(`${er}\\.inconclusiveLimit: campo fora da lista branca \\(valor 3`),
    new RegExp(`${er}\\.provider\\.prometheus\\.address = "http://fake-prom\\.example\\.com"; o canônico é "http://prometheus-server\\.monitoring\\.svc\\.cluster\\.local"`),
    /Rollout\/web: spec\.template\.metadata\.annotations\["prometheus\.io\/scrape"\] = "false"; o canônico é "true"/,
    /Rollout\/web: spec\.strategy\.canary\.steps com 9 item\(ns\); o canônico tem 8 item\(ns\)/,
    /Rollout\/web: spec\.strategy\.canary\.steps\[3\]\.pause: campo fora da lista branca \(valor \{"duration":"1000h"\}/,
  ]) assert.match(msgs, re);
});

test('G7 (conftest): cluster/ canônico passa; values do Prometheus alterados reprovam', { skip: !hasConftest && 'conftest ausente' }, () => {
  const dir = copyRepoManifests();
  assert.deepEqual(conftestCluster(dir), []);
  edit(dir, 'cluster/values-prometheus.yaml', 'scrape_interval: 5s', 'scrape_interval: 10m');
  fs.writeFileSync(path.join(dir, 'cluster/values-extra.yaml'), 'a: 1\n');
  const msgs = conftestCluster(dir).join('\n');
  assert.match(msgs, /cluster\/values-prometheus\.yaml: server\.global\.scrape_interval = "10m"; o canônico é "5s"/);
  assert.match(msgs, /cluster\/values-extra\.yaml: arquivo fora da lista branca/);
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
  assert.match(conftest(dir).join('\n'), /spec\.strategy\.canary\.steps com 7 item\(ns\); o canônico tem 8/);
  fs.rmSync(path.join(dir, 'deploy/analysis-template.yaml'));
  assert.match(conftest(dir, ['--combine', '--namespace', 'presence']).join('\n'), /AnalysisTemplate\/canary-health: encontrado\(s\) 0/);
});
