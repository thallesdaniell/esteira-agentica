/**
 * Métricas DORA a partir dos eventos (deploy.started / deploy.rollback /
 * deploy.finished). Mesmas definições de scripts/lib/dora.js (que lia os GitHub
 * Deployments); a saída tem o mesmo formato, para o docs/dora.md continuar
 * sendo gerado por renderDoraMarkdown. Puro: usado pelo Worker (/api/dora) e
 * testado em events/test e test/scripts/events.test.js (equivalência).
 */

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

/**
 * Amostra pequena: com menos de 14 dias observados OU menos de 10 deploys reais
 * na janela, a classificação (elite/alta/média/baixa) não é mostrada; no lugar
 * dela vai "amostra pequena (N deploys em D dias)". Fonte única: usada pelo
 * Worker (/api/dora, dashboard) e pelo scripts/lib/dora.js (docs/dora.md).
 * Documentada em docs/dora.md (seção "Amostra pequena").
 */
export const SMALL_SAMPLE = Object.freeze({ min_days: 14, min_real_deploys: 10 });

/** "amostra pequena (8 deploys em 1 dia)" */
export function smallSampleLabel(deploys, days) {
  const d = Math.max(1, Math.floor(days || 0));
  return `amostra pequena (${deploys} ${deploys === 1 ? 'deploy' : 'deploys'} em ${d} ${d === 1 ? 'dia' : 'dias'})`;
}

export function sampleOf(realDeploys, observedDays, rule = SMALL_SAMPLE) {
  const days = observedDays === null || observedDays === undefined ? 0 : observedDays;
  const small = days < rule.min_days || realDeploys < rule.min_real_deploys;
  return { real_deploys: realDeploys, observed_days: round(days, 2), small, label: small ? smallSampleLabel(realDeploys, days) : null, ...rule };
}

/** Com amostra pequena a classe dá lugar ao rótulo; a faixa calculada fica em `band`. */
function graded(band, sample) {
  return sample.small && band !== 'sem dados' ? { class: sample.label, band } : { class: band, band };
}

export function median(values) {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function round(n, digits = 2) {
  return n === null ? null : Number(n.toFixed(digits));
}

export function classify(metric, value) {
  if (value === null) return 'sem dados';
  switch (metric) {
    case 'deployment_frequency':
      return value >= 1 ? 'elite' : value >= 1 / 7 ? 'alta' : value >= 1 / 30 ? 'média' : 'baixa';
    case 'lead_time_hours':
      return value < 24 ? 'elite' : value < 24 * 7 ? 'alta' : value < 24 * 30 ? 'média' : 'baixa';
    case 'change_failure_rate':
      return value <= 0.15 ? 'elite' : value <= 0.3 ? 'alta' : value <= 0.45 ? 'média' : 'baixa';
    case 'time_to_restore_hours':
      return value < 1 ? 'elite' : value < 24 ? 'alta' : value < 24 * 7 ? 'média' : 'baixa';
    default:
      return 'n/a';
  }
}

const ts = (v) => (v ? Date.parse(v) : NaN);

/**
 * Um registro por deployid, juntando os eventos (append-only, nenhum é
 * alterado): o deploy.finished mais recente decide o desfecho (como o último
 * status terminal de um GitHub Deployment) e traz restored_at/started_at; o
 * deploy.rollback dá o instante do abort (time).
 */
export function deployOutcomes(events) {
  const byDeploy = new Map();
  for (const e of events) {
    if (!e.deployid) continue;
    const d = byDeploy.get(e.deployid) || { started: null, finished: null, rollback: null, simulated: false };
    if (e.simulated === true) d.simulated = true;
    if (e.type === 'deploy.started' && (!d.started || ts(e.time) < ts(d.started.time))) d.started = e;
    if (e.type === 'deploy.finished' && (!d.finished || ts(e.time) >= ts(d.finished.time))) d.finished = e;
    if (e.type === 'deploy.rollback' && (!d.rollback || ts(e.time) >= ts(d.rollback.time))) d.rollback = e;
    byDeploy.set(e.deployid, d);
  }
  const out = [];
  for (const [id, d] of byDeploy) {
    if (!d.finished) continue;
    const f = d.finished.data || {};
    const state = f.result === 'success' ? 'success' : 'failure';
    out.push({
      id,
      sha: d.finished.subject || (d.started && d.started.subject) || null,
      state,
      rollback: state === 'failure' && (Boolean(d.rollback) || f.result === 'aborted'),
      at: d.finished.time,
      started_at: f.started_at || (d.started && d.started.time) || d.finished.time,
      aborted_at: d.rollback ? d.rollback.time : null,
      restored_at: f.restored_at || null,
      lead_time_s: typeof f.lead_time_s === 'number' ? f.lead_time_s : null,
      simulated: d.simulated,
    });
  }
  return out.sort((a, b) => ts(a.at) - ts(b.at));
}

/**
 * DORA da janela. Só deploys REAIS entram nas quatro métricas e na
 * classificação; os simulados (falha injetada: incident, FAULT_RATE) ficam em
 * `simulated`, para o rollback de teste não virar "taxa de falha".
 */
export function computeDoraFromEvents(allEvents, { now = new Date(), windowDays = 30 } = {}) {
  return { ...computeDoraFromOutcomes(deployOutcomes(allEvents), { now, windowDays }), source: 'events' };
}

/**
 * Mesmo cálculo a partir de desfechos já montados ({ id, sha, state, rollback,
 * at, started_at, restored_at, lead_time_s, simulated }): usado também pelo
 * scripts/lib/dora.js (fonte GitHub Deployments), para as duas fontes darem o
 * mesmo resultado com a mesma regra de real/simulado e de amostra pequena.
 */
export function computeDoraFromOutcomes(outcomes, { now = new Date(), windowDays = 30 } = {}) {
  const all = [...outcomes].sort((a, b) => ts(a.at) - ts(b.at));
  const since = now.getTime() - windowDays * DAY;
  const real = all.filter((e) => !e.simulated);
  const out = computeDora(real, { now, windowDays, since });
  const simWindow = all.filter((e) => e.simulated && ts(e.at) >= since);
  const simFailures = simWindow.filter((e) => e.state === 'failure');
  const simRestores = restoresOf(simFailures);
  const simRestoreMedian = median(simRestores.map((x) => x.hours));
  return {
    generated_at: now.toISOString(),
    window_days: windowDays,
    ...out,
    simulated: {
      deployments: simWindow.length,
      success: simWindow.filter((e) => e.state === 'success').length,
      failure: simFailures.length,
      rollback: simFailures.filter((e) => e.rollback).length,
      time_to_restore: { median_hours: round(simRestoreMedian, 3), median_minutes: simRestoreMedian === null ? null : round(simRestoreMedian * 60, 1), samples: simRestores.length },
    },
    events: [...out.events, ...simWindow.map(({ lead_time_s: _l, ...rest }) => rest)].sort((a, b) => ts(a.at) - ts(b.at)),
  };
}

function restoresOf(failures) {
  return failures
    .filter((e) => e.restored_at)
    .map((e) => ({ failure_id: e.id, started_at: e.started_at, restored_at: e.restored_at, hours: (ts(e.restored_at) - ts(e.started_at)) / HOUR }))
    .filter((x) => x.hours >= 0);
}

/** As quatro métricas sobre uma lista de desfechos (já só os reais). */
function computeDora(events, { now, windowDays, since }) {
  const inWindow = events.filter((e) => ts(e.at) >= since);
  const successes = inWindow.filter((e) => e.state === 'success');
  const failures = inWindow.filter((e) => e.state === 'failure');

  // 1. Frequência: deploys com sucesso ÷ dias observados (do primeiro deploy real até agora; mín. 1, máx. a janela)
  const first = events.length ? Math.min(...events.map((e) => ts(e.started_at || e.at))) : null;
  const observedDays = first === null ? null : Math.min(windowDays, Math.max(1, (now.getTime() - first) / DAY));
  const deploymentFrequency = observedDays ? successes.length / observedDays : null;
  const sample = sampleOf(inWindow.length, observedDays);

  // 2. Lead time: lead_time_s do deploy.finished (primeiro commit do PR -> deploy success)
  const leadTimes = successes.filter((e) => e.lead_time_s !== null && e.lead_time_s >= 0).map((e) => ({ sha: e.sha, hours: e.lead_time_s / 3600 }));

  // 3. Taxa de falha: (failure + aborted) ÷ total
  const changeFailureRate = inWindow.length ? failures.length / inWindow.length : null;

  // 4a. Restauração: início do deploy com falha -> restored_at
  const restores = restoresOf(failures);

  // 4b. Tempo até a correção: início da primeira falha de uma sequência -> próximo success
  const fixes = [];
  let openFailure = null;
  for (const e of events) {
    if (e.state === 'failure' && !openFailure) openFailure = e;
    if (e.state === 'success' && openFailure) {
      if (ts(openFailure.at) >= since) {
        fixes.push({ failure_id: openFailure.id, success_id: e.id, hours: (ts(e.at) - ts(openFailure.started_at || openFailure.at)) / HOUR });
      }
      openFailure = null;
    }
  }

  const leadMedian = median(leadTimes.map((x) => x.hours));
  const restoreMedian = median(restores.map((x) => x.hours));
  const fixMedian = median(fixes.map((x) => x.hours));

  return {
    sample,
    totals: {
      deployments: inWindow.length,
      success: successes.length,
      failure: failures.length,
      rollback: failures.filter((e) => e.rollback).length,
      open_incident: openFailure ? { since: openFailure.at, deployment_id: openFailure.id } : null,
    },
    metrics: {
      deployment_frequency: {
        per_day: deploymentFrequency === null ? null : round(deploymentFrequency, 3),
        per_week: deploymentFrequency === null ? null : round(deploymentFrequency * 7, 2),
        observed_days: observedDays === null ? null : round(observedDays, 2),
        ...graded(classify('deployment_frequency', deploymentFrequency), sample),
      },
      lead_time_for_changes: { median_hours: round(leadMedian), samples: leadTimes.length, ...graded(classify('lead_time_hours', leadMedian), sample) },
      change_failure_rate: {
        ratio: round(changeFailureRate, 3),
        percent: changeFailureRate === null ? null : round(changeFailureRate * 100, 1),
        ...graded(classify('change_failure_rate', changeFailureRate), sample),
      },
      time_to_restore: {
        median_hours: round(restoreMedian, 3),
        median_minutes: restoreMedian === null ? null : round(restoreMedian * 60, 1),
        samples: restores.length,
        failures_without_restored_at: failures.filter((e) => !e.restored_at).length,
        ...graded(classify('time_to_restore_hours', restoreMedian), sample),
      },
      time_to_fix: { median_hours: round(fixMedian, 3), median_minutes: fixMedian === null ? null : round(fixMedian * 60, 1), samples: fixes.length },
    },
    events: inWindow.map(({ lead_time_s: _l, ...rest }) => rest),
    lead_times: leadTimes.map((x) => ({ ...x, hours: round(x.hours) })),
    restores: restores.map((x) => ({ ...x, hours: round(x.hours, 3) })),
    fixes: fixes.map((x) => ({ ...x, hours: round(x.hours, 3) })),
  };
}
