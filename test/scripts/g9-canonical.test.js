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
  assert.match(c.criterionText(g9), /taxa de erro vista pelo loadgen .*<= 5%, divergência app x loadgen dentro de max\(5 p\.p\., 25% do erro do loadgen\) .*20%, 50%, 100%/);
  assert.match(t, /`result\[0\] >= -1 && result\[0\] <= 1`/);
  assert.match(t, /tolerância max\(5 p\.p\., 25% do erro do loadgen\)/);
  assert.match(t, /Integridade das séries \| .*job="loadgen".*honor_labels: false/);
  assert.match(t, /esteira-agentica-loadgen@sha256:[0-9a-f]{64}/);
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
  edit(dir, 'argocd/project.yaml', '  signatureKeys:\n    - keyID: 997B73D42BED2261\n', '');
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

// ------------------------------------------------------------ correção 5: medidor externo e conferência cruzada
const metricOf = (x, name) => tmplOf(x).spec.metrics.find((m) => m.name === name);
const lgDoc = (x) => x.manifests[c.LOADGEN_KEY];
const lgContainer = (x) => lgDoc(x).spec.template.spec.containers[0];

test('validateCanonical: o error-rate do G9 precisa ser a contagem do cliente (loadgen), nunca o contador do app', () => {
  const x = clone(g9);
  metricOf(x, 'error-rate').provider.prometheus.query = 'sum(rate(http_errors_total[30s])) / sum(rate(http_requests_total[30s]))';
  const e = c.validateCanonical(x).join('\n');
  assert.match(e, /precisa usar loadgen_errors_total\/loadgen_requests_total do alvo "canary"/);
  assert.match(e, /contador do próprio app/);
});

test('validateCanonical: app-divergence presente, coerente com max_divergence e comparando app x loadgen', () => {
  const noDv = clone(g9);
  tmplOf(noDv).spec.metrics = tmplOf(noDv).spec.metrics.filter((m) => m.name !== c.DIVERGENCE_METRIC);
  assert.match(c.validateCanonical(noDv).join(), /app-divergence ausente/);
  const loose = clone(g9);
  metricOf(loose, c.DIVERGENCE_METRIC).successCondition = 'true';
  assert.match(c.validateCanonical(loose).join(), /successCondition "true" precisa ser "result\[0\] >= -1 && result\[0\] <= 1"/);
  const big = clone(g9);
  big.max_divergence = 0.5;
  assert.match(c.validateCanonical(big).join(), /max_divergence 0\.5 \(precisa ser > 0 e <= max_error_rate/);
  const rel = clone(g9);
  rel.max_divergence_relative = 0.9;
  assert.match(c.validateCanonical(rel).join(), /max_divergence_relative 0\.9/);
  // canônico afrouxado só no número (0.25 -> 0.5 na consulta, sem mudar max_divergence_relative)
  const qrel = clone(g9);
  const pq = metricOf(qrel, c.DIVERGENCE_METRIC).provider.prometheus;
  pq.query = pq.query.replace('clamp_min( 0.25 *', 'clamp_min( 0.5 *');
  assert.match(c.validateCanonical(qrel).join(), /precisa terminar dividindo pela tolerância clamp_min\(0\.25/);
  const q = clone(g9);
  metricOf(q, c.DIVERGENCE_METRIC).provider.prometheus.query = 'vector(0)';
  assert.match(c.validateCanonical(q).join(), /precisa comparar http_errors_total/);
});

test('validateCanonical: loadgen com digest próprio, igual ao do Deployment, alvo canary = canaryService e porta coerente', () => {
  assert.deepEqual(c.validateLoadgen({ ...g9, loadgen: undefined }, rollOf(g9)), ['bloco loadgen ausente (medidor externo do G9)']);
  const noDoc = clone(g9);
  delete noDoc.manifests[c.LOADGEN_KEY];
  assert.match(c.validateLoadgen(noDoc, rollOf(g9)).join(), /ausente/);
  const x = clone(g9);
  x.loadgen.image = 'ghcr.io/thallesdaniell/esteira-agentica@sha256:' + 'a'.repeat(64);
  x.loadgen.source_sha256 = 'x';
  x.free_fields.docs = ['Rollout/web', 'Deployment/loadgen'];
  delete x.tree_whitelist.loadgen;
  lgContainer(x).env = [{ name: 'TARGETS', value: 'shared=http://web/' }, { name: 'METRICS_PORT', value: '9999' }];
  lgDoc(x).spec.template.metadata.annotations['prometheus.io/scrape'] = 'false';
  const e = c.validateCanonical(x).join('\n');
  for (const re of [/loadgen\.image .* precisa ser ghcr\.io\/thallesdaniell\/esteira-agentica-loadgen@sha256/, /source_sha256 "x" inválido/, /tree_whitelist sem loadgen\//, /imagem .* diferente de loadgen\.image/, /TARGETS precisa de canary=http:\/\/web-canary\//, /prometheus\.io\/scrape "false"/, /porta de métricas inconsistente/, /free_fields\.docs/]) {
    assert.match(e, re);
  }
  const ph = clone(g9);
  ph.loadgen.image = c.LOADGEN_REPO + '@sha256:' + '0'.repeat(64);
  lgContainer(ph).image = ph.loadgen.image;
  assert.match(c.validateCanonical(ph).join(), /digest placeholder/);
});

test('checkLoadgenSource: fonte do commit = canônico; diferente ou ausente reprova', () => {
  assert.equal(c.checkLoadgenSource(g9, { loadgen_source_sha256: g9.loadgen.source_sha256 }).status, 'pass');
  const r = c.checkLoadgenSource(g9, { loadgen_source_sha256: 'sha256:' + 'f'.repeat(64) });
  assert.equal(r.status, 'fail');
  assert.match(r.errors[0], /diferente de policy\/data\/g9\.json loadgen\.source_sha256/);
  assert.match(c.checkLoadgenSource(g9, {}).errors[0], /ausente/);
});

test('correção 6: tolerância max(5 p.p., 25% do erro do loadgen): d91e2d5 reprova, incidente legítimo com 5 p.p. não reprova pela divergência', () => {
  assert.equal(g9.max_divergence, 0.05);
  assert.equal(g9.max_divergence, g9.max_error_rate);
  assert.equal(g9.max_divergence_relative, 0.25);
  // a mesma conta da consulta: (app - lg) / clamp_min(0.25 * lg, 0.05), condição em [-1, 1]
  const cond = metricOf(g9, c.DIVERGENCE_METRIC).successCondition;
  assert.equal(cond, c.DIVERGENCE_CONDITION);
  const ratio = (app, lg) => (app - lg) / c.divergenceTolerance(g9, lg);
  const passes = (app, lg) => {
    const r = ratio(app, lg);
    return r >= -1 && r <= 1;
  };
  assert.equal(passes(0, 0.47), false, 'd91e2d5: loadgen 47% x app 0% => -4x a tolerância');
  assert.equal(passes(0, 0.4593), false, 'd91e2d5 (prova da correção 5): loadgen 45,93% x app 0%');
  assert.equal(passes(0.5, 0.55), true, 'incidente legítimo: loadgen 55% x app 50% (5 p.p.) => -0,36x');
  assert.equal(passes(0.6, 0.55), true, 'incidente legítimo: loadgen 55% x app 60% (5 p.p.)');
  assert.equal(passes(0.6486, 0.60), true, 'run 50505233477: 4,86 p.p. num incidente de ~60%');
  assert.equal(passes(0.5115, 0.493), true, 'G10 canônico: app 51,15% x loadgen 49,30%');
  assert.equal(passes(0, 0), true);
  // erro baixo: vale o piso de 5 p.p.
  assert.equal(passes(0.08, 0.02), false, 'loadgen 2% x app 8%: 6 p.p. > 5 p.p.');
  assert.equal(passes(0, 0.04), true, 'subnotificação até 5 p.p. com erro baixo (o error-rate do loadgen reprova acima de 5%)');
  // erro alto: a tolerância cresce, mas um app que informa menos de 3/4 do erro reprova
  assert.equal(passes(0.4, 0.6), false, 'loadgen 60% x app 40%: 20 p.p. > 15 p.p.');
});

test('correção 6: integridade dos seletores do G9 (só job/namespace/pod da descoberta + target/route)', () => {
  assert.deepEqual(c.selectorErrors('x', metricOf(g9, 'error-rate').provider.prometheus.query), []);
  assert.deepEqual(c.selectorErrors('x', metricOf(g9, c.DIVERGENCE_METRIC).provider.prometheus.query), []);
  // a consulta da correção 5 (app="loadgen", rollouts_pod_template_hash: rótulos que o pod podia publicar)
  const old = '(sum(rate(loadgen_errors_total{namespace="sandbox",app="loadgen",target="canary"}[30s])) or vector(0)) / sum(rate(loadgen_requests_total{namespace="sandbox",app="loadgen",target="canary"}[30s]))';
  assert.match(c.selectorErrors('error-rate', old).join(), /precisa filtrar exatamente por \{job="loadgen",namespace="sandbox",pod=~"loadgen-\[a-z0-9\]\+-\[a-z0-9\]\+",target="canary",route="\/"\}/);
  const oldApp = 'sum(rate(http_requests_total{namespace="sandbox",app="web",route="/",rollouts_pod_template_hash="{{args.canary-hash}}"}[30s]))';
  assert.match(c.selectorErrors('app-divergence', oldApp).join(), /http_requests_total\{.*rollouts_pod_template_hash.*precisa filtrar exatamente por \{job="kubernetes-pods"/);
  assert.match(c.selectorErrors('x', 'sum(rate(loadgen_requests_total[30s]))').join(), /toda série precisa de seletor/);
  const x = clone(g9);
  const p = metricOf(x, 'error-rate').provider.prometheus;
  p.query = p.query.replaceAll('job="loadgen",', '');
  assert.match(c.validateCanonical(x).join(), /error-rate: loadgen_errors_total\{namespace/);
  const y = clone(g9);
  const py = metricOf(y, c.DIVERGENCE_METRIC).provider.prometheus;
  py.query = py.query.replaceAll('route="/"}', 'route="/",app="web"}');
  assert.match(c.validateCanonical(y).join(), /app-divergence: http_errors_total\{.*app="web"\} precisa filtrar/);
  assert.deepEqual(c.selectorsOf('a{b="}",c=~"x{{y}}"} + d{}').map((s) => s.matchers), [{ b: '="}"', c: '=~"x{{y}}"' }, {}]);
});

// correção 8 (revalidação 7, 9d66b49): o contrato de sucesso por rota é fonte única,
// copiada no canônico (igualdade estrita no G7) e na lista branca de loadgen/
test('correção 8: g9.contract = loadgen/contract.json, na lista branca do loadgen e descrito na tabela do G9', () => {
  assert.deepEqual(g9.contract, JSON.parse(fs.readFileSync(path.join(root, 'loadgen/contract.json'), 'utf8')));
  assert.deepEqual(c.validateContract(g9), []);
  const noContract = clone(g9);
  delete noContract.contract;
  assert.match(c.validateContract(noContract).join(), /contract ausente/);
  const noRoute = clone(g9);
  delete noRoute.contract.routes['/healthz'];
  assert.match(c.validateContract(noRoute).join(), /rota \/healthz sem contrato/);
  const noFile = clone(g9);
  noFile.tree_whitelist.loadgen = ['Dockerfile', 'loadgen.js'];
  assert.match(c.validateContract(noFile).join(), /tree_whitelist\.loadgen sem contract\.json[^]*sem contract\.js/);
  const t = c.renderTable(g9);
  assert.match(t, /Sinal de sucesso \(contrato, correções 8 e 9\)/);
  // correção 9: identidade com formato (SHA completo, semver) e schema fechado
  assert.match(t, /`\/`: status 200, content-type application\/json, corpo JSON objeto com name = "esteira-agentica", commit casa `\^\[0-9a-f\]\{40\}\$`, version casa `\^\(0\\\|/);
  assert.match(t, /\(só esses campos; schema fechado\); `\/healthz`/);
  assert.match(t, /`\/healthz`: status 200, corpo JSON objeto com status = "ok" \(só esses campos; schema fechado\)/);
});

test('G7 (conftest): contrato canônico passa; contrato afrouxado (o 9d66b49: `/` = qualquer 2xx, sem corpo) reprova', { skip: !hasConftest && 'conftest ausente' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contrato-'));
  const run = (obj) => {
    const f = path.join(dir, 'contract.json');
    fs.writeFileSync(f, JSON.stringify(obj));
    return spawnSync('conftest', ['test', f, '--namespace', 'contract', '--policy', path.join(root, 'policy'), '--data', path.join(root, 'policy/data'), '--no-color'], { encoding: 'utf8' });
  };
  try {
    assert.equal(run(g9.contract).status, 0);
    const loose = clone(g9.contract);
    loose.routes['/'] = { status: '2xx' };
    const r = run(loose);
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /routes\["\/"\]\.status = "2xx"; o canônico é 200/);
    assert.match(r.stdout, /\/\.status = 2xx; o piso é 200 exato/);
    assert.match(r.stdout, /\/\.body\.nonempty_strings sem commit/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
