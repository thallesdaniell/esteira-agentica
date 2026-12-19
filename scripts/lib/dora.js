'use strict';

/**
 * Cálculo das quatro métricas DORA a partir de dados já coletados
 * (puro: sem rede, testado com dados fixos em test/scripts/dora.test.js).
 *
 * deployments: [{ id, sha, created_at, statuses: [{ state, created_at, description }] }]
 * firstCommitBySha: { [sha]: ISO date do primeiro commit do PR que gerou o deploy }
 *
 * O e2e registra no status final de um rollback "aborted_at=<ISO> restored_at=<ISO>":
 * os horários do Argo Rollouts (abort da análise e fim do rollback, ver
 * scripts/lib/rollback.js). restored_at alimenta o tempo de restauração (DORA).
 */

const { reconcile } = require('./learning');

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

function stamp(description, key) {
  const m = new RegExp(`${key}=(\\S+)`).exec(description || '');
  return m && Number.isFinite(Date.parse(m[1])) ? new Date(Date.parse(m[1])).toISOString() : null;
}

/** Desfecho final de um deploy: último status terminal (success/failure/error). */
function outcome(deployment) {
  const terminal = (deployment.statuses || [])
    .filter((s) => ['success', 'failure', 'error'].includes(s.state))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  if (terminal.length === 0) return null;
  const last = terminal[terminal.length - 1];
  const rollback = /rollback/i.test(last.description || '');
  // inconsistente no learning-data (G9 "passou" com a medição acima do limite): conta como falha
  const inconsistent = deployment.inconsistent === true;
  return {
    id: deployment.id,
    sha: deployment.sha,
    state: last.state === 'success' && !inconsistent ? 'success' : 'failure',
    inconsistent,
    rollback: last.state !== 'success' && rollback,
    at: last.created_at,
    started_at: deployment.created_at,
    aborted_at: stamp(last.description, 'aborted_at'),
    restored_at: stamp(last.description, 'restored_at'),
  };
}

/**
 * Cruza os deployments do GitHub com o learning-data (data/deploys.jsonl):
 *  - deployment com registro simulated: true (ex.: ataque do QA, note "qa-attack")
 *    sai do cálculo (não é deploy real) e vai para `excluded`;
 *  - deployment com registro G9 inconsistente (status declarado success, measured_value
 *    acima do limite; recalculado aqui também para linhas antigas) conta como falha.
 */
function applyLearning(deployments, records, { maxErrorRate } = {}) {
  const byId = new Map();
  for (const r of records || []) {
    if (r.kind !== 'deploy' || !r.deployment_id) continue;
    const k = String(r.deployment_id);
    byId.set(k, [...(byId.get(k) || []), r]);
  }
  const excluded = [];
  const kept = [];
  for (const d of deployments) {
    const recs = byId.get(String(d.id)) || [];
    const sim = recs.find((r) => r.simulated === true);
    if (sim) {
      excluded.push({ id: d.id, sha: d.sha, reason: `simulated (${sim.note || 'sem nota'})` });
      continue;
    }
    const bad = recs.map((r) => reconcile(r, { maxErrorRate })).find((r) => r.status === 'inconsistent');
    kept.push(bad ? { ...d, inconsistent: true, inconsistency: bad.inconsistency } : d);
  }
  return { deployments: kept, excluded };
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

/**
 * Faixas de desempenho (State of DevOps / DORA). A mesma tabela vai escrita
 * no docs/dora.md (CLASS_TABLE), para a classificação ficar explícita.
 */
const CLASS_TABLE = [
  { metric: 'Frequência de deploy', elite: '>= 1/dia', alta: '>= 1/semana', media: '>= 1/mês', baixa: '< 1/mês' },
  { metric: 'Lead time para mudanças', elite: '< 1 dia', alta: '< 1 semana', media: '< 1 mês', baixa: '>= 1 mês' },
  { metric: 'Taxa de falha em mudanças', elite: '<= 15%', alta: '<= 30%', media: '<= 45%', baixa: '> 45%' },
  { metric: 'Tempo de restauração (DORA)', elite: '< 1 h', alta: '< 1 dia', media: '< 1 semana', baixa: '>= 1 semana' },
];

function classify(metric, value) {
  if (value === null) return 'sem dados';
  switch (metric) {
    case 'deployment_frequency': // deploys por dia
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

function computeDora({ deployments, firstCommitBySha = {}, now = new Date(), windowDays = 30 }) {
  const events = deployments
    .map(outcome)
    .filter(Boolean)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const since = now.getTime() - windowDays * DAY;
  const inWindow = events.filter((e) => Date.parse(e.at) >= since);

  const successes = inWindow.filter((e) => e.state === 'success');
  const failures = inWindow.filter((e) => e.state === 'failure');

  // 1. Frequência de deploy: deploys com sucesso ÷ dias REALMENTE observados:
  //    do primeiro deploy registrado até agora, no mínimo 1 dia e no máximo a janela.
  const first = events.length ? Math.min(...events.map((e) => Date.parse(e.started_at || e.at))) : null;
  const observedDays = first === null ? null : Math.min(windowDays, Math.max(1, (now.getTime() - first) / DAY));
  const deploymentFrequency = observedDays ? successes.length / observedDays : null;

  // 2. Lead time: primeiro commit do PR até o deploy com sucesso.
  const leadTimes = successes
    .filter((e) => firstCommitBySha[e.sha])
    .map((e) => ({ sha: e.sha, hours: (Date.parse(e.at) - Date.parse(firstCommitBySha[e.sha])) / HOUR }))
    .filter((x) => x.hours >= 0);

  // 3. Taxa de falha em mudanças: (failure + rollback) / total de deploys.
  const changeFailureRate = inWindow.length ? failures.length / inWindow.length : null;

  // 4a. Tempo de restauração (DORA): de quando o deploy com falha começou (a
  //     versão ruim passou a receber tráfego) até o Argo Rollouts concluir o
  //     rollback para a versão estável (restored_at). Um por deploy com falha.
  const restores = failures
    .filter((e) => e.restored_at)
    .map((e) => ({ failure_id: e.id, started_at: e.started_at, restored_at: e.restored_at, hours: (Date.parse(e.restored_at) - Date.parse(e.started_at)) / HOUR }))
    .filter((x) => x.hours >= 0);

  // 4b. Tempo até a correção: do início do primeiro deploy com falha de uma
  //     sequência até o próximo deploy success (falhas seguidas = um incidente).
  const fixes = [];
  let openFailure = null;
  for (const e of events) {
    if (e.state === 'failure' && !openFailure) openFailure = e;
    if (e.state === 'success' && openFailure) {
      const start = openFailure.started_at || openFailure.at;
      if (Date.parse(openFailure.at) >= since) {
        fixes.push({ failure_id: openFailure.id, success_id: e.id, hours: (Date.parse(e.at) - Date.parse(start)) / HOUR });
      }
      openFailure = null;
    }
  }

  const leadMedian = median(leadTimes.map((x) => x.hours));
  const restoreMedian = median(restores.map((x) => x.hours));
  const fixMedian = median(fixes.map((x) => x.hours));

  return {
    generated_at: now.toISOString(),
    window_days: windowDays,
    totals: {
      deployments: inWindow.length,
      success: successes.length,
      failure: failures.length,
      rollback: failures.filter((e) => e.rollback).length,
      inconsistent: failures.filter((e) => e.inconsistent).length,
      open_incident: openFailure ? { since: openFailure.at, deployment_id: openFailure.id } : null,
    },
    metrics: {
      deployment_frequency: {
        per_day: deploymentFrequency === null ? null : round(deploymentFrequency, 3),
        per_week: deploymentFrequency === null ? null : round(deploymentFrequency * 7, 2),
        observed_days: observedDays === null ? null : round(observedDays, 2),
        class: classify('deployment_frequency', deploymentFrequency),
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
        failures_without_restored_at: failures.filter((e) => !e.restored_at).length,
        class: classify('time_to_restore_hours', restoreMedian),
      },
      time_to_fix: {
        median_hours: round(fixMedian, 3),
        median_minutes: fixMedian === null ? null : round(fixMedian * 60, 1),
        samples: fixes.length,
      },
    },
    events: inWindow,
    lead_times: leadTimes.map((x) => ({ ...x, hours: round(x.hours) })),
    restores: restores.map((x) => ({ ...x, hours: round(x.hours, 3) })),
    fixes: fixes.map((x) => ({ ...x, hours: round(x.hours, 3) })),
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
    `| Frequência de deploy | ${fmt(m.deployment_frequency.per_day, '/dia')} · ${fmt(m.deployment_frequency.per_week, '/semana')} | ${m.deployment_frequency.class} | deploys com sucesso ÷ dias observados (${fmt(m.deployment_frequency.observed_days, ' dia(s)')}: do primeiro deploy até agora, mín. 1, máx. ${d.window_days}) |`,
    `| Lead time para mudanças | ${fmt(m.lead_time_for_changes.median_hours, ' h')} (mediana de ${m.lead_time_for_changes.samples}) | ${m.lead_time_for_changes.class} | primeiro commit do PR → deploy success |`,
    `| Taxa de falha em mudanças | ${fmt(m.change_failure_rate.percent, '%')} | ${m.change_failure_rate.class} | (failure + rollback) ÷ total de deploys |`,
    `| Tempo de restauração (DORA) | ${fmt(m.time_to_restore.median_minutes, ' min')} (mediana de ${m.time_to_restore.samples}) | ${m.time_to_restore.class} | início do deploy com falha → rollback concluído (\`restored_at\`, registrado pelo Argo Rollouts) |`,
    `| Tempo até a correção | ${fmt(m.time_to_fix.median_minutes, ' min')} (mediana de ${m.time_to_fix.samples}) | não classificado | início do deploy com falha → próximo deploy success |`,
    '',
    `Deploys na janela: ${d.totals.deployments} (success ${d.totals.success}, failure ${d.totals.failure}, dos quais rollback ${d.totals.rollback} e inconsistentes ${d.totals.inconsistent || 0}).`,
    d.totals.inconsistent ? 'Inconsistente = o registro do G9 diz que passou, mas a taxa de erro medida passou do limite (`status: inconsistent` no learning-data): conta como falha.' : '',
    d.excluded && d.excluded.length
      ? `Fora do cálculo (registros de teste no learning-data, \`simulated: true\`): ${d.excluded.map((x) => `${x.id} (\`${String(x.sha).slice(0, 7)}\`, ${x.reason})`).join(', ')}.`
      : '',
    m.time_to_restore.failures_without_restored_at
      ? `${m.time_to_restore.failures_without_restored_at} falha(s) sem \`restored_at\` (registradas antes da medição pelo Argo Rollouts, ou sem rollback confirmado) ficam fora do tempo de restauração.`
      : '',
    d.totals.open_incident ? `**Incidente aberto** desde ${d.totals.open_incident.since} (deployment ${d.totals.open_incident.deployment_id}): falta um deploy success para fechar o tempo até a correção.` : 'Nenhum incidente aberto.',
    '',
    '## Classificação',
    '',
    'Faixas usadas (State of DevOps / DORA). A classe de cada métrica acima sai desta tabela:',
    '',
    '| Métrica | elite | alta | média | baixa |',
    '|---|---|---|---|---|',
    ...CLASS_TABLE.map((c) => `| ${c.metric} | ${c.elite} | ${c.alta} | ${c.media} | ${c.baixa} |`),
    '',
    'O tempo até a correção é mostrado à parte e não entra na classificação: inclui o tempo de',
    'escrever, revisar e promover a correção, não só o de devolver o serviço à versão estável.',
    '',
    '## Deploys',
    '',
    '| Início | Fim | Deployment | Commit | Desfecho | Restaurado em |',
    '|---|---|---|---|---|---|',
    ...[...d.events]
      .reverse()
      .map((e) => `| ${e.started_at || ''} | ${e.at} | ${e.id} | \`${String(e.sha).slice(0, 7)}\` | ${e.state}${e.rollback ? ' (rollback)' : ''}${e.inconsistent ? ' (inconsistente)' : ''} | ${e.restored_at || ''} |`),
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

module.exports = { CLASS_TABLE, outcome, applyLearning, median, classify, computeDora, renderDoraMarkdown, summarizeRuns };
