'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { outcome, classification, infraFailures, median, classify, computeDora, renderDoraMarkdown, summarizeRuns } = require('../../scripts/lib/dora');

const now = new Date('2026-12-31T00:00:00Z');
const dep = (id, sha, started, status, finished, extra = {}) => ({ commit: `p${id}`, source_commit: sha, run_id: id, status, started_at: started, finished_at: finished, ...extra });

// Linha do tempo fixa:
// d1 success 10/12 10:10   (PR aberto 10/12 08:00 -> lead 2h10)
// d2 success 12/12 12:00   (PR aberto 11/12 12:00 -> lead 24h)
// d3 failure 13/12 10:00 rollback (deploy começou 09:55; Argo Rollouts restaurou 09:58)
// d4 failure 13/12 10:30   (mesmo incidente, sem restored_at)
// d5 success 13/12 11:00   (correção: 65 min desde o início do primeiro deploy com falha)
// d6 sem desfecho medido (ignorado)
// d0 success fora da janela de 30 dias
const deploys = [
  dep(1, 'a1', '2026-12-10T10:00:00Z', 'success', '2026-12-10T10:10:00Z'),
  dep(2, 'b2', '2026-12-12T11:50:00Z', 'success', '2026-12-12T12:00:00Z'),
  dep(3, 'c3', '2026-12-13T09:55:00Z', 'rollback', '2026-12-13T10:00:00Z', { aborted_at: '2026-12-13T09:57:00.000Z', restored_at: '2026-12-13T09:58:00.000Z' }),
  dep(4, 'c3', '2026-12-13T10:25:00Z', 'failure', '2026-12-13T10:30:00Z'),
  dep(5, 'e5', '2026-12-13T10:55:00Z', 'success', '2026-12-13T11:00:00Z'),
  dep(6, 'f6', '2026-12-14T10:00:00Z', null, null),
  dep(0, 'z0', '2026-10-01T10:00:00Z', 'success', '2026-10-01T10:00:00Z'),
];
const firstCommitBySha = { a1: '2026-12-10T08:00:00Z', b2: '2026-12-11T12:00:00Z', z0: '2026-09-30T10:00:00Z' };

test('outcome: success, rollback e failure; sem desfecho = null', () => {
  assert.equal(outcome(deploys[0]).state, 'success');
  assert.deepEqual(
    (({ state, rollback }) => ({ state, rollback }))(outcome(deploys[2])),
    { state: 'failure', rollback: true },
  );
  assert.equal(outcome(deploys[3]).state, 'failure');
  assert.equal(outcome(deploys[3]).rollback, false);
  assert.equal(outcome(deploys[5]), null);
});

test('as quatro métricas com dados fixos', () => {
  const d = computeDora({ deploys, firstCommitBySha, now, windowDays: 30 });
  assert.deepEqual(d.totals, { deployments: 5, success: 3, failure: 2, rollback: 1, inconsistent: 0, open_incident: null });
  // frequência: 3 sucessos em 30 dias
  assert.equal(d.metrics.deployment_frequency.per_day, 0.1);
  assert.equal(d.metrics.deployment_frequency.per_week, 0.7);
  // lead time: mediana de [2.1667h, 24h] = 13.08h (e5 não tem PR)
  assert.equal(d.metrics.lead_time_for_changes.samples, 2);
  assert.equal(d.metrics.lead_time_for_changes.median_hours, 13.08);
  // taxa de falha: 2 / 5
  assert.equal(d.metrics.change_failure_rate.ratio, 0.4);
  assert.equal(d.metrics.change_failure_rate.percent, 40);
  assert.equal(d.metrics.deployment_frequency.observed_days, 30);
  // restauração (DORA): início do deploy d3 (09:55) -> rollback concluído (09:58) = 3 min
  assert.equal(d.metrics.time_to_restore.samples, 1);
  assert.equal(d.metrics.time_to_restore.median_minutes, 3);
  assert.equal(d.metrics.time_to_restore.failures_without_restored_at, 1);
  // 5 deploys reais em 30 dias: abaixo de 10 deploys -> amostra pequena no lugar da classe
  assert.equal(d.metrics.time_to_restore.band, 'elite');
  assert.equal(d.metrics.time_to_restore.class, 'amostra pequena (5 deploys em 30 dias)');
  assert.deepEqual(d.sample, { real_deploys: 5, observed_days: 30, small: true, label: 'amostra pequena (5 deploys em 30 dias)', min_days: 14, min_real_deploys: 10 });
  assert.deepEqual(d.restores[0], { failure_id: 'p3', started_at: '2026-12-13T09:55:00Z', restored_at: '2026-12-13T09:58:00.000Z', hours: 0.05 });
  // correção: 09:55 -> próximo success 11:00 = 65 min, um incidente só (d3 + d4)
  assert.equal(d.metrics.time_to_fix.samples, 1);
  assert.equal(d.metrics.time_to_fix.median_minutes, 65);
});

test('frequência divide pelos dias realmente observados (mínimo 1 dia)', () => {
  // só d1 e d2 (sucessos) e "agora" 2 dias depois do primeiro deploy
  const two = computeDora({ deploys: deploys.slice(0, 2), now: new Date('2026-12-12T10:00:00Z'), windowDays: 30 });
  assert.equal(two.metrics.deployment_frequency.observed_days, 2);
  assert.equal(two.metrics.deployment_frequency.per_day, 1);
  assert.equal(two.metrics.deployment_frequency.per_week, 7);
  assert.equal(two.metrics.deployment_frequency.band, 'elite');
  assert.equal(two.metrics.deployment_frequency.class, 'amostra pequena (2 deploys em 2 dias)');
  // 1 hora depois do primeiro deploy: mínimo de 1 dia
  const one = computeDora({ deploys: deploys.slice(0, 1), now: new Date('2026-12-10T11:00:00Z') });
  assert.equal(one.metrics.deployment_frequency.observed_days, 1);
  assert.equal(one.metrics.deployment_frequency.per_day, 1);
});

test('outcome leva aborted_at/restored_at do deploy, ou null', () => {
  const o = outcome(deploys[2]);
  assert.deepEqual([o.aborted_at, o.restored_at], ['2026-12-13T09:57:00.000Z', '2026-12-13T09:58:00.000Z']);
  assert.equal(outcome(deploys[3]).restored_at, null);
});

test('incidente ainda aberto aparece no resumo', () => {
  const d = computeDora({ deploys: deploys.slice(0, 3), firstCommitBySha, now });
  assert.equal(d.totals.open_incident.promotion, 'p3');
  assert.equal(d.metrics.time_to_fix.median_hours, null);
  assert.equal(d.metrics.time_to_restore.samples, 1);
  assert.match(renderDoraMarkdown(d), /Incidente aberto/);
});

test('sem deploys todas as métricas ficam sem dados', () => {
  const d = computeDora({ deploys: [], now });
  assert.equal(d.metrics.change_failure_rate.ratio, null);
  assert.equal(d.metrics.deployment_frequency.class, 'sem dados');
  assert.equal(d.metrics.deployment_frequency.per_day, null);
  assert.match(renderDoraMarkdown(d), /sem dados/);
});

test('median e classify', () => {
  assert.equal(median([]), null);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(classify('deployment_frequency', 2), 'elite');
  assert.equal(classify('deployment_frequency', 0.2), 'alta');
  assert.equal(classify('deployment_frequency', 0.05), 'média');
  assert.equal(classify('deployment_frequency', 0.01), 'baixa');
  assert.equal(classify('lead_time_hours', 2), 'elite');
  assert.equal(classify('lead_time_hours', 48), 'alta');
  assert.equal(classify('lead_time_hours', 24 * 10), 'média');
  assert.equal(classify('lead_time_hours', 24 * 60), 'baixa');
  assert.equal(classify('change_failure_rate', 0.1), 'elite');
  assert.equal(classify('change_failure_rate', 0.2), 'alta');
  assert.equal(classify('change_failure_rate', 0.4), 'média');
  assert.equal(classify('change_failure_rate', 0.5), 'baixa');
  assert.equal(classify('time_to_restore_hours', 0.5), 'elite');
  assert.equal(classify('time_to_restore_hours', 24 * 2), 'média');
  assert.equal(classify('time_to_restore_hours', 24 * 8), 'baixa');
  assert.equal(classify('outra', 1), 'n/a');
});

test('summarizeRuns e markdown com pipeline', () => {
  const runs = [
    { name: 'release', status: 'completed', conclusion: 'success', created_at: '2026-12-20T00:00:00Z', run_started_at: '2026-12-20T00:00:00Z', updated_at: '2026-12-20T00:10:00Z' },
    { name: 'release', status: 'completed', conclusion: 'failure', created_at: '2026-12-21T00:00:00Z', updated_at: '2026-12-21T00:04:00Z' },
    { name: 'pr', status: 'in_progress', created_at: '2026-12-21T00:00:00Z', updated_at: '2026-12-21T00:01:00Z' },
    { name: 'pr', status: 'completed', conclusion: 'success', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:01:00Z' },
  ];
  const s = summarizeRuns(runs, { now });
  assert.deepEqual(s, [{ workflow: 'release', total: 2, success: 1, median_minutes: 7 }]);
  const md = renderDoraMarkdown(computeDora({ deploys, firstCommitBySha, now }), { runs: s });
  assert.match(md, /\| release \| 2 \| 1 \| 7 min \|/);
  assert.match(md, /\(rollback\)/);
  assert.match(md, /Tempo de restauração \(DORA\) \| 3 min/);
  assert.match(md, /Tempo até a correção \| 65 min/);
  assert.match(md, /\| Frequência de deploy \| >= 1\/dia \| >= 1\/semana \| >= 1\/mês \| < 1\/mês \|/);
  assert.match(md, /1 falha\(s\) real\(is\) sem `restored_at`/);
  assert.match(md, /\*\*Amostra pequena \(5 deploys em 30 dias\)\*\*/);
  assert.match(md, /menos de \*\*14 dias observados\*\* OU menos de \*\*10 deploys reais\*\*/);
});

// 12 deploys reais em 20 dias (1 rollback real) + 3 rollbacks de teste (incident: simulados)
function manyDeploys() {
  const out = [];
  for (let i = 0; i < 12; i++) {
    const day = String(10 + i).padStart(2, '0');
    const extra = i === 5 ? { aborted_at: '2026-11-15T10:01:00Z', restored_at: '2026-11-15T10:02:00Z' } : {};
    out.push(dep(100 + i, `r${i}`, `2026-11-${day}T10:00:00Z`, i === 5 ? 'rollback' : 'success', `2026-11-${day}T10:03:00Z`, extra));
  }
  for (let i = 0; i < 3; i++) {
    out.push(dep(200 + i, `s${i}`, `2026-11-2${i}T12:00:00Z`, 'rollback', `2026-11-2${i}T12:01:00Z`, { simulated: true, aborted_at: `2026-11-2${i}T12:00:40Z`, restored_at: `2026-11-2${i}T12:00:50Z` }));
  }
  return out;
}

test('real x simulado: rollbacks de teste (incident) ficam fora da taxa de falha e da classificação', () => {
  const d = computeDora({ deploys: manyDeploys(), now: new Date('2026-11-30T00:00:00Z'), windowDays: 30 });
  assert.deepEqual(d.totals, { deployments: 12, success: 11, failure: 1, rollback: 1, open_incident: null, inconsistent: 0 });
  assert.equal(d.metrics.change_failure_rate.percent, 8.3);
  assert.equal(d.sample.small, false);
  assert.equal(d.metrics.change_failure_rate.class, 'elite');
  assert.deepEqual(d.simulated, { deployments: 3, success: 0, failure: 3, rollback: 3, time_to_restore: { median_hours: 0.014, median_minutes: 0.8, samples: 3 } });
  assert.equal(d.events.filter((e) => e.simulated).length, 3);
  const md = renderDoraMarkdown(d);
  assert.match(md, /Simulados .*: 3 deploys, 3 rollbacks de teste; restauração mediana 0.8 min\./);
  assert.match(md, /\| Taxa de falha em mudanças \| 8.3% \| elite \|/);
  assert.match(md, /failure \(rollback\) · simulado/);
  assert.doesNotMatch(md, /Amostra pequena \(/);
});

test('amostra pequena: < 14 dias OU < 10 deploys reais (simulados não contam)', () => {
  const all = manyDeploys();
  // 12 reais, mas só 10 dias observados
  const curto = computeDora({ deploys: all.slice(0, 10).concat(all.slice(12)), now: new Date('2026-11-20T10:00:00Z') });
  assert.equal(curto.sample.small, true);
  assert.match(curto.sample.label, /^amostra pequena \(\d+ deploys em 10 dias\)$/);
  // 9 reais + 3 simulados em ~19,6 dias: simulados não completam a amostra
  const poucos = computeDora({ deploys: all.slice(0, 9).concat(all.slice(12)), now: new Date('2026-11-30T00:00:00Z') });
  assert.equal(poucos.sample.real_deploys, 9);
  assert.equal(poucos.sample.label, 'amostra pequena (9 deploys em 19 dias)');
  assert.equal(poucos.metrics.lead_time_for_changes.class, 'sem dados');
});

// ------------------------------------------------------------ correção 4: simulados e inconsistentes no DORA
const { applySimulated } = require('../../scripts/lib/dora');
const { applyLimit } = require('../../scripts/lib/dora-source');

test('applySimulated e applyLimit: simulated sai do cálculo; G9 inconsistente conta como falha', () => {
  const qa = dep(10, '38c1e79', '2026-12-19T05:38:08Z', 'success', '2026-12-19T05:40:00Z', { measured_value: 0 });
  const sameCode = dep(11, '38c1e79', '2026-12-19T05:44:12Z', 'success', '2026-12-19T05:46:40Z', { measured_value: 0 });
  const realBad = dep(12, 'r12', '2026-12-19T07:00:00Z', 'success', '2026-12-19T07:05:00Z', { measured_value: 0.29 });
  const all = [...deploys, qa, sameCode, realBad];
  // a marca casa por run e código: a de um incident (run que promoção nenhuma cita) não tira nada
  const marks = new Map([[900, { run_id: 10, source_commit: '38c1e79', note: 'qa-attack' }], [901, { run_id: 999, source_commit: '38c1e79', note: 'qa-attack' }]]);
  const { deploys: kept, excluded } = applySimulated(applyLimit(all, { maxErrorRate: 0.05 }), marks);
  assert.deepEqual(excluded, [{ id: 'p10', sha: '38c1e79', reason: 'simulated (qa-attack)' }]);
  assert.equal(kept.length, all.length - 1);
  const d = computeDora({ deploys: kept, firstCommitBySha, now });
  const e12 = d.events.find((e) => e.id === 'p12');
  assert.deepEqual([e12.state, e12.inconsistent], ['failure', true]);
  assert.equal(d.totals.inconsistent, 1);
  assert.equal(d.totals.failure, 3);
  d.excluded = excluded;
  const md = renderDoraMarkdown(d);
  assert.match(md, /inconsistentes 1/);
  assert.match(md, /Fora do cálculo .*`p10` \(`38c1e79`, simulated \(qa-attack\)\)/);
  assert.match(md, /failure \(inconsistente\)/);
});

test('markdown diz a fonte e o que ficou fora da conta', () => {
  const d = computeDora({ deploys, now });
  d.source = {
    ignored: [{ commit: 'x', reason: 'sem assinatura' }, { commit: 'y', reason: 'assinada pela chave revogada K' }, { commit: 'z', reason: 'assinada pela chave revogada K' }],
    no_outcome: [{ commit: 'abcdef0123', run_id: 6, reason: 'run em andamento' }],
  };
  const md = renderDoraMarkdown(d);
  assert.match(md, /promoções assinadas pela chave do release/);
  assert.match(md, /1 \(sem assinatura\), 2 \(assinada pela chave revogada K\)/);
  assert.match(md, /`abcdef0` \(run 6: run em andamento\)/);
});

test('correção 15: relatório explica cada falha, cada promoção, a infra à parte e os deployments fora da conta', () => {
  const C1 = '1'.repeat(40);
  const C2 = '2'.repeat(40);
  const mk = (commit, extra) => ({ commit, source_commit: 'a'.repeat(40), run_id: 7, started_at: '2026-12-13T09:55:00Z', finished_at: '2026-12-13T10:00:00Z', failures: [], infra: [], ...extra });
  const infra = { run_id: 8, run_attempt: 1, job_id: 5, step: 'Base', reason: 'argocd-redis | não subiu', finished_at: '2026-12-13T10:00:00Z' };
  const list = [
    mk(C1, { status: 'failure', failures: [{ source: 'passo', run_id: 7, run_attempt: 1, step: 'E2E', reason: 'passo em failure' }] }),
    mk(C2, { run_id: 8, status: 'success', infra: [infra], job_attempts: 2 }),
  ];
  const d = computeDora({ deploys: list, now });
  assert.equal(d.metrics.change_failure_rate.percent, 50);
  assert.deepEqual(d.events.map((e) => e.failures.length).sort(), [0, 1]);
  d.classification = classification(list);
  d.infra_failures = infraFailures(list, { now, windowDays: 30 });
  assert.deepEqual([d.infra_failures.count, d.infra_failures.items[0].promotion], [1, C2]);
  assert.equal(infraFailures(list, { now: new Date('2027-03-01T00:00:00Z'), windowDays: 30 }).count, 0);
  d.uncounted_failures = [{ id: 9, environment: 'sandbox', sha: 'a'.repeat(40), run_id: 3, created_at: '2026-12-13T10:00:00Z', reason: 'chave revogada' }];
  const md = renderDoraMarkdown(d);
  assert.match(md, /\| `1111111` \| 7 \| falha de mudança \| .*tentativa 1, passo `E2E`: passo em failure/);
  assert.match(md, /\| `2222222` \| 8 \| sucesso \| /);
  assert.match(md, /## Falhas de pipeline por infra \(fora da taxa de falha\)/);
  assert.match(md, /\| 8 \| 1 \| `2222222` \| `Base` \| argocd-redis \\\| não subiu \|/);
  assert.match(md, /## Deployments em failure fora da conta/);
  assert.match(md, /\| 9 \| sandbox \| `aaaaaaa` \| 3 \| .*chave revogada \|/);
});

test('dora.js: EVENTS_URL/EVENTS_TOKEN no ambiente não trocam a fonte; a base de eventos só com --source events', () => {
  const { spawnSync } = require('node:child_process');
  const script = require.resolve('../../scripts/dora.js');
  const run = (args, env) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
  const padrao = run([], { EVENTS_URL: 'https://eventos.invalid', EVENTS_TOKEN: 'x' });
  assert.equal(padrao.status, 1);
  assert.match(padrao.stderr, /GITHUB_REPOSITORY ausente/); // foi para as promoções assinadas, não para a base
  const semVars = run(['--source', 'events'], {});
  assert.equal(semVars.status, 1);
  assert.match(semVars.stderr, /--source events precisa de EVENTS_URL e EVENTS_TOKEN/);
});
