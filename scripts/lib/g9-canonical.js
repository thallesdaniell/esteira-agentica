'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Valores canônicos de deploy/ (policy/data/g9.json, chave `manifests`): a
 * mesma fonte alimenta a política OPA do G7 (igualdade estrita, conftest
 * --data policy/data), a tabela do G9 em docs/gates.md (gerada aqui) e o G10.
 * `checkDocs` é a checagem de divergência que o G7 roda (e o teste
 * test/scripts/g9-canonical.test.js também).
 */

const DATA_FILE = 'policy/data/g9.json';
const DOCS_FILE = 'docs/gates.md';
const START = '<!-- g9-canonical:start (gerado por scripts/g9-table.js a partir de policy/data/g9.json; não edite à mão) -->';
const END = '<!-- g9-canonical:end -->';
const TEMPLATE_KEY = 'AnalysisTemplate/canary-health';
const ROLLOUT_KEY = 'Rollout/web';

function loadCanonical(root = process.cwd()) {
  return JSON.parse(fs.readFileSync(path.join(root, DATA_FILE), 'utf8')).g9;
}

const manifests = (g9) => (g9 && g9.manifests) || {};
const metric = (t, name) => ((t && t.spec && t.spec.metrics) || []).find((m) => m.name === name);

function durationSeconds(d) {
  const m = /^(\d+)(s|m|h)$/.exec(String(d));
  if (!m) return NaN;
  return Number(m[1]) * { s: 1, m: 60, h: 3600 }[m[2]];
}

function rolloutParts(r) {
  const steps = (r && r.spec && r.spec.strategy && r.spec.strategy.canary && r.spec.strategy.canary.steps) || [];
  const tmpl = (r && r.spec && r.spec.template) || {};
  const web = ((tmpl.spec && tmpl.spec.containers) || [])[0] || {};
  return { steps, annotations: (tmpl.metadata && tmpl.metadata.annotations) || {}, web };
}

/**
 * Coerência interna do arquivo canônico: um afrouxamento NO PRÓPRIO canônico
 * (o risco residual "muda política e canônico no mesmo PR") também aparece no G7.
 */
function validateCanonical(g9) {
  const errors = [];
  const m = manifests(g9);
  const t = m[TEMPLATE_KEY];
  const r = m[ROLLOUT_KEY];
  if (!t) errors.push(`manifests["${TEMPLATE_KEY}"] ausente`);
  if (!r) errors.push(`manifests["${ROLLOUT_KEY}"] ausente`);
  if (!t || !r) return errors;

  const er = metric(t, 'error-rate');
  const hz = metric(t, 'healthz');
  if (!er) errors.push('métrica error-rate ausente');
  else if (er.successCondition !== `result[0] <= ${g9.max_error_rate}`) {
    errors.push(`error-rate: successCondition "${er.successCondition}" não corresponde a max_error_rate ${g9.max_error_rate}`);
  }
  if (!hz) errors.push('métrica healthz ausente');
  for (const x of t.spec.metrics || []) {
    if (!Number.isInteger(Number(x.count)) || Number(x.count) < g9.min_count) errors.push(`${x.name}: count ${x.count} (mínimo ${g9.min_count})`);
    if (x.failureLimit !== 0) errors.push(`${x.name}: failureLimit ${x.failureLimit} (precisa ser 0)`);
    for (const k of ['failureCondition', 'inconclusiveLimit']) if (k in x) errors.push(`${x.name}: ${k} no canônico (deixa a medição sem falhar)`);
    if ((x.consecutiveErrorLimit || 0) > 4) errors.push(`${x.name}: consecutiveErrorLimit ${x.consecutiveErrorLimit} (máximo 4)`);
  }
  if ('dryRun' in t.spec) errors.push('AnalysisTemplate com dryRun no canônico');

  const { steps, annotations, web } = rolloutParts(r);
  const weights = steps.filter((s) => 'setWeight' in s).map((s) => s.setWeight);
  if (weights.length === 0 || weights[weights.length - 1] !== 100) errors.push(`Rollout: pesos ${JSON.stringify(weights)} precisam terminar em 100`);
  steps.forEach((s, i) => {
    if ('setWeight' in s) {
      const next = steps.slice(i + 1).find((x) => 'setWeight' in x || 'analysis' in x);
      if (!next || !('analysis' in next)) errors.push(`Rollout: setWeight ${s.setWeight} sem análise antes do próximo peso`);
    }
    if ('analysis' in s && !(s.analysis.templates || []).some((x) => x.templateName === t.metadata.name)) {
      errors.push(`Rollout: passo ${i} com análise que não usa ${t.metadata.name}`);
    }
    if ('pause' in s && !(durationSeconds((s.pause || {}).duration) <= g9.max_pause_seconds)) {
      errors.push(`Rollout: passo ${i} com pausa ${JSON.stringify(s.pause)} (precisa de duração <= ${g9.max_pause_seconds}s)`);
    }
  });
  if (annotations['prometheus.io/scrape'] !== 'true') errors.push(`Rollout: anotação prometheus.io/scrape "${annotations['prometheus.io/scrape']}" (precisa ser "true")`);
  const port = ((web.ports || [])[0] || {}).containerPort;
  if (String(annotations['prometheus.io/port']) !== String(port)) errors.push(`Rollout: prometheus.io/port ${annotations['prometheus.io/port']} diferente da porta do container ${port}`);
  const fault = (web.env || []).find((e) => e.name === (g9.fault_rate || {}).env);
  if (fault && !((g9.fault_rate || {}).allowed || []).includes(fault.value)) errors.push(`Rollout: FAULT_RATE "${fault.value}" no canônico`);
  const allowed = (g9.fault_rate && g9.fault_rate.allowed) || [];
  if (JSON.stringify(allowed) !== '["0"]') errors.push(`fault_rate.allowed ${JSON.stringify(allowed)} (só "0" é permitido na main)`);
  return errors;
}

const pct = (x) => `${Math.round(x * 10000) / 100}%`;
const code = (s) => '`' + String(s).replace(/\|/g, '\\|') + '`';

function stepText(s) {
  if ('setWeight' in s) return `setWeight ${s.setWeight}`;
  if ('pause' in s) return `pause ${(s.pause || {}).duration}`;
  if ('analysis' in s) return `análise ${(s.analysis.templates || []).map((x) => x.templateName).join('+')}`;
  return JSON.stringify(s);
}

function renderTable(g9) {
  const m = manifests(g9);
  const t = m[TEMPLATE_KEY];
  const er = metric(t, 'error-rate');
  const hz = metric(t, 'healthz');
  const { steps, annotations, web } = rolloutParts(m[ROLLOUT_KEY]);
  const p = er.provider.prometheus;
  const port = ((web.ports || [])[0] || {}).containerPort;
  const rows = [
    ['Critério do G9', `taxa de erro 5xx do canary <= ${pct(g9.max_error_rate)} **e** \`/healthz\` = \`ok\`, em cada análise`],
    ['Comparação', `**igualdade estrita** de cada documento de \`deploy/\` com \`manifests\` (${Object.keys(m).map(code).join(', ')}); campo a mais, a menos ou diferente reprova; documento fora da lista reprova`],
    ['Campos livres (lista branca)', `em cada container: só ${g9.free_fields.container_fields.map(code).join(', ')}; ${code('resources')} e ${code('env')} iguais ao canônico (${g9.fault_rate.env} pode ficar ausente)`],
    ['Arquivos (lista branca de nomes)', Object.entries(g9.tree_whitelist || {}).filter(([k]) => k !== '_comment').map(([d, f]) => `${code(d + '/')} = ${f.map(code).join(', ')}`).join('; ') + '; qualquer outro arquivo reprova (árvore do git)'],
    ['AnalysisTemplate', code(t.metadata.name)],
    ['`error-rate`: condição', code(er.successCondition) + ' (sem `failureCondition`, sem `inconclusiveLimit`)'],
    ['`error-rate`: medições', `count ${er.count}, interval ${er.interval}, initialDelay ${er.initialDelay}, failureLimit ${er.failureLimit}, consecutiveErrorLimit ${er.consecutiveErrorLimit}`],
    ['`error-rate`: Prometheus', `address ${code(p.address)}`],
    ['`error-rate`: consulta', code(p.query)],
    ['`healthz`: condição', code(hz.successCondition) + ` (jsonPath ${code(hz.provider.web.jsonPath)})`],
    ['`healthz`: medições', `count ${hz.count}, interval ${hz.interval}, failureLimit ${hz.failureLimit}, timeoutSeconds ${hz.provider.web.timeoutSeconds}`],
    ['`healthz`: URL', code(hz.provider.web.url)],
    ['Rollout: passos', steps.map(stepText).join(' → ')],
    ['Rollout: scrape', `anotações ${code(`prometheus.io/scrape: "${annotations['prometheus.io/scrape']}"`)}, ${code(`prometheus.io/port: "${annotations['prometheus.io/port']}"`)}, ${code(`prometheus.io/path: ${annotations['prometheus.io/path']}`)}; containerPort ${port}`],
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
  const { steps } = rolloutParts(manifests(g9)[ROLLOUT_KEY]);
  const weights = steps.filter((s) => 'setWeight' in s).map((s) => `${s.setWeight}%`);
  return `taxa de erro <= ${pct(g9.max_error_rate)} e /healthz OK em cada passo do canary (${weights.join(', ')}); falha aborta e faz rollback (valores: ${DATA_FILE})`;
}

module.exports = { DATA_FILE, DOCS_FILE, START, END, TEMPLATE_KEY, ROLLOUT_KEY, loadCanonical, validateCanonical, renderTable, replaceInDocs, checkDocs, criterionText, durationSeconds };
