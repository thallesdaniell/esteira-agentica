'use strict';

/**
 * Cálculo das quatro métricas DORA a partir de dados já coletados
 * (puro: sem rede, testado com dados fixos em test/scripts/dora.test.js).
 *
 * deploys: um por promoção assinada (lib/dora-source.js readSource):
 *   [{ commit, source_commit, run_id, status: success|rollback|failure|null, started_at,
 *      finished_at, aborted_at, restored_at, inconsistent?, simulated?, failures, infra, passed }]
 * firstCommitBySha: { [source_commit]: ISO date do primeiro commit do PR que gerou o deploy }
 *
 * aborted_at/restored_at são os horários do Argo Rollouts (abort da análise e fim do
 * rollback, ver scripts/lib/rollback.js). restored_at alimenta o tempo de restauração (DORA).
 */

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const shared = require('../../events/src/lib/dora.js');
const { SMALL_SAMPLE } = shared;

/** Desfecho de um deploy para o cálculo; null = sem desfecho medido (fora da conta). */
function outcome(deploy) {
  if (!deploy.status) return null;
  // inconsistente (medição da fonte, lib/dora-source.js: G9 "passou" com a medição acima do limite): conta como falha
  const inconsistent = deploy.inconsistent === true;
  return {
    id: deploy.commit,
    sha: deploy.source_commit,
    run_id: deploy.run_id,
    deployment_id: deploy.deployment_id ?? null,
    state: deploy.status === 'success' && !inconsistent ? 'success' : 'failure',
    inconsistent,
    rollback: deploy.status === 'rollback',
    failures: deploy.failures || [],
    at: deploy.finished_at,
    started_at: deploy.started_at,
    aborted_at: deploy.aborted_at || null,
    restored_at: deploy.restored_at || null,
    simulated: deploy.simulated === true,
  };
}

/**
 * Tira do cálculo as promoções marcadas como teste (ex.: ataque do QA) e as devolve em
 * `excluded`. marks: Map deployment_id -> { run_id, source_commit, note } (lib/dora-source.js
 * parseMarks); casa pelo run e pelo código que a promoção assinada cita.
 */
function applySimulated(deploys, marks) {
  const markOf = (d) => [...marks.values()].find((m) => m.run_id === d.run_id && m.source_commit === d.source_commit);
  const excluded = deploys.filter(markOf).map((d) => ({ id: d.commit, sha: d.source_commit, reason: `simulated (${markOf(d).note})` }));
  return { deploys: deploys.filter((d) => !markOf(d)), excluded };
}

const RESULT = { success: 'sucesso', failure: 'falha de mudança', none: 'fora da conta' };

/** Cada promoção com o desfecho e o porquê (run, tentativa e passo). */
function classification(deploys) {
  return deploys.map((d) => {
    const o = outcome(d);
    const result = o ? o.state : 'none';
    const p = d.passed;
    const why = {
      success: [{ run_id: d.run_id, run_attempt: p && p.run_attempt, step: p && p.step, reason: 'verde' }],
      failure: o && o.failures,
      none: [{ run_id: d.run_id, run_attempt: null, step: null, reason: d.reason }],
    }[result];
    return { promotion: d.commit, source_commit: d.source_commit, run_id: d.run_id, result, why, infra_attempts: (d.infra || []).map((x) => x.run_attempt) };
  });
}

/** Tentativas do job deploy que pararam antes de a imagem nova ser aplicada: fora da taxa de falha. */
function infraFailures(deploys, { now = new Date(), windowDays = 30 } = {}) {
  const since = now.getTime() - windowDays * DAY;
  const items = deploys.flatMap((d) => (d.infra || []).map((x) => ({ promotion: d.commit, ...x }))).filter((x) => Date.parse(x.finished_at) >= since);
  return { count: items.length, items };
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
function computeDora({ deploys, firstCommitBySha = {}, now = new Date(), windowDays = 30 }) {
  const outcomes = deploys
    .map(outcome)
    .filter(Boolean)
    .map((e) => {
      const first = firstCommitBySha[e.sha];
      const lead = e.state === 'success' && first ? (Date.parse(e.at) - Date.parse(first)) / 1000 : null;
      return { ...e, lead_time_s: lead !== null && lead >= 0 ? lead : null };
    });
  const d = shared.computeDoraFromOutcomes(outcomes, { now, windowDays });
  // inconsistente (medição da fonte, G9 "passou" acima do limite): já conta como falha; aqui só o total
  d.totals.inconsistent = d.events.filter((e) => !e.simulated && e.inconsistent).length;
  const open = d.totals.open_incident;
  if (open) d.totals.open_incident = { since: open.since, promotion: open.deployment_id };
  return d;
}

function fmt(v, suffix = '') {
  return v === null || v === undefined ? 'sem dados' : `${v}${suffix}`;
}

/** O que ficou fora da conta por não ter assinatura aceita ou desfecho medido. */
function sourceLines({ ignored = [], no_outcome: noOutcome = [] }) {
  const byReason = new Map();
  for (const x of ignored) byReason.set(x.reason, (byReason.get(x.reason) || 0) + 1);
  return [
    ignored.length ? `Commits de \`env/sandbox\` fora do cálculo, sem assinatura da chave atual do release: ${[...byReason].map(([r, n]) => `${n} (${r})`).join(', ')}.` : '',
    noOutcome.length ? `Promoções sem desfecho medido, fora do cálculo: ${noOutcome.map((x) => `\`${x.commit.slice(0, 7)}\` (run ${x.run_id}: ${x.reason})`).join(', ')}.` : '',
  ];
}

/** texto numa célula de tabela markdown */
const cell = (v) => String(v ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ');

const whyText = (w, runId) => `${w.run_id !== runId ? `run ${w.run_id}, ` : ''}${w.run_attempt ? `tentativa ${w.run_attempt}, ` : ''}${w.step ? `passo \`${w.step}\`: ` : ''}${w.reason}`;

/** Correção 15: por que cada promoção conta como conta, a infra à parte e o que ficou fora. */
function explainLines({ classification: list, infra_failures: infra, uncounted_failures: out }) {
  const lines = [];
  if (list) {
    lines.push('', '## Classificação das promoções', '', '| Promoção | Run | Resultado | Por quê |', '|---|---|---|---|');
    for (const c of list) {
      const extra = c.infra_attempts.length ? [`tentativa(s) ${c.infra_attempts.join(', ')}: infra, ver abaixo`] : [];
      lines.push(`| \`${c.promotion.slice(0, 7)}\` | ${c.run_id} | ${RESULT[c.result]} | ${cell([...c.why.map((w) => whyText(w, c.run_id)), ...extra].join('; '))} |`);
    }
  }
  if (infra) {
    lines.push('', '## Falhas de pipeline por infra (fora da taxa de falha)', '', `Tentativas do job deploy que falharam **antes** de a imagem nova ser aplicada no cluster (\`policy/data/dora-steps.json\`): ${infra.count}.`);
    if (infra.count) lines.push('', '| Run | Tentativa | Promoção | Passo | Motivo |', '|---|---|---|---|---|', ...infra.items.map((x) => `| ${x.run_id} | ${x.run_attempt} | \`${x.promotion.slice(0, 7)}\` | \`${cell(x.step)}\` | ${cell(x.reason)} |`));
  }
  if (out) {
    lines.push('', '## Deployments em failure fora da conta', '', `GitHub Deployments em failure na janela sem falha correspondente numa promoção assinada: ${out.length}. Só exibição: não mudam nenhum número.`);
    if (out.length) lines.push('', '| Deployment | Environment | Commit | Run | Criado em | Motivo |', '|---|---|---|---|---|---|', ...out.map((x) => `| ${x.id} | ${cell(x.environment)} | \`${x.sha.slice(0, 7)}\` | ${x.run_id || ''} | ${x.created_at} | ${cell(x.reason)} |`));
  }
  return lines;
}

function plural(n, um, varios) {
  return `${n} ${n === 1 ? um : varios}`;
}

/** Linha "simulados: ..." (falhas injetadas de propósito; fora das métricas). */
function simulatedLine(sim) {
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
    ...(d.source === 'events'
      ? ['> Fonte: base de eventos (`deploy.started`/`deploy.rollback`/`deploy.finished`, docs/events.md; rollback = failure). Não edite à mão.']
      : [
          '> Fonte: promoções assinadas pela chave do release em `env/sandbox` (uma por deploy), os passos do job deploy e o',
          '> artefato do run que cada uma cita. A API de Deployments não entra na conta: só exibição. Não edite à mão.',
        ]),
    '',
    sample.small
      ? `**${sample.label[0].toUpperCase()}${sample.label.slice(1)}**: com menos de ${rule.min_days} dias observados ou menos de ${rule.min_real_deploys} deploys reais a classificação não é mostrada ([regra](#amostra-pequena)).`
      : '',
    sample.small ? '' : null,
    '| Métrica | Valor (real) | Classe | Como é calculada |',
    '|---|---|---|---|',
    `| Frequência de deploy | ${fmt(m.deployment_frequency.per_day, '/dia')} · ${fmt(m.deployment_frequency.per_week, '/semana')} | ${m.deployment_frequency.class} | deploys reais com sucesso ÷ dias observados (${fmt(m.deployment_frequency.observed_days, ' dia(s)')}: do primeiro deploy real até agora, mín. 1, máx. ${d.window_days}) |`,
    `| Lead time para mudanças | ${fmt(m.lead_time_for_changes.median_hours, ' h')} (mediana de ${m.lead_time_for_changes.samples}) | ${m.lead_time_for_changes.class} | primeiro commit do PR → deploy success |`,
    `| Taxa de falha em mudanças | ${fmt(m.change_failure_rate.percent, '%')} | ${m.change_failure_rate.class} | promoções com falha a partir da aplicação da imagem nova (passo do job deploy, canary abortado ou rollback), em qualquer tentativa ÷ total de promoções com desfecho |`,
    `| Tempo de restauração (DORA) | ${fmt(m.time_to_restore.median_minutes, ' min')} (mediana de ${m.time_to_restore.samples}) | ${m.time_to_restore.class} | início do deploy real com falha → rollback concluído (\`restored_at\`, registrado pelo Argo Rollouts) |`,
    `| Tempo até a correção | ${fmt(m.time_to_fix.median_minutes, ' min')} (mediana de ${m.time_to_fix.samples}) | não classificado | início do deploy real com falha → próximo deploy success |`,
    '',
    `Deploys reais na janela: ${d.totals.deployments} (success ${d.totals.success}, failure ${d.totals.failure}, dos quais rollback ${d.totals.rollback} e inconsistentes ${d.totals.inconsistent || 0}).`,
    d.simulated && d.simulated.deployments ? simulatedLine(d.simulated) : '',
    d.totals.inconsistent ? 'Inconsistente = o G9 diz que passou, mas a taxa de erro medida (artefato do run) passou do limite: conta como falha.' : '',
    d.excluded && d.excluded.length
      ? `Fora do cálculo (deploys de teste, \`policy/data/dora-simulated.json\`): ${d.excluded.map((x) => `\`${String(x.id).slice(0, 7)}\` (\`${String(x.sha).slice(0, 7)}\`, ${x.reason})`).join(', ')}.`
      : '',
    ...(d.source ? sourceLines(d.source) : []),
    m.time_to_restore.failures_without_restored_at
      ? `${m.time_to_restore.failures_without_restored_at} falha(s) real(is) sem \`restored_at\` (registradas antes da medição pelo Argo Rollouts, ou sem rollback confirmado) ficam fora do tempo de restauração.`
      : '',
    d.totals.open_incident ? `**Incidente aberto** desde ${d.totals.open_incident.since} (${d.totals.open_incident.promotion ? `promoção \`${d.totals.open_incident.promotion.slice(0, 7)}\`` : d.totals.open_incident.deployment_id}): falta um deploy success para fechar o tempo até a correção.` : 'Nenhum incidente aberto.',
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
    'O `incident` do e2e (falha injetada, `FAULT_RATE`) não é promoção assinada e não entra na conta; os testes',
    'do QA saem por `policy/data/dora-simulated.json`. Na base de eventos (docs/events.md) os dois são gravados com',
    '`simulated: true` e ficam fora das quatro métricas. Provam que o rollback funciona; não são falha de mudança.',
    '',
    '## Deploys',
    '',
    '| Início | Fim | Promoção | Commit | Desfecho | Restaurado em |',
    '|---|---|---|---|---|---|',
    ...[...d.events]
      .reverse()
      .map((e) => `| ${e.started_at || ''} | ${e.at} | \`${String(e.id).slice(0, 7)}\` | \`${String(e.sha).slice(0, 7)}\` | ${e.state}${e.rollback ? ' (rollback)' : ''}${e.inconsistent ? ' (inconsistente)' : ''}${e.simulated ? ' · simulado' : ''} | ${e.restored_at || ''} |`),
    ...explainLines(d),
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

module.exports = { CLASS_TABLE, SMALL_SAMPLE, outcome, classification, infraFailures, applySimulated, median, classify, computeDora, renderDoraMarkdown, summarizeRuns };
