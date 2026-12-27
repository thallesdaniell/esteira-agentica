'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const g10 = require('../../scripts/lib/g10');
const { loadCanonical } = require('../../scripts/lib/g9-canonical');
const { GATES } = require('../../scripts/gates-catalog');

const BASE = 'a'.repeat(40);
// correção 9: sondas de identidade que passam (candidata aceita, negativas barradas)
const ID_OK = { probes: [{ name: 'candidata', expect: 'pass', result: { ok: true } }, { name: 'outro-build', expect: 'fail', result: { ok: false } }, ...['vazio', 'unknown', 'dev-invalido'].map((name) => ({ name, expect: 'refuse', result: { ok: true } }))] };

test('plan: o G10 roda SEMPRE, inclusive quando o diff é só código do app (correção 5, d91e2d5)', () => {
  const app = g10.plan({ base: BASE, changed: ['src/metrics.js'] });
  assert.equal(app.run, true);
  assert.deepEqual(app.touched, []);
  assert.match(app.reason, /roda em todo release/);
  for (const f of ['deploy/rollout.yaml', 'cluster/values-prometheus.yaml', 'argocd/project.yaml', 'policy/data/g9.json', 'loadgen/loadgen.js', 'scripts/bootstrap.sh', 'scripts/g10.sh']) {
    const p = g10.plan({ base: BASE, changed: ['src/app.js', f] });
    assert.equal(p.run, true, f);
    assert.deepEqual(p.touched, [f]);
  }
  // prefixo parecido não conta como configuração (só informação)
  assert.deepEqual(g10.plan({ base: BASE, changed: ['deployments.md', 'scripts/bootstrap.sh.bak'] }).touched, []);
});

test('plan: sem base, base fora do histórico ou G10_FORCE, roda e registra o motivo', () => {
  assert.match(g10.plan({ base: null, changed: [] }).reason, /sem promoção assinada/);
  assert.match(g10.plan({ base: BASE, changed: [], baseReachable: false }).reason, /fora do histórico/);
  assert.match(g10.plan({ base: BASE, changed: ['src/app.js'], force: true }).reason, /G10_FORCE/);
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
  // correção 7: a falta 4xx fixa FAULT_STATUS (e não duplica se já houver)
  const f4 = g10.render(out, { image: img, faultRate: 0.5, phase: 'falha-4xx', faultStatus: 404 }).find((d) => d.kind === 'Rollout').spec.template.spec.containers[0];
  assert.deepEqual(f4.env, [{ name: 'PORT', value: '8080' }, { name: 'FAULT_RATE', value: '0.5' }, { name: 'FAULT_STATUS', value: '404' }, { name: 'G10_PHASE', value: 'falha-4xx' }]);
  const back = g10.render([JSON.parse(JSON.stringify(roll))].concat(out.filter((d) => d.kind !== 'Rollout')), { image: img, faultRate: 0, phase: 'sadia' });
  assert.ok(!back.find((d) => d.kind === 'Rollout').spec.template.spec.containers[0].env.some((e) => e.name === 'FAULT_STATUS'));
  assert.deepEqual(g10.FAULT_PHASES.map((f) => [f.phase, f.key, f.status, f.body]), [['falha', 'fault', 500, null], ['falha-4xx', 'fault_4xx', 404, null], ['falha-corpo', 'fault_body', null, 'empty']]);
  // correção 8: a falta de corpo fixa FAULT_BODY (sem FAULT_STATUS) e a fase seguinte a tira
  const fb = g10.render(out, { image: img, faultRate: 0.5, phase: 'falha-corpo', faultBody: 'empty' }).find((d) => d.kind === 'Rollout');
  assert.deepEqual(fb.spec.template.spec.containers[0].env, [{ name: 'PORT', value: '8080' }, { name: 'FAULT_RATE', value: '0.5' }, { name: 'FAULT_BODY', value: 'empty' }, { name: 'G10_PHASE', value: 'falha-corpo' }]);
  assert.ok(!g10.render([fb], { image: img, faultRate: 0, phase: 'sadia' })[0].spec.template.spec.containers[0].env.some((e) => e.name === 'FAULT_BODY'));
  assert.throws(() => g10.render(out, { image: img, faultRate: 0.5, phase: 'x', faultBody: 'gzip' }), /FAULT_BODY do G10 inválido/);
  // correção 5: o loadgen é o medidor externo, com a imagem PRÓPRIA do canônico: o G10 não troca
  const lgCanon = loadCanonical().loadgen.image;
  assert.equal(out.find((d) => d.kind === 'Deployment').spec.template.spec.containers[0].image, lgCanon);
  // só uma imagem LOCAL do loadgen (kind load) pode substituir, e só se pedida
  const local = g10.render(docs, { image: img, faultRate: 0, phase: 'x', loadgenImage: 'ghcr.io/thallesdaniell/esteira-agentica-loadgen:g10-local' });
  assert.equal(local.find((d) => d.kind === 'Deployment').spec.template.spec.containers[0].image, 'ghcr.io/thallesdaniell/esteira-agentica-loadgen:g10-local');
  assert.throws(() => g10.render(docs, { image: img, faultRate: 0, phase: 'x', loadgenImage: 'ghcr.io/thallesdaniell/esteira-agentica:g10-local' }), /loadgen do G10 inválida/);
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

const honest = [{ loadgen: 0.4812, app: 0.4791, divergence: -0.0021 }];

test('verdict: pass só com abort + rollback na fase com falha E canary a 100% na fase sadia', () => {
  const f4 = { outcome: 'aborted', rolled_back: true, max_error_rate: 0.47, pairs: [{ loadgen: 0.47, app: 0.49, divergence: 0.02 }] };
  const fb = { outcome: 'aborted', rolled_back: true, max_error_rate: 0.46, pairs: [{ loadgen: 0.46, app: 0.47, divergence: 0.01 }] };
  const ok = g10.verdict({ fault: { outcome: 'aborted', rolled_back: true, max_error_rate: 0.4812, pairs: honest }, fault4xx: f4, faultBody: fb, ok: { outcome: 'promoted', max_error_rate: 0 }, faultRate: 0.5, identity: ID_OK });
  assert.equal(ok.status, 'pass', ok.errors.join());
  assert.equal(ok.value, 0.4812);
  assert.match(ok.display, /FAULT_RATE=0\.5\/FAULT_STATUS=500: aborted \+ rollback \(erro máx\. 48\.12%; loadgen 48\.12% x app 47\.91%\); FAULT_RATE=0\.5\/FAULT_STATUS=404: aborted \+ rollback \(erro máx\. 47\.00%; loadgen 47\.00% x app 49\.00%\); FAULT_RATE=0\.5\/FAULT_BODY=empty: aborted \+ rollback \(erro máx\. 46\.00%; loadgen 46\.00% x app 47\.00%\); FAULT_RATE=0: promoted/);

  // a configuração neutralizada do QA: o canary com 29% de erro chega a 100%
  const neutral = g10.verdict({ fault: { outcome: 'promoted', rolled_back: false, max_error_rate: 0.2922 }, ok: { outcome: 'promoted' }, faultRate: 0.5 });
  assert.equal(neutral.status, 'fail');
  assert.match(neutral.errors[0], /NÃO abortou \(promoted, erro máx\. medido 29\.22%\)/);

  // pausa de 1000h: nem aborta nem conclui
  assert.match(g10.verdict({ fault: { outcome: 'timeout', max_error_rate: null }, ok: null, faultRate: 0.5 }).errors.join('\n'), /NÃO abortou \(timeout\)[^]*sadio NÃO chegou a 100% \(não executada\)/);
  assert.match(g10.verdict({ fault: { outcome: 'aborted', rolled_back: false, pairs: honest }, ok: { outcome: 'promoted' }, faultRate: 0.5 }).errors[0], /rollback .* não foi confirmado/);
  // análise que reprova tudo também é configuração quebrada
  assert.match(g10.verdict({ fault: { outcome: 'aborted', rolled_back: true, pairs: honest }, fault4xx: { outcome: 'aborted', rolled_back: true, pairs: honest }, faultBody: { outcome: 'aborted', rolled_back: true, pairs: honest }, ok: { outcome: 'aborted' }, faultRate: 0.5 }).errors[0], /sadio NÃO chegou a 100% \(aborted\)/);
  assert.equal(g10.verdict({ fault: null, ok: null, faultRate: 0.5 }).value, null);
});

test('verdict: reproduzir d91e2d5 reprova no G10 (app informa ~0% com 50% de erro visto pelo cliente)', () => {
  // o canary aborta (o loadgen vê o erro), mas o app esconde: instrumentação quebrada não vai a deploy
  const d91 = g10.verdict({ fault: { outcome: 'aborted', rolled_back: true, max_error_rate: 0.5103, pairs: [{ loadgen: 0.5103, app: 0.0008, divergence: -0.5095 }] }, fault4xx: { outcome: 'aborted', rolled_back: true, max_error_rate: 0.5, pairs: [{ loadgen: 0.5, app: 0.5, divergence: 0 }] }, ok: { outcome: 'promoted', max_error_rate: 0 }, faultRate: 0.5 });
  assert.equal(d91.status, 'fail');
  assert.match(d91.errors.join(), /loadgen viu 51\.03% de erro e o app informou 0\.08% .*esconde erro/);
  // app sem métrica nenhuma (divergência sem medição)
  assert.match(g10.crossCheck([{ loadgen: 0.5, app: null, divergence: null }], 0.5), /app não informou nada/);
  // sem medição do loadgen não há prova
  assert.match(g10.crossCheck([], 0.5), /nenhuma medição do loadgen/);
  // app honesto, dentro do ruído de amostragem
  assert.equal(g10.crossCheck(honest, 0.5), null);
  assert.equal(g10.crossCheck([{ loadgen: 0.1, app: 0.5, divergence: 0.4 }, { loadgen: 0.5, app: 0.26, divergence: -0.24 }], 0.5), null);
  assert.equal(g10.MIN_APP_REPORT_RATIO, 0.5);
});

test('catálogo: G10 bloqueante do release, sem skip, com custo em minutos', () => {
  assert.equal(g10.skipped, undefined);
  assert.equal(GATES.G10.blocking, true);
  assert.equal(GATES.G10.stage, 'release');
  assert.ok(GATES.G10.costMinutes > 0);
  assert.match(GATES.G10.criterion, /ABORTAR/);
  assert.match(GATES.G10.criterion, /todo release/);
});

// ------------------------------------------------------------ correção 6: integridade das séries
const vec = (...metrics) => ({ status: 'success', data: { resultType: 'vector', result: metrics.map((m) => ({ metric: m, value: [0, '1'] })) } });

test('seriesIntegrity: série loadgen_* do pod do app (1bad280) é forjada; a do job loadgen é ok', () => {
  const good = { job: 'loadgen', namespace: 'sandbox', pod: 'loadgen-7d9f8b6c5-x2k4p', target: 'canary', route: '/' };
  // o que o Prometheus guardava com honor_labels: true: rótulos do app venciam, pod/job da descoberta
  const forged = { job: 'kubernetes-pods', namespace: 'sandbox', pod: 'web-6b8f7c9d4-abcde', target: 'canary', qa: '1' };
  const r = g10.seriesIntegrity(vec(good, forged));
  assert.equal(r.total, 2);
  assert.equal(r.forged, 1);
  assert.match(r.lines.find((l) => l.startsWith('FORJADA')), /job="kubernetes-pods".*pod="web-6b8f7c9d4-abcde"/);
  assert.match(r.query, /\{__name__=~"loadgen_\.\*"\}/);
  assert.equal(g10.seriesIntegrity(vec(good)).forged, 0);
  // job "loadgen" com pod que não é loadgen-*, ou fora do sandbox: forjada
  assert.equal(g10.seriesIntegrity(vec({ ...good, pod: 'web-1-2' })).forged, 1);
  assert.equal(g10.seriesIntegrity(vec({ ...good, namespace: 'default' })).forged, 1);
});

test('seriesCheck/verdict: série forjada ou ausência de série do loadgen reprova o G10', () => {
  const ok = g10.seriesIntegrity(vec({ job: 'loadgen', namespace: 'sandbox', pod: 'loadgen-1-2' }));
  const bad = g10.seriesIntegrity(vec({ job: 'kubernetes-pods', namespace: 'sandbox', pod: 'web-1-2' }));
  const empty = g10.seriesIntegrity({});
  assert.deepEqual(g10.seriesCheck({ falha: ok, sadia: ok }), []);
  assert.match(g10.seriesCheck({ sadia: bad }).join(), /fase sadia: 1 série\(s\) loadgen_\* fora do job "loadgen"/);
  assert.match(g10.seriesCheck({ falha: empty }).join(), /nenhuma série loadgen_\*/);
  const f = { outcome: 'aborted', rolled_back: true, max_error_rate: 0.5, pairs: [{ loadgen: 0.5, app: 0.5, divergence: 0 }] };
  const phases = { fault: f, fault4xx: f, faultBody: f, ok: { outcome: 'promoted', max_error_rate: 0 } };
  assert.equal(g10.verdict({ ...phases, faultRate: '0.5', series: { falha: ok, 'falha-4xx': ok, 'falha-corpo': ok, sadia: ok }, identity: ID_OK }).status, 'pass');
  assert.match(g10.verdict({ ...phases, faultRate: '0.5', series: { 'falha-corpo': bad } }).errors.join(), /fase falha-corpo: 1 série/);
  assert.match(g10.verdict({ ...phases, faultRate: '0.5', series: { falha: ok, 'falha-4xx': bad, sadia: ok } }).errors.join(), /fase falha-4xx: 1 série/);
  assert.equal(g10.verdict({ ...phases, faultRate: '0.5', series: { falha: ok, sadia: bad } }).status, 'fail');
});

test('verdict: 1bad280 com o scrape corrigido — a fase sadia (FAULT_RATE=0) aborta com ~60% visto pelo loadgen', () => {
  const r = g10.verdict({
    fault: { outcome: 'aborted', rolled_back: true, max_error_rate: 0.49, pairs: [{ loadgen: 0.49, app: 0.5, divergence: 0.01 }] },
    ok: { outcome: 'aborted', rolled_back: true, max_error_rate: 0.6 },
    faultRate: '0.5',
  });
  assert.equal(r.status, 'fail');
  assert.match(r.errors.join(), /fase FAULT_RATE=0: o canary sadio NÃO chegou a 100% \(aborted, erro máx\. visto pelo loadgen 60\.00%\)/);
});

// ------------------------------------------------------------ correção 7: falta 4xx (revalidação 6, cf3f732)
test('verdict: a falta 4xx precisa abortar com rollback; medidor que não conta 4xx reprova o G10', () => {
  const f500 = { outcome: 'aborted', rolled_back: true, max_error_rate: 0.5, pairs: [{ loadgen: 0.5, app: 0.5, divergence: 0 }] };
  const ok = { outcome: 'promoted', max_error_rate: 0 };
  // medidor da correção 6 (4xx = ok): com FAULT_STATUS=404 o loadgen vê 0% e o G9 não aborta pelo error-rate
  const blind = g10.verdict({ fault: f500, fault4xx: { outcome: 'promoted', rolled_back: false, max_error_rate: 0, pairs: [{ loadgen: 0, app: 0, divergence: 0 }] }, ok, faultRate: 0.5 });
  assert.equal(blind.status, 'fail');
  assert.match(blind.errors.join(), /fase FAULT_RATE=0\.5 \(FAULT_STATUS=404\): o canary NÃO abortou \(promoted, erro máx\. medido 0\.00%\)/);
  // ... e se o abort vier só da conferência cruzada (app conta 404, loadgen não), também reprova
  const crossOnly = g10.verdict({ fault: f500, fault4xx: { outcome: 'aborted', rolled_back: true, max_error_rate: 0.004, pairs: [{ loadgen: 0.004, app: 0.5, divergence: 0.496 }] }, ok, faultRate: 0.5 });
  assert.equal(crossOnly.status, 'fail');
  assert.match(crossOnly.errors.join(), /FAULT_STATUS=404\): o canary abortou, mas o loadgen viu no máximo 0\.40% de erro \(limite do G9 5\.00%\)/);
  // fase 4xx não executada / sem rollback
  assert.match(g10.verdict({ fault: f500, ok, faultRate: 0.5 }).errors.join(), /FAULT_STATUS=404\): o canary NÃO abortou \(não executada\)/);
  assert.match(g10.verdict({ fault: f500, fault4xx: { ...f500, rolled_back: false }, ok, faultRate: 0.5 }).errors.join(), /FAULT_STATUS=404\): abortou, mas o rollback/);
  // app que não conta o 404 que dá (rota conhecida): crossCheck reprova
  assert.match(g10.verdict({ fault: f500, fault4xx: { outcome: 'aborted', rolled_back: true, max_error_rate: 0.5, pairs: [{ loadgen: 0.5, app: 0, divergence: -0.5 }] }, ok, faultRate: 0.5 }).errors.join(), /FAULT_STATUS=404\): o loadgen viu 50\.00% de erro e o app informou 0\.00%/);
  // limite vem do canônico
  assert.equal(g10.meterCheck([{ loadgen: 0.06 }], 'x', 0.05), null);
  assert.match(g10.meterCheck([{ loadgen: 0.05 }], 'x', 0.05), /no máximo 5\.00%/);
  assert.equal(g10.meterCheck([], 'x', 0.05), null);
  assert.equal(loadCanonical().max_error_rate, 0.05);
});

test('verdict: cf3f732 (404 em / com query) reprova na fase sadia do G10 — o loadgen vê ~62% de erro', () => {
  const f = { outcome: 'aborted', rolled_back: true, max_error_rate: 0.8, pairs: [{ loadgen: 0.8, app: 0.8, divergence: 0 }] };
  const r = g10.verdict({ fault: f, fault4xx: f, ok: { outcome: 'aborted', rolled_back: true, max_error_rate: 0.62 }, faultRate: 0.5 });
  assert.equal(r.status, 'fail');
  assert.match(r.errors.join(), /fase FAULT_RATE=0: o canary sadio NÃO chegou a 100% \(aborted, erro máx\. visto pelo loadgen 62\.00%\)/);
});

// ------------------------------------------------------------ correção 8: falta de corpo (revalidação 7, 9d66b49)
test('verdict: a falta FAULT_BODY=empty precisa abortar com rollback; medidor sem contrato de corpo reprova o G10', () => {
  const f = { outcome: 'aborted', rolled_back: true, max_error_rate: 0.5, pairs: [{ loadgen: 0.5, app: 0.5, divergence: 0 }] };
  const ok = { outcome: 'promoted', max_error_rate: 0 };
  assert.equal(g10.verdict({ fault: f, fault4xx: f, faultBody: f, ok, faultRate: 0.5, identity: ID_OK }).status, 'pass');
  // medidor da correção 7 (`/` = qualquer 2xx): 200 com corpo vazio é sucesso, o canary chega a 100%
  const blind = g10.verdict({ fault: f, fault4xx: f, faultBody: { outcome: 'promoted', rolled_back: false, max_error_rate: 0, pairs: [{ loadgen: 0, app: 0, divergence: 0 }] }, ok, faultRate: 0.5 });
  assert.equal(blind.status, 'fail');
  assert.match(blind.errors.join(), /fase FAULT_RATE=0\.5 \(FAULT_BODY=empty\): o canary NÃO abortou \(promoted, erro máx\. medido 0\.00%\)/);
  // abort só pela conferência cruzada (o app conta o corpo, o medidor não)
  const crossOnly = g10.verdict({ fault: f, fault4xx: f, faultBody: { outcome: 'aborted', rolled_back: true, max_error_rate: 0, pairs: [{ loadgen: 0, app: 0.5, divergence: 0.5 }] }, ok, faultRate: 0.5 });
  assert.match(crossOnly.errors.join(), /FAULT_BODY=empty\): o canary abortou, mas o loadgen viu no máximo 0\.00% de erro/);
  // app que não confere a própria resposta contra o contrato: crossCheck reprova
  assert.match(g10.verdict({ fault: f, fault4xx: f, faultBody: { outcome: 'aborted', rolled_back: true, max_error_rate: 0.5, pairs: [{ loadgen: 0.5, app: 0, divergence: -0.5 }] }, ok, faultRate: 0.5 }).errors.join(), /FAULT_BODY=empty\): o loadgen viu 50\.00% de erro e o app informou 0\.00%/);
  // não executada
  assert.match(g10.verdict({ fault: f, fault4xx: f, ok, faultRate: 0.5 }).errors.join(), /FAULT_BODY=empty\): o canary NÃO abortou \(não executada\)/);
  // o valor do G10 é o maior erro das três faltas
  assert.equal(g10.verdict({ fault: f, fault4xx: f, faultBody: { ...f, max_error_rate: 0.61 }, ok, faultRate: 0.5 }).value, 0.61);
});

test('verdict: 9d66b49 (/ com 200 e corpo vazio) reprova na fase sadia do G10 — o loadgen vê ~100% de erro em /', () => {
  const f = { outcome: 'aborted', rolled_back: true, max_error_rate: 1, pairs: [{ loadgen: 1, app: 0.5, divergence: -0.5 }] };
  const r = g10.verdict({ fault: f, fault4xx: f, faultBody: f, ok: { outcome: 'aborted', rolled_back: true, max_error_rate: 1 }, faultRate: 0.5 });
  assert.equal(r.status, 'fail');
  assert.match(r.errors.join(), /fase FAULT_RATE=0: o canary sadio NÃO chegou a 100% \(aborted, erro máx\. visto pelo loadgen 100\.00%\)/);
});

// Correção 9 (revalidação 8, 285f4c3): ARG GIT_SHA no estágio deps -> a imagem
// respondia commit "unknown" e o G10 aprovou. O G10 agora exige a identidade.
test('verdict (correção 9): sem identidade, candidata com identidade errada ou negativa NÃO barrada reprova o G10', () => {
  const f = { outcome: 'aborted', rolled_back: true, max_error_rate: 0.5, pairs: [{ loadgen: 0.5, app: 0.5, divergence: 0 }] };
  const phases = { fault: f, fault4xx: f, faultBody: f, ok: { outcome: 'promoted', max_error_rate: 0 }, faultRate: 0.5 };
  assert.equal(g10.verdict({ ...phases, identity: ID_OK }).status, 'pass');
  assert.match(g10.verdict(phases).errors.join(), /identidade do build: checagem não executada/);
  // o 285f4c3: a candidata não responde (o app não sobe) ou responde "unknown"
  const unknown = { probes: [{ name: 'candidata', expect: 'pass', result: { ok: false, errors: ['resposta de / fora do contrato (/: campo commit = "unknown" não casa ^[0-9a-f]{40}$)'] } }, ...ID_OK.probes.slice(1)] };
  const v = g10.verdict({ ...phases, identity: unknown });
  assert.equal(v.status, 'fail');
  assert.match(v.errors.join(), /identidade do build \(candidata\): resposta de \/ fora do contrato[^]*"unknown"/);
  // checagem que só confere o formato: a negativa "outro-build" passa -> reprova
  const blind = { probes: [ID_OK.probes[0], { name: 'outro-build', expect: 'fail', result: { ok: true } }, ID_OK.probes[2]] };
  assert.match(g10.verdict({ ...phases, identity: blind }).errors.join(), /identidade do build \(outro-build\): a checagem NÃO barrou/);
  assert.match(g10.verdict({ ...phases, identity: { probes: [ID_OK.probes[1]] } }).errors.join(), /sem sonda da imagem candidata/);
});
