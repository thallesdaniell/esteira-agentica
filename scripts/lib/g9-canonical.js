'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Valores canônicos do G9 (policy/data/g9.json): a mesma fonte alimenta a
 * política OPA do G7 (conftest --data policy/data) e a tabela do G9 em
 * docs/gates.md, gerada aqui. `checkDocs` é a checagem de divergência que o G7
 * roda (e o teste test/scripts/g9-canonical.test.js também).
 */

const DATA_FILE = 'policy/data/g9.json';
const DOCS_FILE = 'docs/gates.md';
const START = '<!-- g9-canonical:start (gerado por scripts/g9-table.js a partir de policy/data/g9.json; não edite à mão) -->';
const END = '<!-- g9-canonical:end -->';

function loadCanonical(root = process.cwd()) {
  return JSON.parse(fs.readFileSync(path.join(root, DATA_FILE), 'utf8')).g9;
}

/** Coerência interna do arquivo canônico (um número e a condição que o usa não podem divergir). */
function validateCanonical(g9) {
  const errors = [];
  const metrics = (g9 && g9.analysis_template && g9.analysis_template.metrics) || {};
  const er = metrics['error-rate'];
  if (!er) errors.push('métrica error-rate ausente');
  else if (er.successCondition !== `result[0] <= ${er.max_error_rate}`) {
    errors.push(`error-rate: successCondition "${er.successCondition}" não corresponde a max_error_rate ${er.max_error_rate}`);
  }
  if (!metrics.healthz) errors.push('métrica healthz ausente');
  for (const [name, m] of Object.entries(metrics)) {
    if (!Number.isInteger(m.min_count) || m.min_count < 3) errors.push(`${name}: min_count ${m.min_count} (mínimo 3)`);
    if (m.failureLimit !== 0) errors.push(`${name}: failureLimit ${m.failureLimit} (precisa ser 0)`);
  }
  const w = (g9 && g9.rollout && g9.rollout.analysis_weights) || [];
  if (w.length === 0 || w[w.length - 1] !== 100) errors.push(`rollout.analysis_weights ${JSON.stringify(w)} precisa terminar em 100`);
  const allowed = (g9 && g9.fault_rate && g9.fault_rate.allowed) || [];
  if (JSON.stringify(allowed) !== '["0"]') errors.push(`fault_rate.allowed ${JSON.stringify(allowed)} (só "0" é permitido na main)`);
  return errors;
}

const pct = (x) => `${Math.round(x * 10000) / 100}%`;
const code = (s) => '`' + String(s).replace(/\|/g, '\\|') + '`';

function renderTable(g9) {
  const t = g9.analysis_template;
  const er = t.metrics['error-rate'];
  const hz = t.metrics.healthz;
  const steps = g9.rollout.analysis_weights.map((w) => `${w}%`).join(', ');
  const rows = [
    ['Critério do G9', `taxa de erro 5xx do canary <= ${pct(er.max_error_rate)} **e** \`/healthz\` = \`ok\`, em cada análise`],
    ['AnalysisTemplate', code(t.name)],
    ['`error-rate`: condição', code(er.successCondition)],
    ['`error-rate`: medições', `count >= ${er.min_count}, a cada ${er.interval}, failureLimit ${er.failureLimit}`],
    ['`error-rate`: consulta', code(er.query)],
    ['`healthz`: condição', code(hz.successCondition) + ` (jsonPath ${code(hz.jsonPath)})`],
    ['`healthz`: medições', `count >= ${hz.min_count}, a cada ${hz.interval}, failureLimit ${hz.failureLimit}`],
    ['`healthz`: URL', code(hz.url)],
    ['Rollout: passos com análise', `${steps}; cada \`setWeight\` seguido do passo de análise canônico (${code(t.name)}, arg ${code(t.arg)} = hash do canary); pausa sem duração proibida`],
    [`${g9.fault_rate.env} em deploy/`, `ausente ou ${g9.fault_rate.allowed.map(code).join(', ')}`],
  ];
  return ['| Item | Valor canônico |', '|---|---|', ...rows.map(([k, v]) => `| ${k} | ${v} |`)].join('\n');
}

function block(g9) {
  return `${START}\n${renderTable(g9)}\n${END}`;
}

/** Substitui o bloco gerado no markdown (erro se os marcadores não existirem). */
function replaceInDocs(md, g9) {
  const a = md.indexOf(START);
  const b = md.indexOf(END);
  if (a < 0 || b < a) throw new Error(`marcadores da tabela do G9 ausentes em ${DOCS_FILE}`);
  return md.slice(0, a) + block(g9) + md.slice(b + END.length);
}

/** Resultado no formato dos parsers de gate: pass se docs e dados batem e os dados são coerentes. */
function checkDocs(md, g9) {
  const errors = validateCanonical(g9).map((e) => `${DATA_FILE}: ${e}`);
  let expected;
  try {
    expected = replaceInDocs(md, g9);
  } catch (err) {
    errors.push(err.message);
  }
  if (expected !== undefined && expected !== md) {
    errors.push(`${DOCS_FILE}: tabela do G9 diverge de ${DATA_FILE}; rode: node scripts/g9-table.js --write`);
  }
  return {
    status: errors.length === 0 ? 'pass' : 'fail',
    value: errors.length,
    display: errors.length === 0 ? `tabela do G9 em ${DOCS_FILE} = ${DATA_FILE}` : `${errors.length} divergência(s) entre ${DATA_FILE} e ${DOCS_FILE}`,
    errors,
  };
}

function criterionText(g9) {
  const er = g9.analysis_template.metrics['error-rate'];
  return `taxa de erro <= ${pct(er.max_error_rate)} e /healthz OK em cada passo do canary (${g9.rollout.analysis_weights.map((w) => `${w}%`).join(', ')}); falha aborta e faz rollback (valores: ${DATA_FILE})`;
}

module.exports = { DATA_FILE, DOCS_FILE, START, END, loadCanonical, validateCanonical, renderTable, replaceInDocs, checkDocs, criterionText };
