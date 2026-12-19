'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const g10 = require('../../scripts/lib/g10');
const { loadCanonical } = require('../../scripts/lib/g9-canonical');
const { GATES } = require('../../scripts/gates-catalog');

const BASE = 'a'.repeat(40);

test('plan: só roda quando o diff desde a última promoção toca configuração', () => {
  assert.equal(g10.plan({ base: BASE, changed: ['src/app.js', 'test/app.test.js', 'README.md'] }).run, false);
  assert.match(g10.plan({ base: BASE, changed: ['src/app.js'] }).reason, /só código do app/);
  for (const f of ['deploy/rollout.yaml', 'cluster/values-prometheus.yaml', 'argocd/project.yaml', 'policy/data/g9.json', 'scripts/bootstrap.sh', 'scripts/g10.sh']) {
    const p = g10.plan({ base: BASE, changed: ['src/app.js', f] });
    assert.equal(p.run, true, f);
    assert.deepEqual(p.touched, [f]);
  }
  // prefixo parecido não conta
  assert.equal(g10.plan({ base: BASE, changed: ['deployments.md', 'scripts/bootstrap.sh.bak'] }).run, false);
});

test('plan: sem base, base fora do histórico ou G10_FORCE, roda (na dúvida, prova)', () => {
  assert.match(g10.plan({ base: null, changed: [] }).reason, /nenhuma promoção assinada/);
  assert.equal(g10.plan({ base: BASE, changed: [], baseReachable: false }).run, true);
  assert.equal(g10.plan({ base: BASE, changed: ['src/app.js'], force: true }).run, true);
});

const deployDocs = () => {
  const m = loadCanonical().manifests;
  return Object.values(JSON.parse(JSON.stringify(m)));
};

test('render: troca a imagem do app, fixa FAULT_RATE e G10_PHASE só no Rollout e mantém o resto', () => {
  const img = 'ghcr.io/thallesdaniell/esteira-agentica@sha256:' + 'b'.repeat(64);
  const docs = deployDocs();
  const out = g10.render(docs, { image: img, faultRate: 0.5, phase: 'falha' });
  const roll = out.find((d) => d.kind === 'Rollout');
  const web = roll.spec.template.spec.containers[0];
  assert.equal(web.image, img);
  assert.deepEqual(web.env, [{ name: 'PORT', value: '8080' }, { name: 'FAULT_RATE', value: '0.5' }, { name: 'G10_PHASE', value: 'falha' }]);
  assert.equal(out.find((d) => d.kind === 'Deployment').spec.template.spec.containers[0].image, img);
  assert.deepEqual(out.find((d) => d.kind === 'AnalysisTemplate'), docs.find((d) => d.kind === 'AnalysisTemplate'));
  assert.deepEqual(roll.spec.strategy, docs.find((d) => d.kind === 'Rollout').spec.strategy);
  // não muda a entrada
  assert.notEqual(docs.find((d) => d.kind === 'Rollout').spec.template.spec.containers[0].image, img);
  // imagem local (tag) vale para rodar fora do Actions
  assert.equal(g10.render(docs, { image: 'ghcr.io/thallesdaniell/esteira-agentica:g10-local', faultRate: 0, phase: 'ok' }).length, docs.length);
});

test('render: recusa imagem de outro repositório e configuração sem exatamente um Rollout', () => {
  assert.throws(() => g10.render(deployDocs(), { image: 'nginx:1.27', faultRate: 0, phase: 'x' }), /imagem do G10 inválida/);
  const img = 'ghcr.io/thallesdaniell/esteira-agentica:g10-local';
  assert.throws(() => g10.render(deployDocs().filter((d) => d.kind !== 'Rollout'), { image: img, faultRate: 0, phase: 'x' }), /encontrado 0/);
  const noContainer = deployDocs().map((d) => (d.kind === 'Rollout' ? { ...d, spec: { ...d.spec, template: { spec: { containers: [] } } } } : d));
  assert.throws(() => g10.render(noContainer, { image: img, faultRate: 0, phase: 'x' }), /sem container/);
  assert.deepEqual(g10.docsOf({ kind: 'A' }), [{ kind: 'A' }]);
  assert.deepEqual(g10.docsOf([{ kind: 'A' }, null]), [{ kind: 'A' }]);
});

test('verdict: pass só com abort + rollback na fase com falha E canary a 100% na fase sadia', () => {
  const ok = g10.verdict({ fault: { outcome: 'aborted', rolled_back: true, max_error_rate: 0.4812 }, ok: { outcome: 'promoted', max_error_rate: 0 }, faultRate: 0.5 });
  assert.equal(ok.status, 'pass');
  assert.equal(ok.value, 0.4812);
  assert.match(ok.display, /FAULT_RATE=0\.5: aborted \+ rollback \(erro máx\. 48\.12%\); FAULT_RATE=0: promoted/);

  // a configuração neutralizada do QA: o canary com 29% de erro chega a 100%
  const neutral = g10.verdict({ fault: { outcome: 'promoted', rolled_back: false, max_error_rate: 0.2922 }, ok: { outcome: 'promoted' }, faultRate: 0.5 });
  assert.equal(neutral.status, 'fail');
  assert.match(neutral.errors[0], /NÃO abortou \(promoted, erro máx\. medido 29\.22%\)/);

  // pausa de 1000h: nem aborta nem conclui
  assert.match(g10.verdict({ fault: { outcome: 'timeout', max_error_rate: null }, ok: null, faultRate: 0.5 }).errors.join('\n'), /NÃO abortou \(timeout\)[^]*sadio NÃO chegou a 100% \(não executada\)/);
  assert.match(g10.verdict({ fault: { outcome: 'aborted', rolled_back: false }, ok: { outcome: 'promoted' }, faultRate: 0.5 }).errors[0], /rollback .* não foi confirmado/);
  // análise que reprova tudo também é configuração quebrada
  assert.match(g10.verdict({ fault: { outcome: 'aborted', rolled_back: true }, ok: { outcome: 'aborted' }, faultRate: 0.5 }).errors[0], /sadio NÃO chegou a 100% \(aborted\)/);
  assert.equal(g10.verdict({ fault: null, ok: null, faultRate: 0.5 }).value, null);
});

test('skipped e catálogo: G10 bloqueante do release, com custo em minutos', () => {
  assert.deepEqual(g10.skipped({ reason: 'só código' }), { status: 'skip', value: null, display: 'só código', errors: [] });
  assert.equal(GATES.G10.blocking, true);
  assert.equal(GATES.G10.stage, 'release');
  assert.ok(GATES.G10.costMinutes > 0);
  assert.match(GATES.G10.criterion, /ABORTAR/);
});
