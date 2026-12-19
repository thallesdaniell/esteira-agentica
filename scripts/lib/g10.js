'use strict';

/**
 * G10: prova de COMPORTAMENTO do G9, no release, antes do promote.
 *
 * O G7 compara a configuração com o canônico (forma). O G10 prova que ela
 * FUNCIONA: num kind com a configuração candidata (cluster/ + deploy/), um canary
 * com FAULT_RATE alto precisa abortar e voltar à versão estável, e um canary
 * sadio precisa chegar a 100%. Se o G7 for contornado (política e canônico
 * alterados no mesmo commit, ou um campo que a lista branca ainda não cobre), o
 * G10 ainda reprova a configuração neutralizada (defesa em profundidade).
 *
 * Correção 5: roda em TODO release (antes pulava quando o diff era só código do
 * app; d91e2d5 mostrou que código do app muda o que o G9 mede), com a imagem
 * candidata, e na fase com falha confere que o app informa o erro que o loadgen
 * (medidor externo) vê.
 *
 * Lógica pura (testada em test/scripts/g10.test.js); scripts/g10.sh faz kind,
 * helm, kubectl e git, e scripts/g10.js é a CLI.
 */

/**
 * Caminhos que mudam o que o G9 mede ou o que é instalado no cluster. Desde a
 * correção 5 servem só de INFORMAÇÃO no G10.json (o G10 roda em todo release):
 * o commit d91e2d5 mudou só src/metrics.js, o G10 foi pulado e um canary com 60%
 * de 500 foi promovido. Código do app também muda o que o G9 mede.
 */
const INFRA_PATHS = ['deploy/', 'cluster/', 'argocd/', 'policy/', 'loadgen/', 'scripts/bootstrap.sh', 'scripts/g10.sh', 'scripts/check-argocd.sh', 'scripts/render.js', 'scripts/lib/render.js'];

const APP_REF_RE = /^ghcr\.io\/thallesdaniell\/esteira-agentica(?:@sha256:[0-9a-f]{64}|:[\w.-]+)$/;
const LOADGEN_REF_RE = /^ghcr\.io\/thallesdaniell\/esteira-agentica-loadgen(?:@sha256:[0-9a-f]{64}|:[\w.-]+)$/;
// imagem do APP num container (o loadgen, esteira-agentica-loadgen, NÃO casa)
const IS_APP_IMAGE = /^ghcr\.io\/thallesdaniell\/esteira-agentica(?:@|:)/;

/**
 * Na fase com falha o app precisa informar pelo menos esta fração do erro que o
 * loadgen viu (medição com o maior erro do loadgen). Com FAULT_RATE 0.5 um app
 * honesto informa ~50% (diferença só de amostragem, ~1-2 p.p.); o d91e2d5
 * informava ~0%. Detecta instrumentação quebrada no RELEASE, antes do deploy.
 */
const MIN_APP_REPORT_RATIO = 0.5;

/**
 * O G10 roda SEMPRE (correção 5). `plan` só registra no G10.json a base (última
 * promoção assinada) e quais arquivos de configuração o diff tocou.
 */
function plan({ base, changed, force = false, baseReachable = true }) {
  const files = (changed || []).map((f) => f.trim()).filter(Boolean);
  const touched = files.filter((f) => INFRA_PATHS.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p)));
  const why = force
    ? 'G10_FORCE=1 (execução manual)'
    : !base
      ? 'sem promoção assinada pela chave atual em env/sandbox (sem base para o diff)'
      : !baseReachable
        ? `commit da última promoção (${base}) fora do histórico local`
        : `diff desde a última promoção (${base.slice(0, 12)}): ${files.length} arquivo(s), ${touched.length} de configuração`;
  return { run: true, reason: `G10 roda em todo release (correção 5: código do app também muda o que o G9 mede); ${why}`, touched, base: base || null };
}

/** Os documentos de um `conftest parse` (um objeto ou uma lista). */
const docsOf = (parsed) => (Array.isArray(parsed) ? parsed : [parsed]).filter((d) => d && typeof d === 'object');

function containersOf(doc) {
  const spec = doc && doc.spec && doc.spec.template && doc.spec.template.spec;
  if (!spec) return [];
  return [...(spec.containers || []), ...(spec.initContainers || [])];
}

/**
 * Prepara os documentos candidatos de deploy/ para o kind do G10: troca a imagem
 * do APP pela imagem do teste e, no Rollout, fixa FAULT_RATE e G10_PHASE (a fase
 * muda o pod template; sem isso, voltar para FAULT_RATE 0 seria um rollback
 * instantâneo para a versão estável, sem canary). A imagem do loadgen (medidor
 * externo) fica a do canônico; `loadgenImage` só troca por uma imagem LOCAL do
 * loadgen (kind load, execução fora do Actions; g10.sh recusa no release).
 * Todo o resto fica como está no commit candidato: é ele que está sendo provado.
 */
function render(docs, { image, faultRate, phase, loadgenImage = null }) {
  if (!APP_REF_RE.test(image || '')) throw new Error(`imagem do G10 inválida: ${image}`);
  if (loadgenImage !== null && !LOADGEN_REF_RE.test(loadgenImage)) throw new Error(`imagem do loadgen do G10 inválida: ${loadgenImage}`);
  const out = JSON.parse(JSON.stringify(docs));
  let rollouts = 0;
  for (const doc of out) {
    for (const c of containersOf(doc)) {
      if (typeof c.image !== 'string') continue;
      if (IS_APP_IMAGE.test(c.image)) c.image = image;
      else if (loadgenImage && LOADGEN_REF_RE.test(c.image)) c.image = loadgenImage;
    }
    if (doc.kind === 'Rollout') {
      rollouts++;
      const web = containersOf(doc)[0];
      if (!web) throw new Error(`Rollout/${doc.metadata && doc.metadata.name} sem container`);
      const env = (web.env || []).filter((e) => e.name !== 'FAULT_RATE' && e.name !== 'G10_PHASE');
      web.env = [...env, { name: 'FAULT_RATE', value: String(faultRate) }, { name: 'G10_PHASE', value: String(phase) }];
    }
  }
  if (rollouts !== 1) throw new Error(`esperado 1 Rollout em deploy/, encontrado ${rollouts}`);
  return out;
}

/**
 * Conferência cruzada na fase com falha: na medição em que o loadgen viu mais
 * erro, o app precisa ter informado pelo menos MIN_APP_REPORT_RATIO dele.
 * pairs: [{ loadgen, app, divergence }] (scripts/lib/analysis.js).
 */
function crossCheck(pairs, faultRate) {
  const measured = (pairs || []).filter((p) => typeof p.loadgen === 'number');
  if (measured.length === 0) return `fase FAULT_RATE=${faultRate}: nenhuma medição do loadgen (o erro do G9 é medido de fora; sem medição não há prova)`;
  const worst = measured.reduce((a, b) => (b.loadgen > a.loadgen ? b : a));
  if (typeof worst.app !== 'number') {
    return `fase FAULT_RATE=${faultRate}: o loadgen viu ${pct(worst.loadgen)} de erro e o app não informou nada (app-divergence sem medição): instrumentação do app ausente ou quebrada`;
  }
  if (worst.app < MIN_APP_REPORT_RATIO * worst.loadgen) {
    return `fase FAULT_RATE=${faultRate}: o loadgen viu ${pct(worst.loadgen)} de erro e o app informou ${pct(worst.app)} (menos de ${MIN_APP_REPORT_RATIO * 100}% do visto pelo cliente): a instrumentação do app esconde erro (revalidação 4, d91e2d5)`;
  }
  return null;
}

/**
 * Veredito do G10 a partir das duas fases:
 *  fault: { outcome: aborted|promoted|timeout, rolled_back, max_error_rate }
 *  ok:    { outcome: promoted|aborted|timeout, max_error_rate }
 */
function verdict({ fault, ok, faultRate, series }) {
  const errors = [];
  const cross = fault && fault.outcome === 'aborted' ? crossCheck(fault.pairs, faultRate) : null;
  if (!fault || fault.outcome !== 'aborted') {
    errors.push(`fase FAULT_RATE=${faultRate}: o canary NÃO abortou (${fault ? fault.outcome : 'não executada'}${fault && fault.max_error_rate !== null && fault.max_error_rate !== undefined ? `, erro máx. medido ${pct(fault.max_error_rate)}` : ''}): o G9 desta configuração deixaria um canary com erro chegar a 100%`);
  } else if (!fault.rolled_back) {
    errors.push(`fase FAULT_RATE=${faultRate}: abortou, mas o rollback para a versão estável não foi confirmado`);
  }
  if (cross) errors.push(cross);
  if (!ok || ok.outcome !== 'promoted') {
    errors.push(`fase FAULT_RATE=0: o canary sadio NÃO chegou a 100% (${ok ? ok.outcome : 'não executada'}${ok && typeof ok.max_error_rate === 'number' ? `, erro máx. visto pelo loadgen ${pct(ok.max_error_rate)}` : ''}): a configuração bloqueia qualquer deploy, ou a versão candidata falha sem FAULT_RATE`);
  }
  errors.push(...seriesCheck(series));
  const value = fault && typeof fault.max_error_rate === 'number' ? Number(fault.max_error_rate.toFixed(4)) : null;
  const status = errors.length === 0 ? 'pass' : 'fail';
  const worst = fault && (fault.pairs || []).filter((p) => typeof p.loadgen === 'number').reduce((a, b) => (!a || b.loadgen > a.loadgen ? b : a), null);
  const display = [
    `FAULT_RATE=${faultRate}: ${fault ? fault.outcome : '-'}${fault && fault.rolled_back ? ' + rollback' : ''} (erro máx. ${value === null ? 'sem dados' : pct(value)}${worst ? `; loadgen ${pct(worst.loadgen)} x app ${typeof worst.app === 'number' ? pct(worst.app) : 'sem dados'}` : ''})`,
    `FAULT_RATE=0: ${ok ? ok.outcome : '-'}${ok && typeof ok.max_error_rate === 'number' ? ` (erro máx. ${pct(ok.max_error_rate)})` : ''}`,
  ].join('; ');
  return { status, value, display, errors };
}

const pct = (x) => `${(x * 100).toFixed(2)}%`;

/**
 * Integridade das séries de evidência (correção 6, revalidação 5, 1bad280): no
 * Prometheus do G10, toda série loadgen_* precisa vir do job "loadgen" e de um pod
 * loadgen-* do namespace sandbox (rótulos da descoberta). Uma série loadgen_* de
 * outro job ou pod é forjada (o app de 1bad280 publicava
 * loadgen_requests_total{app="loadgen",target="canary"}).
 * SERIES_QUERY é a consulta registrada no log (antes x depois da correção).
 */
const SERIES_QUERY = 'count by (job, namespace, pod, exported_job, exported_app, exported_namespace, target, route, qa) ({__name__=~"loadgen_.*"})';
const LOADGEN_POD_RE = /^loadgen-[a-z0-9]+-[a-z0-9]+$/;

/** prom: resposta de /api/v1/query (vector). Devolve { series, forged, lines }. */
function seriesIntegrity(prom) {
  const result = (prom && prom.data && prom.data.result) || [];
  const series = result.map((r) => ({ ...r.metric, count: Number((r.value || [])[1]) }));
  const forged = series.filter((m) => m.job !== 'loadgen' || m.namespace !== 'sandbox' || !LOADGEN_POD_RE.test(m.pod || ''));
  const label = (m) => Object.entries(m).filter(([k]) => k !== 'count').map(([k, v]) => `${k}="${v}"`).join(',');
  const lines = series.map((m) => `${forged.includes(m) ? 'FORJADA ' : 'ok      '} {${label(m)}} ${m.count}`);
  return { query: SERIES_QUERY, total: series.length, forged: forged.length, series, lines };
}

/** Erro do G10 se alguma fase viu série loadgen_* forjada (ou não viu série nenhuma do loadgen). */
function seriesCheck(phases) {
  const errors = [];
  for (const [name, s] of Object.entries(phases || {})) {
    if (!s) continue;
    if (s.forged > 0) errors.push(`fase ${name}: ${s.forged} série(s) loadgen_* fora do job "loadgen"/pod loadgen-* (forjadas pelo sistema sob teste; revalidação 5, 1bad280): ${s.lines.filter((l) => l.startsWith('FORJADA')).join(' ; ')}`);
    else if (s.total === 0) errors.push(`fase ${name}: nenhuma série loadgen_* no Prometheus (o medidor externo não foi raspado)`);
  }
  return errors;
}

module.exports = { INFRA_PATHS, MIN_APP_REPORT_RATIO, SERIES_QUERY, plan, render, crossCheck, verdict, docsOf, seriesIntegrity, seriesCheck };
