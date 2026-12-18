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

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const shared = require('../../events/src/lib/dora.js');
const { SMALL_SAMPLE } = shared;

/** Deploy de falha injetada (e2e incident: descrição "incident <sha>"; ou payload.simulated). */
function isSimulatedDeployment(d) {
  return Boolean((d.payload && d.payload.simulated === true) || /^incident\b/i.test(d.description || ''));
}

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
  return {
    id: deployment.id,
    sha: deployment.sha,
    state: last.state === 'success' ? 'success' : 'failure',
    rollback: last.state !== 'success' && rollback,
    at: last.created_at,
    started_at: deployment.created_at,
    aborted_at: stamp(last.description, 'aborted_at'),
    restored_at: stamp(last.description, 'restored_at'),
    simulated: isSimulatedDeployment(deployment),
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

/**
 * Mesmo cálculo da base de eventos (events/src/lib/dora.js, computeDoraFromOutcomes):
 * só deploys reais nas métricas, simulados à parte, amostra pequena pela mesma constante.
 */
function computeDora({ deployments, firstCommitBySha = {}, now = new Date(), windowDays = 30 }) {
  const outcomes = deployments
    .map(outcome)
    .filter(Boolean)
    .map((e) => {
      const first = firstCommitBySha[e.sha];
      const lead = e.state === 'success' && first ? (Date.parse(e.at) - Date.parse(first)) / 1000 : null;
      return { ...e, lead_time_s: lead !== null && lead >= 0 ? lead : null };
    });
  return shared.computeDoraFromOutcomes(outcomes, { now, windowDays });
}

function fmt(v, suffix = '') {
  return v === null || v === undefined ? 'sem dados' : `${v}${suffix}`;
}

function plural(n, um, varios) {
  return `${n} ${n === 1 ? um : varios}`;
}

/** Linha "simulados: ..." (falhas injetadas de propósito; fora das métricas). */
function simulatedLine(sim) {
  if (!sim || !sim.deployments) return 'Simulados (falha injetada: cenário incident, FAULT_RATE): nenhum na janela.';
  const restore = sim.time_to_restore && sim.time_to_restore.median_minutes !== null ? `; restauração mediana ${sim.time_to_restore.median_minutes} min` : '';
  return `Simulados (falha injetada: cenário incident, FAULT_RATE; fora das métricas): ${plural(sim.deployments, 'deploy', 'deploys')}, ${plural(sim.rollback, 'rollback de teste', 'rollbacks de teste')}${restore}.`;
}

function renderDoraMarkdown(d, { runs } = {}) {
  const m = d.metrics;
  const sample = d.sample || {};
  const rule = { min_days: sample.min_days ?? SMALL_SAMPLE.min_days, min_real_deploys: sample.min_real_deploys ?? SMALL_SAMPLE.min_real_deploys };
  const lines = [
    '# Métricas DORA (sandbox)',
    '',
    `> Gerado automaticamente por \`scripts/dora.js\` em ${d.generated_at}. Janela: últimos ${d.window_days} dias.`,
    d.source === 'events'
      ? '> Fonte: base de eventos (`deploy.started`/`deploy.rollback`/`deploy.finished`, docs/events.md; rollback = failure)'
      : '> Fonte: GitHub Deployments do ambiente `sandbox` (um por deploy, status success/failure; rollback = failure)',
    '> e runs do GitHub Actions. Não edite à mão. Só deploys **reais** entram nas métricas; os simulados aparecem à parte.',
    '',
    sample.small
      ? `**${sample.label[0].toUpperCase()}${sample.label.slice(1)}**: com menos de ${rule.min_days} dias observados ou menos de ${rule.min_real_deploys} deploys reais a classificação não é mostrada ([regra](#amostra-pequena)).`
      : '',
    sample.small ? '' : null,
    '| Métrica | Valor (real) | Classe | Como é calculada |',
    '|---|---|---|---|',
    `| Frequência de deploy | ${fmt(m.deployment_frequency.per_day, '/dia')} · ${fmt(m.deployment_frequency.per_week, '/semana')} | ${m.deployment_frequency.class} | deploys reais com sucesso ÷ dias observados (${fmt(m.deployment_frequency.observed_days, ' dia(s)')}: do primeiro deploy real até agora, mín. 1, máx. ${d.window_days}) |`,
    `| Lead time para mudanças | ${fmt(m.lead_time_for_changes.median_hours, ' h')} (mediana de ${m.lead_time_for_changes.samples}) | ${m.lead_time_for_changes.class} | primeiro commit do PR → deploy success |`,
    `| Taxa de falha em mudanças | ${fmt(m.change_failure_rate.percent, '%')} | ${m.change_failure_rate.class} | (failure + rollback) ÷ total de deploys reais |`,
    `| Tempo de restauração (DORA) | ${fmt(m.time_to_restore.median_minutes, ' min')} (mediana de ${m.time_to_restore.samples}) | ${m.time_to_restore.class} | início do deploy real com falha → rollback concluído (\`restored_at\`, registrado pelo Argo Rollouts) |`,
    `| Tempo até a correção | ${fmt(m.time_to_fix.median_minutes, ' min')} (mediana de ${m.time_to_fix.samples}) | não classificado | início do deploy real com falha → próximo deploy success |`,
    '',
    `Deploys reais na janela: ${d.totals.deployments} (success ${d.totals.success}, failure ${d.totals.failure}, dos quais rollback ${d.totals.rollback}).`,
    simulatedLine(d.simulated),
    m.time_to_restore.failures_without_restored_at
      ? `${m.time_to_restore.failures_without_restored_at} falha(s) real(is) sem \`restored_at\` (registradas antes da medição pelo Argo Rollouts, ou sem rollback confirmado) ficam fora do tempo de restauração.`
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
    '### Amostra pequena',
    '',
    `Com menos de **${rule.min_days} dias observados** OU menos de **${rule.min_real_deploys} deploys reais** na janela, a classe`,
    'não é mostrada: no lugar dela vai "amostra pequena (N deploys em D dias)" (aqui, no dashboard e em',
    '`/api/dora`). Os dois limites ficam numa constante só, `SMALL_SAMPLE` em',
    '[`events/src/lib/dora.js`](../events/src/lib/dora.js), usada pelo Worker e por este gerador.',
    '',
    '### Real e simulado',
    '',
    'Deploys com falha injetada de propósito (cenário `incident` do e2e, deploy a partir de `incident/<run>`,',
    '`FAULT_RATE` no commit de ambiente) são gravados com `simulated: true` (docs/events.md) e ficam fora',
    'das quatro métricas e da classificação. Eles provam que o rollback funciona; não são falha de mudança.',
    '',
    '## Deploys',
    '',
    '| Início | Fim | Deployment | Commit | Desfecho | Restaurado em |',
    '|---|---|---|---|---|---|',
    ...[...d.events]
      .reverse()
      .map((e) => `| ${e.started_at || ''} | ${e.at} | ${e.id} | \`${String(e.sha).slice(0, 7)}\` | ${e.state}${e.rollback ? ' (rollback)' : ''}${e.simulated ? ' · simulado' : ''} | ${e.restored_at || ''} |`),
  ].filter((l) => l !== null);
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

module.exports = { CLASS_TABLE, SMALL_SAMPLE, outcome, median, classify, computeDora, renderDoraMarkdown, summarizeRuns, isSimulatedDeployment };
