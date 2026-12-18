/** API de leitura do dashboard (GET /api/...). Todas exigem autenticação (ver auth.js). */
import { computeDoraFromEvents } from './lib/dora.js';
import { deployEvents, eventsByPrefix, eventsByTypes, gateCounts, gatesFor, lastGateFailures, meta } from './store.js';

const DEPLOY_TYPES = ['deploy.started', 'deploy.canary.step', 'deploy.rollback', 'deploy.finished'];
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

/** Resumo de cada deploy (o deploy.finished mais recente decide o resultado). */
export function summarizeDeploys(events) {
  const byId = new Map();
  for (const e of events) {
    const d = byId.get(e.deployid) || { deployid: e.deployid, started: null, finished: null, rollback: null, steps: 0, max_error_rate: null };
    if (e.type === 'deploy.started') d.started = d.started && Date.parse(d.started.time) <= Date.parse(e.time) ? d.started : e;
    if (e.type === 'deploy.finished') d.finished = d.finished && Date.parse(d.finished.time) > Date.parse(e.time) ? d.finished : e;
    if (e.type === 'deploy.rollback') d.rollback = e;
    if (e.type === 'deploy.canary.step') {
      d.steps++;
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
        max_error_rate: d.max_error_rate ?? (d.rollback ? d.rollback.data.error_rate : null) ?? f.error_rate ?? null,
        runid: (d.started && d.started.runid) || (d.finished && d.finished.runid) || null,
        backfill: Boolean(s.backfill || f.backfill),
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
  const timeline = [...gates, ...events]
    .sort((a, b) => Date.parse(a.time) - Date.parse(b.time))
    .map((e) => ({ id: e.id, type: e.type, time: e.time, runid: e.runid || null, runattempt: e.runattempt || null, pr: e.pr || null, data: e.data }));
  return { deploy: summary, timeline };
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
  const failures = (await lastGateFailures(db, since)).map((e) => ({
    id: e.id,
    time: e.time,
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
  }));
  return { days, gates, failures };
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
  return { now: now.toISOString(), total_events: m.total, last_event_at: m.last_event_at, last_received_at: m.last_received_at };
}
