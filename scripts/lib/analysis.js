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
 *
 * Correção 6: `app-divergence` sai em UNIDADES DA TOLERÂNCIA,
 * (app − loadgen) / max(abs, rel × loadgen) (padrão abs 0.05, rel 0.25, de
 * policy/data/g9.json); fora de [-1, 1] reprova. Aqui a divergência em fração
 * (p.p.) é reconstruída com o erro do loadgen da medição par: divergence =
 * ratio × tolerância (aproximado: as duas consultas rodam quase no mesmo instante).
 */

const ERROR_RATE_LIMIT = 0.05;
const DIVERGENCE_METRIC = 'app-divergence';
const DIVERGENCE_DEFAULTS = { abs: 0.05, rel: 0.25 };
const toleranceOf = (lg, { abs, rel } = DIVERGENCE_DEFAULTS) => Math.max(abs, rel * lg);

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
function pairsOf(step, stepIndex, divergence = DIVERGENCE_DEFAULTS) {
  const lg = (step.metrics['error-rate'] || { values: [] }).values;
  const dv = (step.metrics[DIVERGENCE_METRIC] || { values: [] }).values;
  const n = Math.max(lg.length, dv.length);
  const out = [];
  for (let i = 0; i < n; i++) {
    const loadgen = first(lg[i]);
    const ratio = first(dv[i]);
    const tolerance = loadgen !== null ? round4(toleranceOf(loadgen, divergence)) : null;
    const d = loadgen !== null && ratio !== null ? round4(ratio * toleranceOf(loadgen, divergence)) : null;
    const app = d !== null ? round4(loadgen + d) : null;
    out.push({ step: stepIndex + 1, measurement: i + 1, loadgen, app, divergence: d, tolerance, ratio: ratio === null ? null : round4(ratio) });
  }
  return out;
}

/** Linha de log: "passo 1 #1: loadgen 48.20% | app 47.90% | divergência -0.30 p.p. (tolerância 12.05 p.p., -0.02x)" */
function pairLine(p) {
  const dv = p.divergence === null || p.divergence === undefined ? 'sem dados' : `${(p.divergence * 100).toFixed(2)} p.p.`;
  const tol = typeof p.tolerance === 'number' ? ` (tolerância ${(p.tolerance * 100).toFixed(2)} p.p.${typeof p.ratio === 'number' ? `, ${p.ratio.toFixed(2)}x` : ''})` : '';
  return `passo ${p.step} #${p.measurement}: loadgen ${pct(p.loadgen)} | app ${pct(p.app)} | divergência ${dv}${tol}`;
}

function summarizeAnalysisRuns(runs, { outcome, limit = ERROR_RATE_LIMIT, divergence = DIVERGENCE_DEFAULTS } = {}) {
  const sorted = [...runs].sort(
    (a, b) => Date.parse(a.metadata.creationTimestamp) - Date.parse(b.metadata.creationTimestamp),
  );
  let maxErrorRate = null;
  let maxRatio = null;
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
          if (maxRatio === null || Math.abs(n) > Math.abs(maxRatio)) maxRatio = n;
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
  const pairs = steps.flatMap((st, i) => pairsOf(st, i, divergence));
  // maior divergência em fração (com sinal), a do par com maior |ratio|
  const worst = pairs.filter((p) => typeof p.ratio === 'number').reduce((a, b) => (!a || Math.abs(b.ratio) > Math.abs(a.ratio) ? b : a), null);
  const maxDivergence = worst ? worst.divergence : null;

  const status = outcome === 'success' ? 'pass' : 'fail';
  // momento do fato: a primeira AnalysisRun que falhou (completedAt; sem ele, a última medição dela)
  const failedRun = sorted.find((r) => ['Failed', 'Error'].includes(r.status && r.status.phase));
  const failedAt = status === 'fail' && failedRun ? failedAtOf(failedRun) : null;
  if (status === 'fail' && errors.length === 0) errors.push('canary abortado (sem métrica com falha registrada)');
  const dvText = maxRatio === null ? '' : `, divergência app x loadgen máx. ${maxDivergence === null ? 'sem par' : `${(maxDivergence * 100).toFixed(2)} p.p.`} (${maxRatio.toFixed(2)}x a tolerância)`;
  return {
    status,
    value: maxErrorRate === null ? null : round4(maxErrorRate),
    max_divergence: maxDivergence === null ? null : round4(maxDivergence),
    max_divergence_ratio: maxRatio === null ? null : round4(maxRatio),
    display: `erro máx. ${pct(maxErrorRate)} visto pelo loadgen (limite ${limit * 100}%)${dvText}, ${healthzFailures} falha(s) de /healthz, ${steps.length} análise(s)${status === 'fail' ? ', ROLLBACK' : ''}`,
    errors,
    steps,
    pairs,
    side_by_side: pairs.map(pairLine),
    failed_at: failedAt,
  };
}

function failedAtOf(run) {
  const st = run.status || {};
  const candidates = [st.completedAt];
  for (const m of st.metricResults || []) {
    if (m.phase !== 'Failed' && m.phase !== 'Error') continue;
    for (const x of m.measurements || []) candidates.push(x.finishedAt || x.startedAt);
  }
  const times = candidates.map((v) => Date.parse(v || '')).filter(Number.isFinite);
  if (!times.length) return null;
  // completedAt quando existe; senão a medição mais recente que falhou
  const t = Number.isFinite(Date.parse(st.completedAt || '')) ? Date.parse(st.completedAt) : Math.max(...times);
  return new Date(t).toISOString();
}

module.exports = { summarizeAnalysisRuns, numbers, pairsOf, pairLine, toleranceOf, ERROR_RATE_LIMIT, DIVERGENCE_METRIC, DIVERGENCE_DEFAULTS };
