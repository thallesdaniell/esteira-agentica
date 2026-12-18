'use strict';

const { errorSignature } = require('./signature');

const SCHEMA_VERSION = '1.1'; // 1.1: context.source_commit e context.deploy_commit
const SEVERITY = { pass: 0, skip: 0, warn: 1, fail: 2, error: 3 };
const ICON = { pass: '✅', warn: '⚠️', fail: '❌', error: '🛑', skip: '⏭️' };

/** Junta o resultado de vários passos de um gate (o pior status vence). */
function combineSteps(results) {
  if (results.length === 0) return { status: 'skip', value: null, display: 'sem passos', errors: [] };
  if (results.length === 1) return { display: describe(results[0]), ...results[0] };
  let status = 'pass';
  let value = 0;
  let numeric = true;
  const errors = [];
  const parts = [];
  for (const r of results) {
    if (SEVERITY[r.status] > SEVERITY[status]) status = r.status;
    if (typeof r.value === 'number') value += r.value;
    else numeric = false;
    errors.push(...(r.errors || []));
    parts.push(`${r.label ? r.label + ': ' : ''}${describe(r)}`);
  }
  return { status, value: numeric ? value : null, display: parts.join('; '), errors };
}

function describe(r) {
  if (r.display) return r.display;
  if (r.status === 'error') return 'ferramenta falhou';
  return `${r.value} problema(s)`;
}

/**
 * Monta o JSON padronizado de um gate (schema documentado em
 * docs/evidence-schema.md). ctx vem do ambiente do workflow.
 */
function buildReport({ id, gate, result, ctx, startedAt, finishedAt, toolVersion, logFile }) {
  const status = !gate.blocking && result.status === 'fail' ? 'warn' : result.status;
  const errors = (result.errors || []).slice(0, 50);
  return {
    schema_version: SCHEMA_VERSION,
    gate: id,
    name: gate.name,
    stage: ctx.stage || gate.stage,
    blocking: gate.blocking,
    status,
    criterion: gate.criterion,
    measured: {
      value: result.value === undefined ? null : result.value,
      unit: gate.unit || null,
      display: result.display || describe(result),
    },
    tool: { name: gate.tool, version: toolVersion || null },
    errors,
    error_signature: status === 'pass' || status === 'skip' ? null : errorSignature(errors.length ? errors : [`${id} ${status}`]),
    log_url: ctx.logUrl || null,
    log_file: logFile || null,
    context: {
      repository: ctx.repository || null,
      commit: ctx.commit || null,
      source_commit: ctx.sourceCommit || ctx.commit || null,
      deploy_commit: ctx.deployCommit || null,
      pr: ctx.pr || null,
      ref: ctx.ref || null,
      workflow: ctx.workflow || null,
      run_id: ctx.runId || null,
      run_attempt: ctx.runAttempt || null,
      image: ctx.image || null,
    },
    started_at: startedAt,
    finished_at: finishedAt,
    duration_ms: Date.parse(finishedAt) - Date.parse(startedAt),
  };
}

/** Lista de gates bloqueantes que impedem seguir (fail ou error). */
function blockingFailures(reports) {
  return reports.filter((r) => r.blocking && (r.status === 'fail' || r.status === 'error'));
}

function sortReports(reports) {
  const order = (g) => (g.startsWith('G') ? 0 : 1) * 100 + Number(g.slice(1));
  return [...reports].sort((a, b) => order(a.gate) - order(b.gate));
}

/** Markdown usado no job summary e no comentário do PR. */
function renderMarkdown(reports, { title = 'Gates determinísticos', runUrl } = {}) {
  const sorted = sortReports(reports);
  const blocked = blockingFailures(sorted);
  const header = blocked.length
    ? `### ${ICON.fail} ${title}: BLOQUEADO (${blocked.map((r) => r.gate).join(', ')})`
    : `### ${ICON.pass} ${title}: liberado`;
  const rows = sorted.map((r) => {
    const kind = r.blocking ? 'bloqueia' : 'avisa';
    const log = r.log_url ? `[log](${r.log_url})` : '';
    return `| ${ICON[r.status] || ''} ${r.gate} | ${r.name} | ${kind} | ${r.status} | ${escapeCell(r.criterion)} | ${escapeCell(r.measured.display)} | ${log} |`;
  });
  const details = sorted
    .filter((r) => r.errors.length && r.status !== 'pass')
    .map((r) => {
      const lines = r.errors.slice(0, 10).map((e) => `- \`${e.replace(/`/g, "'")}\``);
      const more = r.errors.length > 10 ? [`- … mais ${r.errors.length - 10}`] : [];
      return `<details><summary>${r.gate} ${r.name}: ${r.errors.length} achado(s), assinatura <code>${r.error_signature}</code></summary>\n\n${[...lines, ...more].join('\n')}\n\n</details>`;
    });
  return [
    header,
    '',
    '| Gate | Nome | Tipo | Status | Critério | Medido | Evidência |',
    '|---|---|---|---|---|---|---|',
    ...rows,
    '',
    ...details,
    '',
    runUrl ? `JSON completo de cada gate no artifact \`gates-report\` do [run](${runUrl}).` : '',
  ].join('\n');
}

function escapeCell(s) {
  return String(s === null || s === undefined ? '' : s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

module.exports = { SCHEMA_VERSION, combineSteps, buildReport, blockingFailures, renderMarkdown, sortReports };
