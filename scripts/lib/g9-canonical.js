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
const LOADGEN_KEY = 'Deployment/loadgen';
const DIVERGENCE_METRIC = 'app-divergence';
const LOADGEN_REPO = 'ghcr.io/thallesdaniell/esteira-agentica-loadgen';
const LOADGEN_REF_RE = /^ghcr\.io\/thallesdaniell\/esteira-agentica-loadgen@sha256:[0-9a-f]{64}$/;
// correção 6: a consulta da divergência já sai em unidades da tolerância
// max(max_divergence, max_divergence_relative x erro do loadgen); a condição é fixa.
const DIVERGENCE_CONDITION = 'result[0] >= -1 && result[0] <= 1';
const divergenceCondition = () => DIVERGENCE_CONDITION;
/** Tolerância da divergência (fração) para um erro do loadgen `lg`. */
const divergenceTolerance = (g9, lg) => Math.max(g9.max_divergence, g9.max_divergence_relative * (Number(lg) || 0));
/**
 * Integridade das séries (correção 6, 1bad280): cada seletor das consultas do G9
 * filtra SÓ por rótulos escritos pelo Prometheus a partir da descoberta (job,
 * namespace, pod) e pelo conteúdo da série do medidor (target, route); nada de
 * app, rollouts_pod_template_hash ou outro rótulo que o pod possa publicar.
 */
const SERIES_SELECTORS = {
  loadgen: { job: '="loadgen"', namespace: '="sandbox"', pod: '=~"loadgen-[a-z0-9]+-[a-z0-9]+"', target: '="canary"', route: '="/"' },
  app: { job: '="kubernetes-pods"', namespace: '="sandbox"', pod: '=~"web-{{args.canary-hash}}-[a-z0-9]+"', route: '="/"' },
};

/** Seletores de uma consulta PromQL: [{ metric, matchers: {label: 'op"valor"'} }] (aspas e {{ }} respeitados). */
function selectorsOf(query) {
  const q = String(query || '');
  const out = [];
  const re = /([a-zA-Z_:][a-zA-Z0-9_:]*)\{/g;
  let m;
  while ((m = re.exec(q))) {
    let i = re.lastIndex;
    let quote = false;
    let body = '';
    for (; i < q.length; i++) {
      const ch = q[i];
      if (quote) {
        if (ch === '\\') { body += ch + q[++i]; continue; }
        if (ch === '"') quote = false;
      } else if (ch === '"') quote = true;
      else if (ch === '}') break;
      body += ch;
    }
    re.lastIndex = i + 1;
    const matchers = {};
    for (const mm of body.matchAll(/\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*(=~|!~|!=|=)\s*("(?:[^"\\]|\\.)*")\s*,?/g)) {
      if (mm[1] in matchers) matchers[mm[1]] = `${matchers[mm[1]]} & ${mm[2]}${mm[3]}`;
      else matchers[mm[1]] = `${mm[2]}${mm[3]}`;
    }
    out.push({ metric: m[1], matchers });
  }
  return out;
}

/** Erros de integridade dos seletores de uma consulta (vazio = ok). */
function selectorErrors(name, query) {
  const errors = [];
  const sels = selectorsOf(query);
  const metrics = (String(query).match(/\b(loadgen|http)_[a-z_]+_total\b/g) || []);
  if (metrics.length !== sels.length) errors.push(`${name}: toda série precisa de seletor ({...}); ${metrics.length} série(s), ${sels.length} seletor(es)`);
  for (const sel of sels) {
    const kind = sel.metric.startsWith('loadgen_') ? 'loadgen' : sel.metric.startsWith('http_') ? 'app' : null;
    if (!kind) continue;
    const want = SERIES_SELECTORS[kind];
    const got = sel.matchers;
    if (JSON.stringify(Object.keys(got).sort()) !== JSON.stringify(Object.keys(want).sort()) || Object.keys(want).some((k) => got[k] !== want[k])) {
      errors.push(`${name}: ${sel.metric}{${Object.entries(got).map(([k, v]) => k + v).join(',')}} precisa filtrar exatamente por {${Object.entries(want).map(([k, v]) => k + v).join(',')}} (rótulos da descoberta: job/namespace/pod; nunca rótulo que o pod possa publicar, como app ou rollouts_pod_template_hash; correção 6, 1bad280)`);
    }
  }
  return errors;
}
const queryOf = (m) => String((m && m.provider && m.provider.prometheus && m.provider.prometheus.query) || '');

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
  const dv = metric(t, DIVERGENCE_METRIC);
  const hz = metric(t, 'healthz');
  if (!er) errors.push('métrica error-rate ausente');
  else {
    if (er.successCondition !== `result[0] <= ${g9.max_error_rate}`) {
      errors.push(`error-rate: successCondition "${er.successCondition}" não corresponde a max_error_rate ${g9.max_error_rate}`);
    }
    // correção 5: o erro do G9 é medido de FORA (loadgen, alvo canary), nunca pelo contador do app
    const q = queryOf(er);
    if (!/loadgen_errors_total\{[^}]*target="canary"/.test(q) || !/loadgen_requests_total\{[^}]*target="canary"/.test(q)) {
      errors.push('error-rate: a consulta precisa usar loadgen_errors_total/loadgen_requests_total do alvo "canary" (contagem do cliente)');
    }
    if (/http_(errors|requests)_total/.test(q)) errors.push('error-rate: a consulta usa contador do próprio app (http_*_total); o sistema sob teste não produz a evidência que o aprova');
    errors.push(...selectorErrors('error-rate', q));
  }
  if (!(typeof g9.max_divergence === 'number' && g9.max_divergence > 0 && g9.max_divergence <= g9.max_error_rate)) {
    errors.push(`max_divergence ${g9.max_divergence} (precisa ser > 0 e <= max_error_rate ${g9.max_error_rate})`);
  }
  if (!(typeof g9.max_divergence_relative === 'number' && g9.max_divergence_relative > 0 && g9.max_divergence_relative <= 0.5)) {
    errors.push(`max_divergence_relative ${g9.max_divergence_relative} (precisa ser > 0 e <= 0.5: a tolerância relativa não pode engolir metade do erro)`);
  }
  if (!dv) errors.push(`métrica ${DIVERGENCE_METRIC} ausente (conferência cruzada app x loadgen)`);
  else {
    if (dv.successCondition !== DIVERGENCE_CONDITION) {
      errors.push(`${DIVERGENCE_METRIC}: successCondition "${dv.successCondition}" precisa ser "${DIVERGENCE_CONDITION}" (a consulta já divide pela tolerância)`);
    }
    const q = queryOf(dv);
    if (!/http_errors_total/.test(q) || !/loadgen_errors_total\{[^}]*target="canary"/.test(q)) {
      errors.push(`${DIVERGENCE_METRIC}: a consulta precisa comparar http_errors_total (app) com loadgen_errors_total (alvo canary)`);
    }
    const flat = q.replace(/\s+/g, '');
    const tol = `/clamp_min(${g9.max_divergence_relative}*`;
    if (!flat.includes(tol) || !flat.endsWith(`,${g9.max_divergence})`)) {
      errors.push(`${DIVERGENCE_METRIC}: a consulta precisa terminar dividindo pela tolerância clamp_min(${g9.max_divergence_relative} * <erro do loadgen>, ${g9.max_divergence}) (max_divergence_relative e max_divergence do canônico)`);
    }
    errors.push(...selectorErrors(DIVERGENCE_METRIC, q));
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
  if (JSON.stringify((g9.free_fields || {}).docs) !== JSON.stringify([ROLLOUT_KEY])) errors.push(`free_fields.docs ${JSON.stringify((g9.free_fields || {}).docs)} (só "${ROLLOUT_KEY}" pode ter campo livre; o loadgen é estrito)`);
  errors.push(...validateLoadgen(g9, r));
  errors.push(...validateContract(g9));
  return errors;
}

/**
 * Correção 8: o contrato de sucesso por rota (cópia canônica de loadgen/contract.json,
 * comparada por igualdade estrita em policy/contract/contract.rego) existe, cobre as
 * rotas do medidor e o arquivo dele está na lista branca de loadgen/.
 */
function validateContract(g9) {
  const c = g9.contract;
  if (!c || typeof c !== 'object' || !c.routes) return ['contract ausente (contrato de sucesso por rota, correção 8; cópia de loadgen/contract.json)'];
  const errors = [];
  for (const r of ['/', '/healthz']) if (!c.routes[r]) errors.push(`contract: rota ${r} sem contrato`);
  const wl = ((g9.tree_whitelist || {})[(g9.loadgen || {}).source_dir] || []);
  for (const f of ['contract.json', 'contract.js']) if (!wl.includes(f)) errors.push(`tree_whitelist.${(g9.loadgen || {}).source_dir} sem ${f} (o contrato vai na imagem do medidor)`);
  return errors;
}

/** Texto de uma regra do contrato (tabela do G9). */
function contractText(route, c) {
  const b = c.body || {};
  const parts = [`status ${c.status}`];
  if (c.content_type) parts.push(`content-type ${c.content_type}`);
  const eq = Object.entries(b.equals || {}).map(([k, v]) => `${k} = ${JSON.stringify(v)}`);
  const pt = b.patterns || {};
  // correção 9: campo com padrão (commit SHA completo, version semver) aparece só com o padrão
  const ne = (b.nonempty_strings || []).filter((k) => !pt[k]).map((k) => `${k} string não vazia`);
  const pp = Object.entries(pt).map(([k, re]) => `${k} casa ${code(re)}`);
  const all = [...eq, ...ne, ...pp];
  if (b.json) parts.push(`corpo JSON ${b.json === 'object' ? 'objeto' : b.json}${all.length ? ' com ' + all.join(', ') : ''}${b.exact ? ' (só esses campos; schema fechado)' : ''}`);
  return `${code(route)}: ${parts.join(', ')}`;
}

/** Bloco loadgen do canônico x Deployment/loadgen x Rollout (correção 5). */
function validateLoadgen(g9, rollout) {
  const errors = [];
  const lg = g9.loadgen;
  const d = manifests(g9)[LOADGEN_KEY];
  if (!lg) return ['bloco loadgen ausente (medidor externo do G9)'];
  if (!d) return [`manifests["${LOADGEN_KEY}"] ausente`];
  if (!LOADGEN_REF_RE.test(lg.image || '')) errors.push(`loadgen.image "${lg.image}" precisa ser ${LOADGEN_REPO}@sha256:<digest>`);
  else if (lg.image.endsWith('0'.repeat(64))) errors.push('loadgen.image com digest placeholder: publique a imagem (loadgen-image.yml) e rode node scripts/loadgen-pin.js --image <ref@sha256>');
  if (!/^sha256:[0-9a-f]{64}$/.test(lg.source_sha256 || '')) errors.push(`loadgen.source_sha256 "${lg.source_sha256}" inválido`);
  if (!((g9.tree_whitelist || {})[lg.source_dir] || []).length) errors.push(`tree_whitelist sem ${lg.source_dir}/ (fonte do loadgen fora da lista branca de nomes)`);
  const tmpl = (d.spec && d.spec.template) || {};
  const c = ((tmpl.spec && tmpl.spec.containers) || [])[0] || {};
  if (c.image !== lg.image) errors.push(`${LOADGEN_KEY}: imagem ${c.image} diferente de loadgen.image ${lg.image}`);
  const env = Object.fromEntries((c.env || []).map((e) => [e.name, e.value]));
  const targets = Object.fromEntries(String(env.TARGETS || '').split(',').filter(Boolean).map((x) => x.split('=')));
  const canarySvc = rollout && rollout.spec && rollout.spec.strategy && rollout.spec.strategy.canary && rollout.spec.strategy.canary.canaryService;
  if (!targets.canary || !new RegExp(`^http://${canarySvc}(\\.|/|:)`).test(targets.canary)) errors.push(`${LOADGEN_KEY}: TARGETS precisa de canary=http://${canarySvc}/ (o canaryService do Rollout); veio ${JSON.stringify(env.TARGETS)}`);
  const ann = (tmpl.metadata && tmpl.metadata.annotations) || {};
  const port = ((c.ports || [])[0] || {}).containerPort;
  if (ann['prometheus.io/scrape'] !== 'true') errors.push(`${LOADGEN_KEY}: anotação prometheus.io/scrape "${ann['prometheus.io/scrape']}" (precisa ser "true")`);
  if (String(ann['prometheus.io/port']) !== String(lg.metrics_port) || Number(port) !== Number(lg.metrics_port) || String(env.METRICS_PORT) !== String(lg.metrics_port)) {
    errors.push(`${LOADGEN_KEY}: porta de métricas inconsistente (anotação ${ann['prometheus.io/port']}, containerPort ${port}, METRICS_PORT ${env.METRICS_PORT}, loadgen.metrics_port ${lg.metrics_port})`);
  }
  return errors;
}

/**
 * G7: a fonte do loadgen no commit (checksum de loadgen/ na árvore do git, do
 * render) é a do canônico. Um commit que muda loadgen/ sem mudar policy/data/g9.json
 * (CODEOWNERS) reprova; um commit só do app não toca nenhum dos dois.
 */
function checkLoadgenSource(g9, pkg) {
  const want = g9 && g9.loadgen && g9.loadgen.source_sha256;
  const got = pkg && pkg.loadgen_source_sha256;
  const errors = [];
  if (!got) errors.push('fonte do loadgen ausente na árvore do commit (loadgen/)');
  else if (got !== want) errors.push(`fonte do loadgen ${got} diferente de policy/data/g9.json loadgen.source_sha256 ${want}: mudar o medidor externo exige publicar a imagem nova (loadgen-image.yml) e fixar imagem e checksum no canônico (node scripts/loadgen-pin.js; CODEOWNERS)`);
  return {
    status: errors.length ? 'fail' : 'pass',
    value: errors.length,
    display: errors.length ? 'fonte do loadgen diferente do canônico' : `fonte do loadgen = canônico (${got}; imagem ${g9.loadgen.image})`,
    errors,
  };
}

const pct = (x) => `${Math.round(x * 10000) / 100}%`;
const pp = (x) => `${Math.round(x * 10000) / 100} p.p.`;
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
  const dv = metric(t, DIVERGENCE_METRIC);
  const hz = metric(t, 'healthz');
  const { steps, annotations, web } = rolloutParts(m[ROLLOUT_KEY]);
  const p = er.provider.prometheus;
  const lg = g9.loadgen || {};
  const lgEnv = ((((((m[LOADGEN_KEY] || {}).spec || {}).template || {}).spec || {}).containers || [])[0] || {}).env || [];
  const port = ((web.ports || [])[0] || {}).containerPort;
  const rows = [
    ['Critério do G9', `taxa de erro do canary **vista pelo cliente (loadgen)** <= ${pct(g9.max_error_rate)} (erro = toda resposta **fora do contrato** da rota, **inclusive 4xx** e 2xx sem o corpo do contrato, além de 5xx, timeout e falha de conexão; correções 7 e 8) **e** divergência app x loadgen dentro de max(${pp(g9.max_divergence)}, ${pct(g9.max_divergence_relative)} do erro do loadgen) **e** \`/healthz\` = \`ok\`, em cada análise`],
    ['Sinal de sucesso (contrato, correções 8 e 9)', `${code('loadgen/contract.json')} (igual a ${code('contract')} deste arquivo; piso em ${code('policy/contract/contract.rego')}): ${Object.entries((g9.contract || {}).routes || {}).map(([r, c]) => contractText(r, c)).join('; ')}; fora do contrato = ${code('unexpected_status')} (${code('class')} ${code('2xx_other')}, ${code('3xx')}, ${code('4xx')} ou ${code('body')})`],
    ['Integridade das séries', `consultas filtram só por rótulos da descoberta: loadgen ${code('{' + Object.entries(SERIES_SELECTORS.loadgen).map(([k, v]) => k + v).join(',') + '}')}; app ${code('{' + Object.entries(SERIES_SELECTORS.app).map(([k, v]) => k + v).join(',') + '}')}; scrape com \`honor_labels: false\` e \`loadgen_*\` descartado fora do job \`loadgen\` (\`cluster/values-prometheus.yaml\`, \`policy/cluster/cluster.rego\`)`],
    ['Medidor externo (loadgen)', `imagem ${code(lg.image)} (fixada por digest; campo **não** livre); fonte ${code(lg.source_dir + '/')} com checksum ${code(lg.source_sha256)}; alvos ${code((lgEnv.find((e) => e.name === 'TARGETS') || {}).value)}; métricas na porta ${lg.metrics_port}`],
    ['Comparação', `**igualdade estrita** de cada documento de \`deploy/\` com \`manifests\` (${Object.keys(m).map(code).join(', ')}); campo a mais, a menos ou diferente reprova; documento fora da lista reprova`],
    ['Campos livres (lista branca)', `só em ${(g9.free_fields.docs || []).map(code).join(', ')}, em cada container: só ${g9.free_fields.container_fields.map(code).join(', ')}; ${code('resources')} e ${code('env')} iguais ao canônico (${g9.fault_rate.env} pode ficar ausente)`],
    ['Arquivos (lista branca de nomes)', Object.entries(g9.tree_whitelist || {}).filter(([k]) => k !== '_comment').map(([d, f]) => `${code(d + '/')} = ${f.map(code).join(', ')}`).join('; ') + '; qualquer outro arquivo reprova (árvore do git)'],
    ['AnalysisTemplate', code(t.metadata.name)],
    ['`error-rate`: condição', code(er.successCondition) + ' (sem `failureCondition`, sem `inconclusiveLimit`)'],
    ['`error-rate`: medições', `count ${er.count}, interval ${er.interval}, initialDelay ${er.initialDelay}, failureLimit ${er.failureLimit}, consecutiveErrorLimit ${er.consecutiveErrorLimit}`],
    ['`error-rate`: Prometheus', `address ${code(p.address)}`],
    ['`error-rate`: consulta (contagem do cliente, alvo canary)', code(p.query)],
    [`\`${DIVERGENCE_METRIC}\`: condição`, code(dv.successCondition) + ` ((erro do app − erro do loadgen) / max(${g9.max_divergence}, ${g9.max_divergence_relative} × erro do loadgen); tolerância max(${pp(g9.max_divergence)}, ${pct(g9.max_divergence_relative)} do erro do loadgen))`],
    [`\`${DIVERGENCE_METRIC}\`: medições`, `count ${dv.count}, interval ${dv.interval}, initialDelay ${dv.initialDelay}, failureLimit ${dv.failureLimit}, consecutiveErrorLimit ${dv.consecutiveErrorLimit}`],
    [`\`${DIVERGENCE_METRIC}\`: consulta`, code(dv.provider.prometheus.query)],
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
  return `taxa de erro vista pelo loadgen (cliente, alvo canary) <= ${pct(g9.max_error_rate)}, divergência app x loadgen dentro de max(${pp(g9.max_divergence)}, ${pct(g9.max_divergence_relative)} do erro do loadgen) e /healthz OK em cada passo do canary (${weights.join(', ')}); falha aborta e faz rollback (valores: ${DATA_FILE})`;
}

module.exports = { DATA_FILE, DOCS_FILE, START, END, TEMPLATE_KEY, ROLLOUT_KEY, LOADGEN_KEY, DIVERGENCE_METRIC, DIVERGENCE_CONDITION, SERIES_SELECTORS, LOADGEN_REPO, divergenceCondition, divergenceTolerance, selectorsOf, selectorErrors, validateLoadgen, validateContract, checkLoadgenSource, loadCanonical, validateCanonical, renderTable, replaceInDocs, checkDocs, criterionText, durationSeconds };
