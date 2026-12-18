'use strict';

/**
 * Cálculo das quatro métricas DORA a partir de dados já coletados
 * (puro: sem rede, testado com dados fixos em test/scripts/dora.test.js).
 *
 * deployments: [{ id, sha, created_at, statuses: [{ state, created_at, description }] }]
 * firstCommitBySha: { [sha]: ISO date do primeiro commit do PR que gerou o deploy }
 */

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

/** Desfecho final de um deploy: último status terminal (success/failure/error). */
function outcome(deployment) {
  const terminal = (deployment.statuses || [])
    .filter((s) => ['success', 'failure', 'error'].includes(s.state))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  if (terminal.length === 0) return null;
  const last = terminal[terminal.length - 1];
  const rollback = /rollback/i.test(last.description || '');
  return {
    id: deployment.id,
    sha: deployment.sha,
    state: last.state === 'success' ? 'success' : 'failure',
    rollback: last.state !== 'success' && rollback,
    at: last.created_at,
    started_at: deployment.created_at,
  };
}

function median(values) {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function round(n, digits = 2) {
  return n === null ? null : Number(n.toFixed(digits));
}

/** Classificação de desempenho usada pelo relatório State of DevOps. */
function classify(metric, value) {
  if (value === null) return 'sem dados';
  switch (metric) {
    case 'deployment_frequency': // deploys por dia
      return value >= 1 ? 'elite' : value >= 1 / 7 ? 'alto' : value >= 1 / 30 ? 'médio' : 'baixo';
    case 'lead_time_hours':
      return value < 24 ? 'elite' : value < 24 * 7 ? 'alto' : value < 24 * 30 ? 'médio' : 'baixo';
    case 'change_failure_rate':
      return value <= 0.15 ? 'elite' : value <= 0.3 ? 'alto' : value <= 0.45 ? 'médio' : 'baixo';
    case 'time_to_restore_hours':
      return value < 1 ? 'elite' : value < 24 ? 'alto' : value < 24 * 7 ? 'médio' : 'baixo';
    default:
      return 'n/a';
  }
}

function computeDora({ deployments, firstCommitBySha = {}, now = new Date(), windowDays = 30 }) {
  const events = deployments
    .map(outcome)
    .filter(Boolean)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const since = now.getTime() - windowDays * DAY;
  const inWindow = events.filter((e) => Date.parse(e.at) >= since);

  const successes = inWindow.filter((e) => e.state === 'success');
  const failures = inWindow.filter((e) => e.state === 'failure');

  // 1. Frequência de deploy: deploys com sucesso por dia na janela.
  const deploymentFrequency = successes.length / windowDays;

  // 2. Lead time: primeiro commit do PR até o deploy com sucesso.
  const leadTimes = successes
    .filter((e) => firstCommitBySha[e.sha])
    .map((e) => ({ sha: e.sha, hours: (Date.parse(e.at) - Date.parse(firstCommitBySha[e.sha])) / HOUR }))
    .filter((x) => x.hours >= 0);

  // 3. Taxa de falha em mudanças: (failure + rollback) / total de deploys.
  const changeFailureRate = inWindow.length ? failures.length / inWindow.length : null;

  // 4. Tempo de recuperação: do primeiro failure de uma sequência até o
  //    próximo success (falhas consecutivas contam como um incidente).
  const restores = [];
  let openFailure = null;
  for (const e of events) {
    if (e.state === 'failure' && !openFailure) openFailure = e;
    if (e.state === 'success' && openFailure) {
      if (Date.parse(openFailure.at) >= since) {
        restores.push({ failure_id: openFailure.id, success_id: e.id, hours: (Date.parse(e.at) - Date.parse(openFailure.at)) / HOUR });
      }
      openFailure = null;
    }
  }

  const leadMedian = median(leadTimes.map((x) => x.hours));
  const restoreMedian = median(restores.map((x) => x.hours));

  return {
    generated_at: now.toISOString(),
    window_days: windowDays,
    totals: {
      deployments: inWindow.length,
      success: successes.length,
      failure: failures.length,
      rollback: failures.filter((e) => e.rollback).length,
      open_incident: openFailure ? { since: openFailure.at, deployment_id: openFailure.id } : null,
    },
    metrics: {
      deployment_frequency: {
        per_day: round(deploymentFrequency, 3),
        per_week: round(deploymentFrequency * 7, 2),
        class: classify('deployment_frequency', inWindow.length ? deploymentFrequency : null),
      },
      lead_time_for_changes: {
        median_hours: round(leadMedian),
        samples: leadTimes.length,
        class: classify('lead_time_hours', leadMedian),
      },
      change_failure_rate: {
        ratio: round(changeFailureRate, 3),
        percent: changeFailureRate === null ? null : round(changeFailureRate * 100, 1),
        class: classify('change_failure_rate', changeFailureRate),
      },
      time_to_restore: {
        median_hours: round(restoreMedian, 3),
        median_minutes: restoreMedian === null ? null : round(restoreMedian * 60, 1),
        samples: restores.length,
        class: classify('time_to_restore_hours', restoreMedian),
      },
    },
    events: inWindow,
    lead_times: leadTimes.map((x) => ({ ...x, hours: round(x.hours) })),
    restores: restores.map((x) => ({ ...x, hours: round(x.hours, 3) })),
  };
}

function fmt(v, suffix = '') {
  return v === null || v === undefined ? 'sem dados' : `${v}${suffix}`;
}

function renderDoraMarkdown(d, { runs } = {}) {
  const m = d.metrics;
  const lines = [
    '# Métricas DORA (sandbox)',
    '',
    `> Gerado automaticamente por \`scripts/dora.js\` em ${d.generated_at}. Janela: últimos ${d.window_days} dias.`,
    '> Fonte: GitHub Deployments do ambiente `sandbox` (um por deploy, status success/failure; rollback = failure)',
    '> e runs do GitHub Actions. Não edite à mão.',
    '',
    '| Métrica | Valor | Classe | Como é calculada |',
    '|---|---|---|---|',
    `| Frequência de deploy | ${fmt(m.deployment_frequency.per_day, '/dia')} (${fmt(m.deployment_frequency.per_week, '/semana')}) | ${m.deployment_frequency.class} | deploys com sucesso ÷ dias da janela |`,
    `| Lead time para mudanças | ${fmt(m.lead_time_for_changes.median_hours, ' h')} (mediana de ${m.lead_time_for_changes.samples}) | ${m.lead_time_for_changes.class} | primeiro commit do PR → deploy success |`,
    `| Taxa de falha em mudanças | ${fmt(m.change_failure_rate.percent, '%')} | ${m.change_failure_rate.class} | (failure + rollback) ÷ total de deploys |`,
    `| Tempo de recuperação | ${fmt(m.time_to_restore.median_minutes, ' min')} (mediana de ${m.time_to_restore.samples}) | ${m.time_to_restore.class} | primeiro failure → próximo success |`,
    '',
    `Deploys na janela: ${d.totals.deployments} (success ${d.totals.success}, failure ${d.totals.failure}, dos quais rollback ${d.totals.rollback}).`,
    d.totals.open_incident ? `**Incidente aberto** desde ${d.totals.open_incident.since} (deployment ${d.totals.open_incident.deployment_id}).` : 'Nenhum incidente aberto.',
    '',
    '## Deploys',
    '',
    '| Quando | Deployment | Commit | Desfecho |',
    '|---|---|---|---|',
    ...[...d.events].reverse().map((e) => `| ${e.at} | ${e.id} | \`${String(e.sha).slice(0, 7)}\` | ${e.state}${e.rollback ? ' (rollback)' : ''} |`),
  ];
  if (runs) {
    lines.push(
      '',
      '## Pipeline (GitHub Actions)',
      '',
      '| Workflow | Runs na janela | Sucesso | Mediana de duração |',
      '|---|---|---|---|',
      ...runs.map((r) => `| ${r.workflow} | ${r.total} | ${r.success} | ${fmt(r.median_minutes, ' min')} |`),
    );
  }
  return lines.join('\n') + '\n';
}

/** Resumo dos runs de Actions por workflow (entrada: lista da API). */
function summarizeRuns(runs, { now = new Date(), windowDays = 30 } = {}) {
  const since = now.getTime() - windowDays * DAY;
  const byWf = new Map();
  for (const r of runs) {
    if (Date.parse(r.created_at) < since || r.status !== 'completed') continue;
    const key = r.name;
    const entry = byWf.get(key) || { workflow: key, total: 0, success: 0, durations: [] };
    entry.total++;
    if (r.conclusion === 'success') entry.success++;
    const dur = (Date.parse(r.updated_at) - Date.parse(r.run_started_at || r.created_at)) / 60000;
    if (dur >= 0) entry.durations.push(dur);
    byWf.set(key, entry);
  }
  return [...byWf.values()]
    .map(({ durations, ...rest }) => ({ ...rest, median_minutes: round(median(durations), 1) }))
    .sort((a, b) => a.workflow.localeCompare(b.workflow));
}

module.exports = { outcome, median, classify, computeDora, renderDoraMarkdown, summarizeRuns };
