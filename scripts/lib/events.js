'use strict';

/**
 * Lado Node da base de eventos (docs/events.md): converte o que a esteira já
 * produz (gates-report/*.json, AnalysisRuns, learning-data, GitHub
 * Deployments) em eventos e envia ao Worker com retry/backoff. Se a base não
 * responder, os eventos vão para um arquivo NDJSON (artifact do job) e um job
 * posterior reenvia. Nada aqui decide gate: falha ao gravar nunca muda o
 * resultado do job.
 *
 * Os ids e envelopes vêm do módulo compartilhado com o Worker
 * (events/src/lib/events.js), para as duas fontes do canary gerarem o mesmo id.
 */

const fs = require('node:fs');
const path = require('node:path');
const shared = require('../../events/src/lib/events.js');

const THRESHOLDS = { G3: 80, W2: 150, G9: shared.ERROR_RATE_LIMIT };
const STAGES = new Set(['pr', 'release', 'deploy', 'local']);

/** EVENTS_SIMULATED=1|true: falha injetada de propósito (cenário incident, incident/<run>, FAULT_RATE). */
function isSimulated(env = process.env) {
  return /^(1|true)$/i.test(String(env.EVENTS_SIMULATED || ''));
}

/** Contexto do run (variáveis do GitHub Actions) no formato do envelope. */
function eventContext(env = process.env, over = {}) {
  return {
    repository: env.GITHUB_REPOSITORY || null,
    workflow: env.EVENTS_WORKFLOW || env.GITHUB_WORKFLOW_FILE || workflowFile(env.GITHUB_WORKFLOW_REF) || env.GITHUB_WORKFLOW || null,
    runId: env.GITHUB_RUN_ID || null,
    runAttempt: env.GITHUB_RUN_ATTEMPT || null,
    pr: env.GATE_PR || null,
    simulated: isSimulated(env) || undefined,
    ...over,
  };
}

/** "dono/repo/.github/workflows/release.yml@refs/heads/main" -> "release.yml" */
function workflowFile(ref) {
  const m = /\/workflows\/([^@]+)@/.exec(ref || '');
  return m ? m[1] : null;
}

function runUrl(env = process.env) {
  return env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID
    ? `${env.GITHUB_SERVER_URL || 'https://github.com'}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
    : null;
}

function httpsOrNull(u) {
  return typeof u === 'string' && /^https:\/\//.test(u) ? u : null;
}

/** Motivo legível do resultado de um gate (o que + por quê). */
function gateReason(report) {
  const display = (report.measured && report.measured.display) || '';
  if (report.status === 'pass' || report.status === 'skip') return (display || report.status).slice(0, 2000);
  const errs = (report.errors || []).slice(0, 3).join('; ');
  const reason = errs ? `${display ? display + ': ' : ''}${errs}` : display || `${report.gate} ${report.status}`;
  return reason.slice(0, 2000);
}

function gateThreshold(report) {
  return THRESHOLDS[report.gate] ?? (report.criterion ? String(report.criterion).slice(0, 300) : null);
}

/** gates-report/<gate>.json (docs/evidence-schema.md) -> pipeline.gate.finished */
async function gateEventFromReport(report, { sourceCommit, deployCommit, evidenceUrl, ctx = {} } = {}) {
  const c = report.context || {};
  const toolError = report.status === 'error';
  const status = toolError ? 'fail' : report.status;
  const stage = STAGES.has(report.stage) ? report.stage : 'release';
  const duration = typeof report.duration_ms === 'number' && report.duration_ms >= 0 ? report.duration_ms / 1000 : null;
  const measured = report.measured && typeof report.measured.value === 'number' ? report.measured.value : null;
  return shared.gateFinished({
    ctx: {
      repository: c.repository,
      workflow: c.workflow,
      runId: c.run_id,
      runAttempt: c.run_attempt,
      pr: c.pr,
      ...ctx,
    },
    time: report.finished_at || new Date(),
    subject: sourceCommit || c.source_commit || c.commit,
    data: {
      gate: report.gate,
      status,
      reason: gateReason(report),
      measured,
      threshold: gateThreshold(report),
      error_signature: report.error_signature || null,
      duration_s: duration,
      stage,
      evidence_url: httpsOrNull(evidenceUrl) || httpsOrNull(report.log_url),
      name: report.name,
      blocking: report.blocking,
      unit: (report.measured && report.measured.unit) || null,
      tool_error: toolError || undefined,
      log_url: httpsOrNull(report.log_url),
      deploy_commit: deployCommit || c.deploy_commit || null,
      occurred_at: isoOrUndefined(report.occurred_at),
    },
  });
}

function isoOrUndefined(v) {
  const t = Date.parse(v || '');
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}

function readGateReports(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => /^[GW]\d+\.json$/.test(f))
    .sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
}

// ----------------------------------------------------------------- canary (e2e)

function maxNumber(values) {
  let max = null;
  for (const v of values) {
    for (const m of String(v === undefined || v === null ? '' : v).match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/gi) || []) {
      const n = Number(m);
      if (Number.isFinite(n) && (max === null || n > max)) max = n;
    }
  }
  return max;
}

/**
 * AnalysisRuns do deploy (kubectl get analysisrun -o json) -> uma etapa por
 * análise concluída, na ordem de criação: 1ª = 20%, 2ª = 50%, 3ª = 100%.
 */
function canaryStepsFromAnalysisRuns(list, { since } = {}) {
  const items = ((list && list.items) || [])
    .filter((r) => !since || Date.parse(r.metadata.creationTimestamp) >= Date.parse(since))
    .sort((a, b) => Date.parse(a.metadata.creationTimestamp) - Date.parse(b.metadata.creationTimestamp));
  return items.slice(0, shared.CANARY_WEIGHTS.length).flatMap((run, i) => {
    const phase = String((run.status && run.status.phase) || 'Unknown').toLowerCase();
    if (!['successful', 'failed', 'error', 'inconclusive'].includes(phase)) return [];
    const metrics = (run.status && run.status.metricResults) || [];
    const er = metrics.find((m) => m.name === 'error-rate');
    const hz = metrics.find((m) => m.name === 'healthz');
    const errorRate = er ? maxNumber((er.measurements || []).map((m) => m.value)) : null;
    const healthz = hz && (hz.measurements || []).length ? ((hz.measurements || []).every((m) => m.phase === 'Successful') ? 'ok' : 'fail') : null;
    return [
      {
        step: i + 1,
        weight: shared.CANARY_WEIGHTS[i],
        analysis_status: phase,
        error_rate: errorRate === null ? null : Math.min(1, Math.max(0, Number(errorRate.toFixed(4)))),
        healthz,
        threshold: shared.ERROR_RATE_LIMIT,
        analysis_run: run.metadata.name,
        time: (run.status && run.status.completedAt) || run.metadata.creationTimestamp,
      },
    ];
  });
}

/**
 * "context" do Argo Rollouts notifications (YAML), com repo/workflow/run/tentativa
 * tirados do MESMO eventContext que o runner usa: só assim os eventos das duas
 * fontes têm o mesmo source/runid/runattempt e, portanto, o mesmo corpo.
 */
function argoContext(ctx, args) {
  const q = (v) => JSON.stringify(v === undefined || v === null ? '' : String(v));
  return [
    `deployId: ${q(args['deploy-id'])}`,
    `runId: ${q(ctx.runId)}`,
    `runAttempt: ${q(ctx.runAttempt)}`,
    `repository: ${q(ctx.repository)}`,
    `workflow: ${q(ctx.workflow)}`,
    `sourceCommit: ${q(args['source-commit'])}`,
    `deployCommit: ${q(args['deploy-commit'])}`,
    `stableCommit: ${q(args['stable-commit'])}`,
    `simulated: ${q(ctx.simulated ? 'true' : '')}`,
    '',
  ].join('\n');
}

// ----------------------------------------------------------------- envio

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * POST /events com retry e backoff exponencial (com jitter). Erro 4xx (exceto
 * 408/429) não é repetido: o evento é inválido e repetir não adianta.
 * Devolve { ok, status, attempts, error, body }.
 */
async function sendWithRetry(events, { url, token, fetchImpl = fetch, attempts = 4, baseDelayMs = 1000, timeoutMs = 10000, sleepImpl = sleep } = {}) {
  if (!url) return { ok: false, attempts: 0, error: 'EVENTS_URL não configurado' };
  if (!token) return { ok: false, attempts: 0, error: 'EVENTS_TOKEN não configurado' };
  const endpoint = `${url.replace(/\/+$/, '')}/events`;
  let last = { ok: false, attempts: 0, error: 'sem tentativa' };
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'esteira-agentica-ci' },
        body: JSON.stringify(events),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      let body;
      try {
        body = JSON.parse(text);
      } catch {
        body = { raw: text.slice(0, 300) };
      }
      if (res.ok) return { ok: true, status: res.status, attempts: attempt, body };
      last = { ok: false, status: res.status, attempts: attempt, error: `HTTP ${res.status}: ${(body.field ? `campo ${body.field}: ` : '') + (body.message || body.error || text).toString().slice(0, 200)}`, body };
      if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) return { ...last, permanent: true };
    } catch (err) {
      last = { ok: false, attempts: attempt, error: err && err.message ? err.message : String(err) };
    }
    if (attempt < attempts) await sleepImpl(baseDelayMs * 2 ** (attempt - 1) + Math.floor(Math.random() * baseDelayMs));
  }
  return last;
}

function conflictList(body) {
  return ((body && body.conflicts) || []).map((c) => `${c.type || '?'} ${c.id}`);
}

function toNdjson(events) {
  return events.map((e) => JSON.stringify(e)).join('\n') + (events.length ? '\n' : '');
}

function readNdjson(file) {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

/** Grava os eventos pendentes em <dir>/<label>-<run>-<attempt>-<ts>.ndjson e devolve o caminho. */
function writePending(events, { dir = 'events-pending', label = 'events', env = process.env, now = Date.now() } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const safe = String(label).replace(/[^a-z0-9._-]+/gi, '-');
  const file = path.join(dir, `${safe}-${env.GITHUB_RUN_ID || 'local'}-${env.GITHUB_RUN_ATTEMPT || 1}-${now}-${process.pid}.ndjson`);
  fs.writeFileSync(file, toNdjson(events));
  return file;
}

let validator;
/** Validador do schema (o mesmo arquivo do Worker); null se a dependência não estiver instalada. */
function localValidator() {
  if (validator !== undefined) return validator;
  try {
    const { createValidator } = require('../../events/src/lib/validate.js');
    validator = createValidator(JSON.parse(fs.readFileSync(path.join(__dirname, '../../events/schema/event.v1.json'), 'utf8')));
  } catch {
    validator = null;
  }
  return validator;
}

/** Separa válidos e inválidos (inválidos nunca seriam aceitos pela base). */
function splitValid(events) {
  const v = localValidator();
  if (!v) return { valid: events, invalid: [] };
  const valid = [];
  const invalid = [];
  for (const e of events) {
    const r = v(e);
    if (r.ok) valid.push(e);
    else invalid.push({ event: e, field: r.field, message: r.message });
  }
  return { valid, invalid };
}

function summary(lines, env = process.env) {
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
}

/**
 * Envia; se não der, grava NDJSON e avisa (::warning:: + job summary).
 * Nunca lança: o resultado do job não depende da base de eventos.
 */
async function deliver(all, { label = 'events', env = process.env, log = console, ...opts } = {}) {
  const { valid: events, invalid } = splitValid(all);
  if (invalid.length) {
    const file = writePending(invalid.map((i) => i.event), { dir: opts.dir || env.EVENTS_PENDING_DIR || 'events-pending', label: `invalid-${label}`, env });
    const why = invalid.map((i) => `${i.event.type}: campo ${i.field}`).join('; ').slice(0, 300);
    log.log(`::warning title=eventos (${label})::${invalid.length} evento(s) fora do schema (${why}); guardado(s) em ${file}`);
    summary([`> ⚠️ **Base de eventos**: ${invalid.length} evento(s) fora do schema (${why}). Guardados em \`${file}\` para análise; o resultado dos gates não muda.`, ''], env);
  }
  if (events.length === 0) return { ok: invalid.length === 0, sent: 0, invalid: invalid.length };
  const url = opts.url !== undefined ? opts.url : env.EVENTS_URL;
  const token = opts.token !== undefined ? opts.token : env.EVENTS_TOKEN;
  const dir = opts.dir || env.EVENTS_PENDING_DIR || 'events-pending';
  const attempts = opts.attempts || Number(env.EVENTS_RETRIES || 4);
  const baseDelayMs = opts.baseDelayMs ?? Number(env.EVENTS_BACKOFF_MS || 1000);
  const r = await sendWithRetry(events, { url, token, attempts, ...opts, baseDelayMs });
  if (r.ok) {
    log.log(`eventos: ${events.length} enviado(s) para a base (${label}; tentativa ${r.attempts}; gravados ${r.body.written ?? '?'}, já existentes ${r.body.ignored ?? '?'})`);
    return { ok: true, sent: events.length, attempts: r.attempts };
  }
  if (r.status === 409) {
    // id repetido com outro corpo: a base gravou o resto do lote e guardou a cópia recusada (event_repeats).
    // Reenviar não adianta; não vira pendente.
    const conflicts = conflictList(r.body);
    log.log(`::warning title=eventos (${label})::${conflicts.length} evento(s) recusado(s) por conflito de id (mesmo id, outro conteúdo): ${conflicts.join(', ').slice(0, 300)}. A base é append-only; o resto do lote foi gravado.`);
    summary([`> ⚠️ **Base de eventos**: ${conflicts.length} evento(s) com id já gravado e conteúdo diferente (${conflicts.join(', ').slice(0, 300)}). A cópia recusada ficou registrada na base (event_repeats); os gates não mudam.`, ''], env);
    return { ok: false, conflict: true, conflicts, sent: events.length };
  }
  const file = writePending(events, { dir, label, env });
  const msg = url
    ? `base de eventos indisponível (${r.error}); ${events.length} evento(s) guardado(s) em ${file}`
    : `base de eventos não configurada (EVENTS_URL vazio); ${events.length} evento(s) guardado(s) em ${file}`;
  log.log(`::warning title=eventos (${label})::${msg}. O job \`events\` reenvia; o resultado dos gates não muda.`);
  summary([
    `> ⚠️ **Base de eventos**: ${msg}.`,
    '> O arquivo vai no artifact `events-pending-*` deste run e é reenviado pelo job `events` (ou à mão: `node scripts/emit-event.js resend --dir <pasta>`). Os gates decidem sozinhos: nada foi bloqueado nem liberado por isso.',
    '',
  ], env);
  return { ok: false, pending: file, error: r.error, permanent: Boolean(r.permanent) };
}

/** Reenvia todos os *.ndjson de uma pasta; apaga os que foram aceitos. */
async function resendDir(dir, { env = process.env, log = console, ...opts } = {}) {
  const files = fs.existsSync(dir) ? listNdjson(dir) : [];
  const out = { files: files.length, sent: 0, failed: [] };
  for (const file of files) {
    const events = readNdjson(file);
    const r = await sendWithRetry(events, { url: env.EVENTS_URL, token: env.EVENTS_TOKEN, attempts: Number(env.EVENTS_RETRIES || 4), baseDelayMs: Number(env.EVENTS_BACKOFF_MS || 1000), ...opts });
    if (r.ok) {
      fs.rmSync(file);
      out.sent += events.length;
      log.log(`reenviado: ${file} (${events.length} evento(s))`);
    } else if (r.status === 409) {
      // o resto do lote foi gravado e a cópia em conflito ficou registrada na base: nada mais a reenviar
      fs.rmSync(file);
      out.sent += events.length;
      out.conflicts = (out.conflicts || 0) + conflictList(r.body).length;
      log.log(`::warning title=eventos (reenvio)::${file}: conflito de id (${conflictList(r.body).join(', ').slice(0, 200)}); registrado na base`);
    } else {
      out.failed.push({ file, error: r.error });
      log.log(`::warning title=eventos (reenvio)::${file}: ${r.error}`);
    }
  }
  if (out.failed.length) {
    summary([`> ⚠️ **Base de eventos**: ${out.failed.length} arquivo(s) NDJSON continuam pendentes (${out.failed.map((f) => f.error).join('; ').slice(0, 300)}). Ficam no artifact deste run para novo reenvio.`, ''], env);
  } else if (files.length) {
    summary([`> ✅ Base de eventos: ${out.sent} evento(s) pendente(s) reenviado(s) de ${files.length} arquivo(s).`, ''], env);
  }
  return out;
}

function listNdjson(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return listNdjson(p);
    return e.name.endsWith('.ndjson') ? [p] : [];
  });
}

module.exports = {
  shared,
  THRESHOLDS,
  isSimulated,
  eventContext,
  workflowFile,
  runUrl,
  gateReason,
  gateThreshold,
  gateEventFromReport,
  readGateReports,
  canaryStepsFromAnalysisRuns,
  argoContext,
  sendWithRetry,
  toNdjson,
  readNdjson,
  writePending,
  splitValid,
  deliver,
  resendDir,
  listNdjson,
};
