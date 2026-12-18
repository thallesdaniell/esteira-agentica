/**
 * Construção dos eventos (CloudEvents 1.0, schemaversion "1"). Módulo puro e
 * compartilhado: roda no Worker (Cloudflare) e no Node (scripts/emit-event.js,
 * e2e, backfill), para que as DUAS fontes do canary (Argo Rollouts
 * notifications e o e2e) gerem exatamente o mesmo id para o mesmo fato.
 * Documentação: docs/events.md.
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

/** Quantas folhas não nulas o objeto tem (decide qual cópia do mesmo id é a mais completa). */
export function completeness(value) {
  if (value === null || value === undefined) return 0;
  if (Array.isArray(value)) return value.reduce((n, v) => n + completeness(v), 0);
  if (typeof value === 'object') return Object.values(value).reduce((n, v) => n + completeness(v), 0);
  return 1;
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
 * Monta o envelope. ctx: { repository, workflow, runId, runAttempt, pr, deployId }.
 * source = "https://github.com/<repo>/actions/workflows/<workflow>" (repo + workflow).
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

/** Um evento por etapa do canary (peso 20/50/100) por tentativa do run. */
export async function canaryStep({ ctx, time, subject, data }) {
  const id = await eventId('deploy.canary.step', ctx.deployId, ctx.runAttempt || 1, data.weight);
  return envelope({ type: 'deploy.canary.step', id, time, subject, ctx, data: clean(data) });
}

export async function rollback({ ctx, time, subject, data }) {
  const id = await eventId('deploy.rollback', ctx.deployId, ctx.runAttempt || 1);
  return envelope({ type: 'deploy.rollback', id, time, subject, ctx, data: clean(data) });
}

export async function deployFinished({ ctx, time, subject, data }) {
  const id = await eventId('deploy.finished', ctx.deployId, ctx.runAttempt || 1);
  return envelope({ type: 'deploy.finished', id, time, subject, ctx, data: clean(data) });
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

/**
 * Converte o corpo enviado pelo template de webhook (cluster/rollouts-notifications.yaml)
 * em eventos. Devolve [] quando o gatilho não corresponde a um fato registrado
 * (ex.: passo concluído que não é de análise, ou cluster sem deployId no contexto).
 */
export async function fromArgoNotification(body, now = new Date()) {
  const c = (body && body.context) || {};
  if (!c.deployId || !/^[0-9a-f]{7,40}$/.test(c.sourceCommit || '')) return [];
  const ctx = {
    repository: c.repository,
    workflow: c.workflow,
    runId: c.runId,
    runAttempt: c.runAttempt,
    deployId: c.deployId,
  };
  const s = body.status || {};
  const steps = Array.isArray(body.steps) ? body.steps : [];
  const idx = Number(s.currentStepIndex);
  const subject = c.sourceCommit;
  const base = { ctx, time: now, subject };

  switch (body.trigger) {
    case 'on-rollout-step-completed': {
      const done = idx - 1; // o controller já avançou para o próximo passo
      if (!Number.isInteger(done) || done < 0 || !steps[done] || !steps[done].analysis) return [];
      const weight = weightAt(steps, done);
      if (!stepOf(weight)) return [];
      return [await canaryStep({ ...base, data: { step: stepOf(weight), weight, analysis_status: 'successful', error_rate: null, healthz: null, threshold: ERROR_RATE_LIMIT, observed_by: 'argo-notifications' } })];
    }
    case 'on-analysis-run-failed': {
      const weight = weightAt(steps, Number.isInteger(idx) ? idx : steps.length - 1);
      if (!stepOf(weight)) return [];
      return [await canaryStep({ ...base, data: { step: stepOf(weight), weight, analysis_status: 'failed', error_rate: null, healthz: null, threshold: ERROR_RATE_LIMIT, observed_by: 'argo-notifications' } })];
    }
    case 'on-rollout-aborted':
      return [
        await rollback({
          ...base,
          time: isoTime(s.abortedAt) || now,
          data: {
            trigger: 'G9',
            error_rate: null,
            threshold: ERROR_RATE_LIMIT,
            from_version: s.currentPodHash || 'canary',
            to_version: s.stableRS || 'stable',
            restored_at: null,
            aborted_at: isoTime(s.abortedAt),
            reason: s.message ? String(s.message).slice(0, 2000) : undefined,
            observed_by: 'argo-notifications',
          },
        }),
      ];
    case 'on-rollout-completed':
      return [await deployFinished({ ...base, data: { result: 'success', lead_time_s: null, restored_at: null, observed_by: 'argo-notifications' } })];
    default:
      return [];
  }
}
