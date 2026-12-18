'use strict';

/**
 * Converte AnalysisRuns do Argo Rollouts (kubectl get analysisrun -o json)
 * no resultado do gate G9. Puro, testado com dados fixos.
 */

const ERROR_RATE_LIMIT = 0.05;

function numbers(value) {
  if (value === undefined || value === null) return [];
  return String(value)
    .match(/-?\d+(?:\.\d+)?(?:e-?\d+)?|NaN/gi)
    ?.map(Number)
    .filter((n) => Number.isFinite(n)) || [];
}

function summarizeAnalysisRuns(runs, { outcome, limit = ERROR_RATE_LIMIT } = {}) {
  const sorted = [...runs].sort(
    (a, b) => Date.parse(a.metadata.creationTimestamp) - Date.parse(b.metadata.creationTimestamp),
  );
  let maxErrorRate = null;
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
      if (m.name === 'healthz') {
        healthzFailures += (m.measurements || []).filter((x) => x.phase !== 'Successful').length;
      }
      if (m.phase === 'Failed' || m.phase === 'Error') {
        errors.push(`passo ${i + 1}: métrica ${m.name} ${m.phase.toLowerCase()} ${m.message || ''}`.trim());
      }
    }
    return step;
  });

  const status = outcome === 'success' ? 'pass' : 'fail';
  // momento do fato: a primeira AnalysisRun que falhou (completedAt; sem ele, a última medição dela)
  const failedRun = sorted.find((r) => ['Failed', 'Error'].includes(r.status && r.status.phase));
  const failedAt = status === 'fail' && failedRun ? failedAtOf(failedRun) : null;
  if (status === 'fail' && errors.length === 0) errors.push('canary abortado (sem métrica com falha registrada)');
  const pct = maxErrorRate === null ? 'sem dados' : `${(maxErrorRate * 100).toFixed(2)}%`;
  return {
    status,
    value: maxErrorRate === null ? null : Number(maxErrorRate.toFixed(4)),
    display: `erro máx. ${pct} (limite ${limit * 100}%), ${healthzFailures} falha(s) de /healthz, ${steps.length} análise(s)${status === 'fail' ? ', ROLLBACK' : ''}`,
    errors,
    steps,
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

module.exports = { summarizeAnalysisRuns, numbers, ERROR_RATE_LIMIT };
