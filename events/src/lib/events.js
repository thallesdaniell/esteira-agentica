/**
 * Construção dos eventos (CloudEvents 1.0, schemaversion "1"). Módulo puro e
 * compartilhado: roda no Worker (Cloudflare) e no Node (scripts/emit-event.js,
 * e2e, backfill), para que as DUAS fontes do canary (Argo Rollouts
 * notifications e o observador do runner no e2e) gerem exatamente o mesmo id E
 * o mesmo corpo para o mesmo fato: a base é append-only (INSERT OR IGNORE) e
 * um id repetido com outro corpo é recusado (409). Documentação: docs/events.md.
 */

export const SPEC_VERSION = '1.0';
export const SCHEMA_VERSION = '1';
export const ENVIRONMENT = 'sandbox';
export const CANARY_WEIGHTS = [20, 50, 100];
export const ERROR_RATE_LIMIT = 0.05;

const encoder = new TextEncoder();

/** id determinístico: sha256 das partes (separadas por "|"), 32 hex. */
export async function eventId(...parts) {
  const text = parts.map((p) => (p === undefined || p === null ? '' : String(p))).join('|');
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return [...new Uint8Array(digest)]
    .slice(0, 16)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** Identificador de um deploy: run do GitHub Actions + commit de promoção (env/sandbox). */
export function deployId(runId, deployCommit) {
  if (!runId || !deployCommit) throw new Error('deployId precisa de runId e deployCommit');
  return `${runId}-${String(deployCommit).slice(0, 12)}`;
}

/** JSON com as chaves em ordem (recursivo): a mesma informação sempre vira o mesmo texto. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * "Corpo" do evento para a regra de idempotência: o envelope inteiro MENOS o
 * `time` (cada fonte vê o mesmo fato num instante um pouco diferente; vale o
 * horário da primeira cópia gravada). Mesmo id + mesmo corpo = duplicata
 * ignorada; mesmo id + outro corpo = conflito (409).
 */
export async function bodyHash(event) {
  const body = { ...(event || {}) };
  delete body.time;
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(canonicalJson(body)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function toInt(v) {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

function isoTime(v) {
  const t = v instanceof Date ? v.getTime() : Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/**
 * Monta o envelope. ctx: { repository, workflow, runId, runAttempt, pr, deployId, simulated }.
 * source = "https://github.com/<repo>/actions/workflows/<workflow>" (repo + workflow).
 * simulated: extensão opcional (CloudEvents permite atributos de extensão), só
 * gravada quando true: falha injetada de propósito (cenário incident do e2e,
 * deploy a partir de incident/<run>, FAULT_RATE). Ausente = real. Aditiva:
 * schemaversion continua "1" e os eventos reais antigos não mudam de corpo.
 */
export function envelope({ type, id, time, subject, ctx = {}, data }) {
  const ev = {
    specversion: SPEC_VERSION,
    id,
    source: sourceOf(ctx),
    type,
    time: isoTime(time) || new Date().toISOString(),
    subject,
    datacontenttype: 'application/json',
  };
  const deployid = ctx.deployId || undefined;
  const runid = toInt(ctx.runId);
  const runattempt = toInt(ctx.runAttempt);
  const pr = toInt(ctx.pr);
  if (deployid) ev.deployid = deployid;
  if (runid) ev.runid = runid;
  if (runattempt) ev.runattempt = runattempt;
  if (pr) ev.pr = pr;
  if (ctx.simulated === true) ev.simulated = true;
  ev.env = ENVIRONMENT;
  ev.schemaversion = SCHEMA_VERSION;
  ev.data = data;
  return ev;
}

export function sourceOf(ctx = {}) {
  const repo = ctx.repository || 'local/esteira-agentica';
  const wf = ctx.workflow || 'local';
  return `https://github.com/${repo}/actions/workflows/${wf}`;
}

/** Remove chaves undefined (o schema não aceita undefined; null é explícito). */
function clean(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
}

// ------------------------------------------------------------------ tipos

export async function gateFinished({ ctx, time, subject, data }) {
  const id = await eventId('pipeline.gate.finished', ctx.repository, ctx.runId, ctx.runAttempt || 1, data.stage, data.gate);
  return envelope({ type: 'pipeline.gate.finished', id, time, subject, ctx: { ...ctx, deployId: undefined }, data: clean(data) });
}

export async function runFinished({ ctx, time, subject, data }) {
  const id = await eventId('pipeline.run.finished', ctx.repository, ctx.runId, ctx.runAttempt || 1, data.workflow);
  return envelope({ type: 'pipeline.run.finished', id, time, subject, ctx: { ...ctx, deployId: undefined }, data: clean(data) });
}

export async function deployStarted({ ctx, time, subject, data }) {
  const id = await eventId('deploy.started', ctx.deployId);
  return envelope({ type: 'deploy.started', id, time, subject, ctx, data: clean(data) });
}

export const canaryStepId = (ctx, weight) => eventId('deploy.canary.step', ctx.deployId, ctx.runAttempt || 1, weight);
export const rollbackId = (ctx) => eventId('deploy.rollback', ctx.deployId, ctx.runAttempt || 1);

/**
 * Fato "a etapa do canary (peso 20/50/100) terminou com a análise X", um por
 * tentativa do run. Só leva o que AS DUAS fontes sabem, para que a cópia do
 * Argo Rollouts notifications e a do runner sejam idênticas:
 * { step, weight, analysis_status, threshold }.
 */
export async function canaryStep({ ctx, time, subject, data }) {
  const { step, weight, analysis_status, threshold = ERROR_RATE_LIMIT } = data;
  return envelope({ type: 'deploy.canary.step', id: await canaryStepId(ctx, weight), time, subject, ctx, data: { step, weight, analysis_status, threshold } });
}

/**
 * O que só o runner mede numa etapa (taxa de erro, /healthz, AnalysisRun).
 * Evento novo que aponta para o fato (step_event_id), nunca uma alteração dele.
 */
export async function canaryMeasured({ ctx, time, subject, data }) {
  const id = await eventId('deploy.canary.measured', ctx.deployId, ctx.runAttempt || 1, data.weight);
  const step_event_id = await canaryStepId(ctx, data.weight);
  return envelope({ type: 'deploy.canary.measured', id, time, subject, ctx, data: clean({ ...data, step_event_id }) });
}

/**
 * Fato "o canary foi abortado pelo G9 e o tráfego volta de from para to"
 * (commits de ambiente, 12 caracteres). time = instante do abort. Corpo comum
 * às duas fontes: { trigger, threshold, from_version, to_version }. A taxa que
 * disparou e o restored_at chegam depois, no deploy.finished do runner.
 */
export async function rollback({ ctx, time, subject, data }) {
  const { trigger = 'G9', threshold = ERROR_RATE_LIMIT, from_version, to_version, backfill } = data;
  return envelope({ type: 'deploy.rollback', id: await rollbackId(ctx), time, subject, ctx, data: clean({ trigger, threshold, from_version, to_version, backfill }) });
}

/** Desfecho do deploy (autor único: o runner, ou o backfill). Com rollback, aponta para ele (rollback_event_id). */
export async function deployFinished({ ctx, time, subject, data }) {
  const id = await eventId('deploy.finished', ctx.deployId, ctx.runAttempt || 1);
  const extra = data.result === 'aborted' && data.rollback_event_id === undefined ? { rollback_event_id: await rollbackId(ctx) } : {};
  return envelope({ type: 'deploy.finished', id, time, subject, ctx, data: clean({ ...data, ...extra }) });
}

// ------------------------------------------------- Argo Rollouts notifications

/** Peso do canary vigente num índice de passo (último setWeight até ele). */
export function weightAt(steps, index) {
  let weight = null;
  for (let i = 0; i <= Math.min(index, (steps || []).length - 1); i++) {
    if (steps[i] && typeof steps[i].setWeight === 'number') weight = steps[i].setWeight;
  }
  return weight;
}

function stepOf(weight) {
  const i = CANARY_WEIGHTS.indexOf(weight);
  return i >= 0 ? i + 1 : null;
}

const SHA_RE = /^[0-9a-f]{7,40}$/;
const isTrue = (v) => v === true || v === 'true' || v === '1';

/**
 * Converte o corpo enviado pelo template de webhook (events/config/rollouts-notifications.yaml, não aplicado; ver docs/events.md)
 * em eventos. Devolve [] quando o gatilho não corresponde a um fato registrado
 * (ex.: passo concluído que não é de análise, ou cluster sem deployId no contexto).
 * Gera só os fatos que o runner também grava, com o mesmo corpo:
 * deploy.canary.step e deploy.rollback. O deploy.finished é só do runner.
 */
export async function fromArgoNotification(body, now = new Date()) {
  const c = (body && body.context) || {};
  if (!c.deployId || !SHA_RE.test(c.sourceCommit || '')) return [];
  const ctx = {
    repository: c.repository,
    workflow: c.workflow,
    runId: c.runId,
    runAttempt: c.runAttempt,
    deployId: c.deployId,
    simulated: isTrue(c.simulated),
  };
  const s = body.status || {};
  const steps = Array.isArray(body.steps) ? body.steps : [];
  const idx = Number(s.currentStepIndex);
  const base = { ctx, time: now, subject: c.sourceCommit };
  const stepEvent = async (weight, analysis_status) => (stepOf(weight) ? [await canaryStep({ ...base, data: { step: stepOf(weight), weight, analysis_status } })] : []);

  switch (body.trigger) {
    case 'on-rollout-step-completed': {
      const done = idx - 1; // o controller já avançou para o próximo passo
      if (!Number.isInteger(done) || done < 0 || !steps[done] || !steps[done].analysis) return [];
      return stepEvent(weightAt(steps, done), 'successful');
    }
    case 'on-analysis-run-failed':
    case 'on-analysis-run-error':
      return stepEvent(weightAt(steps, Number.isInteger(idx) ? idx : steps.length - 1), body.trigger === 'on-analysis-run-failed' ? 'failed' : 'error');
    case 'on-rollout-aborted':
      if (!SHA_RE.test(c.deployCommit || '') || !SHA_RE.test(c.stableCommit || '')) return [];
      return [
        await rollback({
          ...base,
          time: isoTime(s.abortedAt) || now,
          data: { trigger: 'G9', threshold: ERROR_RATE_LIMIT, from_version: c.deployCommit.slice(0, 12), to_version: c.stableCommit.slice(0, 12) },
        }),
      ];
    default:
      return [];
  }
}

// ------------------------------------------------- ordem causal (linha do tempo)

/**
 * Momento do FATO (não da gravação). O `time` de cada evento já é o do fato,
 * com uma exceção: o gate é gravado quando o relatório fica pronto, e o G9 sai
 * depois do rollback. Por isso o gate leva `data.occurred_at` (G9: hora em que
 * a AnalysisRun falhou). deploy.rollback: `time` = instante do abort.
 */
export function occurredAt(e) {
  const d = (e && e.data) || {};
  const t = Date.parse(d.occurred_at || '');
  return Number.isFinite(t) ? t : Date.parse(e.time);
}

/** Desempate no mesmo instante: o que causa vem antes (reprovação, rollback, fim). */
export const CAUSAL_RANK = {
  'deploy.started': 0,
  'deploy.canary.step': 1,
  'deploy.canary.measured': 2,
  'pipeline.gate.finished': 3,
  'deploy.rollback': 4,
  'deploy.finished': 5,
  'pipeline.run.finished': 6,
};

/** Ordena pelo momento do fato; empate: gate.finished, depois rollback, depois finished. */
export function causalCompare(a, b) {
  const d = occurredAt(a) - occurredAt(b);
  if (d) return d;
  const r = (CAUSAL_RANK[a.type] ?? 9) - (CAUSAL_RANK[b.type] ?? 9);
  if (r) return r;
  return String(a.id).localeCompare(String(b.id));
}
