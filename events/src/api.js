/** API de leitura do dashboard (GET /api/...). Todas exigem autenticação (ver auth.js). */
import { computeDoraFromEvents } from './lib/dora.js';
import { causalCompare, occurredAt } from './lib/events.js';
import { conflictCount, deliveries, deployEvents, eventsByPrefix, eventsByTypes, gateCounts, gatesFor, lastGateFailures, lastGateRuns, meta } from './store.js';

const DEPLOY_TYPES = ['deploy.started', 'deploy.canary.step', 'deploy.canary.measured', 'deploy.rollback', 'deploy.finished'];
export const PERIODS = [7, 30, 90];

export function periodDays(url) {
  const n = Number(url.searchParams.get('days') || 30);
  return PERIODS.includes(n) ? n : 30;
}

function sinceIso(days, now = new Date()) {
  return new Date(now.getTime() - days * 86400000).toISOString();
}

export async function doraApi(db, days, now = new Date()) {
  const events = await eventsByTypes(db, ['deploy.started', 'deploy.rollback', 'deploy.finished']);
  return computeDoraFromEvents(events, { now, windowDays: days });
}

/**
 * Resumo de cada deploy, juntando os eventos por deployid (o deploy.finished
 * mais recente decide o resultado; a taxa de erro vem das medições do runner,
 * deploy.canary.measured, ou do deploy.finished).
 */
export function summarizeDeploys(events) {
  const byId = new Map();
  for (const e of events) {
    const d = byId.get(e.deployid) || { deployid: e.deployid, started: null, finished: null, rollback: null, steps: 0, max_error_rate: null, simulated: false };
    if (e.simulated === true) d.simulated = true;
    if (e.type === 'deploy.started') d.started = d.started && Date.parse(d.started.time) <= Date.parse(e.time) ? d.started : e;
    if (e.type === 'deploy.finished') d.finished = d.finished && Date.parse(d.finished.time) > Date.parse(e.time) ? d.finished : e;
    if (e.type === 'deploy.rollback') d.rollback = e;
    if (e.type === 'deploy.canary.step') d.steps++;
    if (e.type === 'deploy.canary.measured') {
      const r = e.data.error_rate;
      if (typeof r === 'number' && (d.max_error_rate === null || r > d.max_error_rate)) d.max_error_rate = r;
    }
    byId.set(e.deployid, d);
  }
  return [...byId.values()]
    .map((d) => {
      const s = (d.started && d.started.data) || {};
      const f = (d.finished && d.finished.data) || {};
      const startedAt = f.started_at || (d.started && d.started.time) || null;
      const finishedAt = d.finished ? d.finished.time : null;
      const duration = typeof f.duration_s === 'number' ? f.duration_s : startedAt && finishedAt ? Math.max(0, (Date.parse(finishedAt) - Date.parse(startedAt)) / 1000) : null;
      return {
        deployid: d.deployid,
        version: s.version || f.version || null,
        source_commit: s.source_commit || (d.finished && d.finished.subject) || (d.started && d.started.subject) || null,
        deploy_commit: s.deploy_commit || null,
        image: s.image || s.image_digest || null,
        result: f.result || (d.finished ? 'unknown' : 'in_progress'),
        rollback: Boolean(d.rollback),
        started_at: startedAt,
        finished_at: finishedAt,
        duration_s: duration === null ? null : Math.round(duration),
        lead_time_s: typeof f.lead_time_s === 'number' ? f.lead_time_s : null,
        max_error_rate: d.max_error_rate ?? f.error_rate ?? null,
        rolled_back_at: d.rollback ? d.rollback.time : null,
        restored_at: f.restored_at || null,
        runid: (d.started && d.started.runid) || (d.finished && d.finished.runid) || null,
        backfill: Boolean(s.backfill || f.backfill),
        simulated: d.simulated,
      };
    })
    .sort((a, b) => Date.parse(b.started_at || b.finished_at || 0) - Date.parse(a.started_at || a.finished_at || 0));
}

export async function deploysApi(db, days, now = new Date()) {
  const since = sinceIso(days, now);
  const all = await eventsByTypes(db, DEPLOY_TYPES);
  return { days, deploys: summarizeDeploys(all).filter((d) => (d.finished_at || d.started_at || '') >= since) };
}

export async function deployTimelineApi(db, deployid) {
  const events = await deployEvents(db, deployid);
  if (events.length === 0) return null;
  const [summary] = summarizeDeploys(events);
  const runIds = events.map((e) => e.runid);
  const gates = summary.source_commit ? await gatesFor(db, { runIds, subject: summary.source_commit }) : [];
  // junção para leitura (nada é alterado na base): medição -> etapa, deploy.finished -> rollback
  const measured = new Map(events.filter((e) => e.type === 'deploy.canary.measured').map((e) => [e.data.step_event_id, e]));
  const finishedFor = (rb) =>
    events.filter((e) => e.type === 'deploy.finished' && (e.data.rollback_event_id === rb.id || (!e.data.rollback_event_id && e.runattempt === rb.runattempt))).pop();
  const merged = new Set();
  // ordem causal: pelo momento do fato (occurred_at do G9, abort do rollback), não da gravação;
  // empate: gate.finished, depois rollback, depois finished (lib/events.js, causalCompare)
  const timeline = [...gates, ...events]
    .sort(causalCompare)
    .map((e) => {
      const item = { id: e.id, type: e.type, time: e.time, at: new Date(occurredAt(e)).toISOString(), runid: e.runid || null, runattempt: e.runattempt || null, pr: e.pr || null, simulated: e.simulated === true, data: e.data };
      if (e.type === 'deploy.canary.step' && measured.has(e.id)) {
        const m = measured.get(e.id);
        merged.add(m.id);
        item.measured = { id: m.id, error_rate: m.data.error_rate ?? null, healthz: m.data.healthz ?? null, analysis_run: m.data.analysis_run || null };
      }
      if (e.type === 'deploy.rollback') {
        const f = finishedFor(e);
        item.outcome = { error_rate: (f && f.data.error_rate) ?? summary.max_error_rate ?? null, restored_at: (f && f.data.restored_at) || null, finished_id: f ? f.id : null };
      }
      return item;
    })
    .filter((e) => !merged.has(e.id));
  return { deploy: summary, timeline };
}

/** Verificação das duas fontes: canal da 1ª cópia de cada evento e as repetições (scripts/verify-events.js). */
export async function deliveriesApi(db, deployid) {
  const d = await deliveries(db, deployid);
  if (!d) return null;
  const byEvent = new Map(d.events.map((e) => [e.id, { ...e, repeats: [] }]));
  for (const r of d.repeats) byEvent.get(r.event_id).repeats.push({ outcome: r.outcome, channel: r.channel, received_at: r.received_at });
  return {
    deployid,
    events: [...byEvent.values()],
    duplicates: d.repeats.filter((r) => r.outcome === 'duplicate').length,
    conflicts: d.repeats.filter((r) => r.outcome === 'conflict').length,
  };
}

export async function gatesApi(db, days, now = new Date()) {
  const since = sinceIso(days, now);
  const counts = await gateCounts(db, since);
  const byGate = {};
  for (const r of counts) {
    const g = (byGate[r.gate] = byGate[r.gate] || { gate: r.gate, pass: 0, fail: 0, warn: 0, skip: 0, total: 0 });
    g[r.status] = (g[r.status] || 0) + r.n;
    g.total += r.n;
  }
  const order = (g) => (g.startsWith('G') ? 0 : 100) + Number(g.slice(1));
  const gates = Object.values(byGate)
    .map((g) => ({ ...g, approval_rate: g.pass + g.fail ? Number((g.pass / (g.pass + g.fail)).toFixed(3)) : null }))
    .sort((a, b) => order(a.gate) - order(b.gate));
  const all = (await lastGateFailures(db, since, 300)).map((e) => ({
    id: e.id,
    time: e.time,
    at: new Date(occurredAt(e)).toISOString(),
    gate: e.data.gate,
    stage: e.data.stage,
    reason: e.data.reason,
    measured: e.data.measured,
    threshold: e.data.threshold,
    error_signature: e.data.error_signature,
    evidence_url: e.data.evidence_url || e.data.log_url || null,
    pr: e.pr || null,
    runid: e.runid || null,
    subject: e.subject,
    simulated: e.simulated === true,
    has_reason: hasReason(e),
  }));
  // destaque só para as reprovações com motivo; as antigas (histórico sem motivo) viram uma linha recolhível
  const failures = all.filter((f) => f.has_reason).slice(0, 20);
  const old = all.filter((f) => !f.has_reason);
  // aditivo: último estado de cada gate conhecido (os campos acima não mudam).
  // last: o último evento, real ou simulado; last_real: o último evento real (sem os simulados).
  const last = lastStates(await lastGateRuns(db, since), order);
  const last_real = lastStates(await lastGateRuns(db, since, { realOnly: true }), order);
  return { days, gates, failures, failures_without_reason: { count: old.length, items: old.slice(0, 50) }, last, last_real };
}

/**
 * Os 13 gates da esteira (catálogo em docs/gates.md da main): a grade de saúde mostra todos, com ou
 * sem execução. O G10 (prova de comportamento do G9) emite pipeline.gate.finished pelo job events
 * do release (gates-report-g10) desde a extensão aditiva do schema v1; sem execução, ran: false.
 */
export const KNOWN_GATES = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9', 'G10', 'W1', 'W2', 'W3'];

/** Um item por gate conhecido (mais os desconhecidos que apareçam), a partir do último evento de cada um. */
function lastStates(events, order) {
  const byGate = new Map(events.map((e) => [e.data.gate, e]));
  const ids = [...KNOWN_GATES, ...[...byGate.keys()].filter((g) => !KNOWN_GATES.includes(g)).sort((a, b) => order(a) - order(b))];
  return ids.map((gate) => {
    const e = byGate.get(gate);
    if (!e) return { gate, ran: false, status: null, at: null, time: null, stage: null, reason: null, has_reason: false, run_url: null, runid: null, pr: null, simulated: false };
    const reason = hasReason(e);
    return {
      gate,
      ran: true,
      status: e.data.status,
      at: new Date(occurredAt(e)).toISOString(),
      time: e.time,
      stage: e.data.stage || null,
      // motivo só quando foi registrado (o backfill guardou só a assinatura do erro)
      reason: reason ? e.data.reason : null,
      has_reason: reason,
      run_url: httpsUrl(e.data.evidence_url || e.data.log_url),
      runid: e.runid || null,
      pr: e.pr || null,
      simulated: e.simulated === true,
    };
  });
}

function httpsUrl(u) {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' ? x.href : null;
  } catch {
    return null;
  }
}

/**
 * O motivo foi registrado? O histórico importado do learning-data (backfill)
 * só guardou a assinatura do erro: o reason dele é um aviso, não o motivo.
 */
export function hasReason(e) {
  const d = e.data || {};
  return d.backfill !== true && typeof d.reason === 'string' && d.reason.trim() !== '';
}

/** Bloco "Recomendações da IA" (tipos ai.*, reservados para a Entrega 2). */
export async function aiApi(db, days, now = new Date()) {
  const events = await eventsByPrefix(db, 'ai.', { since: sinceIso(days, now) });
  const recs = events.filter((e) => e.type === 'ai.recommendation');
  const feedback = events.filter((e) => e.type === 'ai.feedback');
  const useful = feedback.filter((e) => e.data && e.data.useful === true).length;
  const cost = recs.reduce((n, e) => n + (Number(e.data && e.data.cost_usd) || 0), 0);
  return {
    days,
    empty: events.length === 0,
    recommendations: recs.length,
    feedback: feedback.length,
    acceptance_rate: feedback.length ? Number((useful / feedback.length).toFixed(3)) : null,
    cost_usd: Number(cost.toFixed(4)),
    tokens_in: recs.reduce((n, e) => n + (Number(e.data && e.data.tokens_in) || 0), 0),
    tokens_out: recs.reduce((n, e) => n + (Number(e.data && e.data.tokens_out) || 0), 0),
    latest: recs.slice(0, 10).map((e) => ({ id: e.id, time: e.time, gate: e.data.gate, summary: e.data.summary, model: e.data.model, cost_usd: e.data.cost_usd })),
  };
}

export async function metaApi(db, now = new Date()) {
  const m = await meta(db);
  const conflicts = await conflictCount(db, sinceIso(30, now));
  return { now: now.toISOString(), total_events: m.total, last_event_at: m.last_event_at, last_received_at: m.last_received_at, conflicts_30d: conflicts };
}
