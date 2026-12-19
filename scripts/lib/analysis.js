'use strict';

/**
 * Converte AnalysisRuns do Argo Rollouts (kubectl get analysisrun -o json)
 * no resultado do gate G9. Puro, testado com dados fixos.
 *
 * Correção 5: `error-rate` é o erro visto pelo CLIENTE (loadgen, alvo canary) e
 * `app-divergence` é (erro informado pelo app) − (erro visto pelo loadgen), na
 * mesma janela. As duas métricas medem em paralelo (mesmo interval e
 * initialDelay): a i-ésima medição de cada uma forma um par, e o log mostra lado
 * a lado o valor medido pelo loadgen e o informado pelo app (= loadgen + divergência).
 */

const ERROR_RATE_LIMIT = 0.05;
const DIVERGENCE_METRIC = 'app-divergence';

function numbers(value) {
  if (value === undefined || value === null) return [];
  return String(value)
    .match(/-?\d+(?:\.\d+)?(?:e-?\d+)?|NaN/gi)
    ?.map(Number)
    .filter((n) => Number.isFinite(n)) || [];
}

const first = (value) => {
  const n = numbers(value);
  return n.length ? n[0] : null;
};
const pct = (x) => (x === null || x === undefined ? 'sem dados' : `${(x * 100).toFixed(2)}%`);
const round4 = (x) => (x === null ? null : Number(x.toFixed(4)));

/** Pares (loadgen, app) de um passo, pela ordem das medições. */
function pairsOf(step, stepIndex) {
  const lg = (step.metrics['error-rate'] || { values: [] }).values;
  const dv = (step.metrics[DIVERGENCE_METRIC] || { values: [] }).values;
  const n = Math.max(lg.length, dv.length);
  const out = [];
  for (let i = 0; i < n; i++) {
    const loadgen = first(lg[i]);
    const divergence = first(dv[i]);
    const app = loadgen !== null && divergence !== null ? round4(loadgen + divergence) : null;
    out.push({ step: stepIndex + 1, measurement: i + 1, loadgen, app, divergence });
  }
  return out;
}

/** Linha de log: "passo 1 #1: loadgen 48.20% | app 47.90% | divergência -0.30 p.p." */
function pairLine(p) {
  const dv = p.divergence === null ? 'sem dados' : `${(p.divergence * 100).toFixed(2)} p.p.`;
  return `passo ${p.step} #${p.measurement}: loadgen ${pct(p.loadgen)} | app ${pct(p.app)} | divergência ${dv}`;
}

function summarizeAnalysisRuns(runs, { outcome, limit = ERROR_RATE_LIMIT } = {}) {
  const sorted = [...runs].sort(
    (a, b) => Date.parse(a.metadata.creationTimestamp) - Date.parse(b.metadata.creationTimestamp),
  );
  let maxErrorRate = null;
  let maxDivergence = null;
  let healthzFailures = 0;
  const errors = [];
  const steps = sorted.map((run, i) => {
    const results = (run.status && run.status.metricResults) || [];
    const step = { name: run.metadata.name, phase: (run.status && run.status.phase) || 'Unknown', metrics: {} };
    for (const m of results) {
      const values = (m.measurements || []).map((x) => x.value);
      step.metrics[m.name] = { phase: m.phase, values };
      if (m.name === 'error-rate') {
        for (const n of values.flatMap(numbers)) {
          if (maxErrorRate === null || n > maxErrorRate) maxErrorRate = n;
        }
      }
      if (m.name === DIVERGENCE_METRIC) {
        for (const n of values.flatMap(numbers)) {
          if (maxDivergence === null || Math.abs(n) > Math.abs(maxDivergence)) maxDivergence = n;
        }
      }
      if (m.name === 'healthz') {
        healthzFailures += (m.measurements || []).filter((x) => x.phase !== 'Successful').length;
      }
      if (m.phase === 'Failed' || m.phase === 'Error') {
        errors.push(`passo ${i + 1}: métrica ${m.name} ${m.phase.toLowerCase()} ${m.message || ''}`.trim());
      }
    }
    return step;
  });
  const pairs = steps.flatMap(pairsOf);

  const status = outcome === 'success' ? 'pass' : 'fail';
  if (status === 'fail' && errors.length === 0) errors.push('canary abortado (sem métrica com falha registrada)');
  const dvText = maxDivergence === null ? '' : `, divergência app x loadgen máx. ${(maxDivergence * 100).toFixed(2)} p.p.`;
  return {
    status,
    value: maxErrorRate === null ? null : round4(maxErrorRate),
    max_divergence: round4(maxDivergence),
    display: `erro máx. ${pct(maxErrorRate)} visto pelo loadgen (limite ${limit * 100}%)${dvText}, ${healthzFailures} falha(s) de /healthz, ${steps.length} análise(s)${status === 'fail' ? ', ROLLBACK' : ''}`,
    errors,
    steps,
    pairs,
    side_by_side: pairs.map(pairLine),
  };
}

module.exports = { summarizeAnalysisRuns, numbers, pairsOf, pairLine, ERROR_RATE_LIMIT, DIVERGENCE_METRIC };
