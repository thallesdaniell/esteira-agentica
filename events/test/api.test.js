import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import * as ev from '../src/lib/events.js';
import { computeDoraFromEvents, deployOutcomes, median, classify } from '../src/lib/dora.js';
import { call, ctx, gateEvent, login, post, SHA } from './helpers.js';

const H = 3600 * 1000;
const NOW = Date.now();
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
const sha = (c) => c.repeat(40);

async function deploy(runId, { result, startedAgo, durationS = 120, lead = null, restoredAfterS = null, errorRate = null }) {
  const dsha = sha(String(runId % 10));
  const c = ctx({ runId, deployId: ev.deployId(runId, dsha) });
  const started = iso(startedAgo);
  const finished = new Date(Date.parse(started) + durationS * 1000).toISOString();
  const out = [
    await ev.deployStarted({ ctx: c, time: started, subject: SHA, data: { version: `sandbox-${runId}`, image_digest: `sha256:${'f'.repeat(64)}`, source_commit: SHA, deploy_commit: dsha } }),
    await ev.canaryStep({ ctx: c, time: started, subject: SHA, data: { step: 1, weight: 20, analysis_status: 'successful', threshold: 0.05 } }),
    await ev.canaryMeasured({ ctx: c, time: started, subject: SHA, data: { step: 1, weight: 20, error_rate: 0.01, healthz: 'ok' } }),
  ];
  const restored = restoredAfterS === null ? null : new Date(Date.parse(started) + restoredAfterS * 1000).toISOString();
  if (result !== 'success') {
    out.push(await ev.canaryStep({ ctx: c, time: finished, subject: SHA, data: { step: 2, weight: 50, analysis_status: 'failed', threshold: 0.05 } }));
    out.push(await ev.canaryMeasured({ ctx: c, time: finished, subject: SHA, data: { step: 2, weight: 50, error_rate: errorRate, healthz: 'ok' } }));
    out.push(await ev.rollback({ ctx: c, time: finished, subject: SHA, data: { trigger: 'G9', threshold: 0.05, from_version: 'novo', to_version: 'estavel' } }));
  }
  out.push(await ev.deployFinished({ ctx: c, time: finished, subject: SHA, data: { result, lead_time_s: lead, restored_at: restored, started_at: started, error_rate: errorRate } }));
  return out;
}

let cookie;
beforeAll(async () => {
  await env.DB.prepare('DELETE FROM events').run();
  const batch = [
    ...(await deploy(9001, { result: 'success', startedAgo: 20 * H, lead: 1800 })),
    ...(await deploy(9002, { result: 'aborted', startedAgo: 10 * H, restoredAfterS: 60, errorRate: 0.4 })),
    ...(await deploy(9003, { result: 'success', startedAgo: 2 * H, lead: 3600 })),
    ...(await deploy(9004, { result: 'success', startedAgo: 40 * 24 * H, lead: 600 })), // fora da janela de 30 dias
    await gateEvent({ gate: 'G1', status: 'pass' }, { runId: 9003 }),
    await gateEvent({ gate: 'G2', status: 'fail', reason: 'no-unused-vars src/app.js', error_signature: '0123456789abcdef' }, { runId: 9003, pr: 7 }),
    await gateEvent({ gate: 'G2', status: 'pass', stage: 'pr' }, { runId: 8000, pr: 7 }),
    await gateEvent({ gate: 'W2', status: 'warn' }, { runId: 9003 }),
  ];
  const res = await post('/events', batch);
  expect(res.status).toBe(202);
  cookie = await login();
});

const get = async (p) => {
  const r = await call(p, { headers: { cookie } });
  expect(r.status, p).toBe(200);
  return r.json();
};

describe('GET /api/dora', () => {
  it('quatro métricas da janela de 30 dias, a partir dos eventos', async () => {
    const d = await get('/api/dora?days=30');
    expect(d.source).toBe('events');
    expect(d.totals).toMatchObject({ deployments: 3, success: 2, failure: 1, rollback: 1, open_incident: null });
    expect(d.metrics.change_failure_rate.percent).toBe(33.3);
    expect(d.metrics.lead_time_for_changes).toMatchObject({ median_hours: 0.75, samples: 2 });
    expect(d.metrics.time_to_restore).toMatchObject({ median_minutes: 1, samples: 1, class: 'elite' });
    expect(d.metrics.deployment_frequency.observed_days).toBe(30); // primeiro deploy há 40 dias: limitado à janela
    expect(d.metrics.time_to_fix.samples).toBe(1);
  });

  it('filtro 7/90 dias; valor inválido cai em 30', async () => {
    expect((await get('/api/dora?days=90')).totals.deployments).toBe(4);
    expect((await get('/api/dora?days=7')).window_days).toBe(7);
    expect((await get('/api/dora?days=12')).window_days).toBe(30);
  });
});

describe('GET /api/deploys e linha do tempo', () => {
  it('lista com versão, commit, resultado, duração e taxa máxima', async () => {
    const { deploys } = await get('/api/deploys?days=30');
    expect(deploys.map((d) => d.version)).toEqual(['sandbox-9003', 'sandbox-9002', 'sandbox-9001']);
    const bad = deploys[1];
    expect(bad).toMatchObject({ result: 'aborted', rollback: true, duration_s: 120, max_error_rate: 0.4, source_commit: SHA });
    expect(Date.parse(bad.restored_at)).toBeGreaterThan(Date.parse(bad.started_at));
  });

  it('linha do tempo junta por deployid: medição na etapa, taxa e restored_at no rollback (sem alterar eventos)', async () => {
    const t = await get(`/api/deploys/${ev.deployId(9002, sha('2'))}`);
    const types = t.timeline.map((e) => e.type);
    expect(types).toContain('deploy.rollback');
    expect(types.filter((x) => x === 'deploy.canary.step')).toHaveLength(2);
    expect(types).not.toContain('deploy.canary.measured'); // juntada à etapa
    const failedStep = t.timeline.find((e) => e.type === 'deploy.canary.step' && e.data.weight === 50);
    expect(failedStep.measured).toMatchObject({ error_rate: 0.4, healthz: 'ok' });
    const rb = t.timeline.find((e) => e.type === 'deploy.rollback');
    expect(rb.data).toEqual({ trigger: 'G9', threshold: 0.05, from_version: 'novo', to_version: 'estavel' });
    expect(rb.outcome.error_rate).toBe(0.4);
    expect(rb.outcome.restored_at).toBeTruthy();
    const fin = t.timeline.find((e) => e.type === 'deploy.finished');
    expect(fin.data.rollback_event_id).toBe(rb.id);
    const t3 = await get(`/api/deploys/${ev.deployId(9003, sha('3'))}`);
    const gates = t3.timeline.filter((e) => e.type === 'pipeline.gate.finished');
    expect(gates.map((g) => g.data.gate).sort()).toEqual(['G1', 'G2', 'W2']);
    expect(gates.find((g) => g.data.gate === 'G2').data.reason).toContain('no-unused-vars');
    expect((await call('/api/deploys/nao-existe', { headers: { cookie } })).status).toBe(404);
    // G9 de outro deploy do mesmo commit não entra na linha do tempo
    expect(t3.timeline.some((e) => e.type === 'pipeline.gate.finished' && e.data.stage === 'deploy' && e.runid !== 9003)).toBe(false);
  });
});

describe('GET /api/gates, /api/ai, /api/meta', () => {
  it('aprovação/reprovação por gate e últimas reprovações com motivo, PR e evidência', async () => {
    const g = await get('/api/gates?days=30');
    const g2 = g.gates.find((x) => x.gate === 'G2');
    expect(g2).toMatchObject({ pass: 1, fail: 1, total: 2, approval_rate: 0.5 });
    expect(g.gates.map((x) => x.gate)).toEqual(['G1', 'G2', 'W2']);
    expect(g.failures).toHaveLength(1);
    expect(g.failures[0]).toMatchObject({ gate: 'G2', pr: 7, reason: 'no-unused-vars src/app.js', evidence_url: 'https://github.com/dono/esteira/actions/runs/1000' });
  });

  it('IA vazia mostra "sem dados" e lê ai.* quando existirem (Entrega 2)', async () => {
    expect(await get('/api/ai')).toMatchObject({ empty: true, recommendations: 0 });
    const mk = (id, type, data) => {
      const e = { specversion: '1.0', id, source: 'x', type, time: new Date().toISOString(), subject: SHA, datacontenttype: 'application/json', env: 'sandbox', schemaversion: '1', data };
      return env.DB.prepare('INSERT INTO events (id,type,source,subject,time,env,schemaversion,body_hash,channel,event,received_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)').bind(id, type, 'x', SHA, e.time, 'sandbox', '1', 'h', 'api', JSON.stringify(e), e.time).run();
    };
    await mk('ai-rec-0001', 'ai.recommendation', { id: 'r1', gate: 'G2', summary: 'remova a variável', model: 'claude', tokens_in: 1000, tokens_out: 200, cost_usd: 0.012 });
    await mk('ai-fb-00001', 'ai.feedback', { recommendation_id: 'r1', useful: true, by: 'dono' });
    const a = await get('/api/ai');
    expect(a).toMatchObject({ empty: false, recommendations: 1, feedback: 1, acceptance_rate: 1, cost_usd: 0.012, tokens_in: 1000 });
    await env.DB.prepare("DELETE FROM events WHERE type LIKE 'ai.%'").run();
  });

  it('meta: hora da última atualização e do último evento', async () => {
    const m = await get('/api/meta');
    expect(m.total_events).toBeGreaterThan(10);
    expect(m.conflicts_30d).toBe(0);
    expect(Date.parse(m.last_event_at)).toBeGreaterThan(NOW - 3 * H);
    expect((await call('/api/nada', { headers: { cookie } })).status).toBe(404);
  });

  it('dashboard: HTML com os blocos e app.js', async () => {
    const page = await (await call('/', { headers: { cookie } })).text();
    for (const s of ['DORA', 'Deploys', 'Gates', 'Recomendações da IA', 'chart.umd.min.js', 'integrity=']) expect(page).toContain(s);
    const js = await (await call('/app.js', { headers: { cookie } })).text();
    expect(js).toContain('Sem dados até a Entrega 2.');
  });
});

describe('lib/dora (puro)', () => {
  it('desfecho: o deploy.finished mais recente vence; sem finished não conta', async () => {
    const c = ctx({ runId: 1, deployId: 'd-1' });
    const a = await ev.deployFinished({ ctx: c, time: '2026-12-01T10:00:00Z', subject: SHA, data: { result: 'failure', lead_time_s: null, restored_at: null } });
    const b = await ev.deployFinished({ ctx: { ...c, runAttempt: 2 }, time: '2026-12-01T11:00:00Z', subject: SHA, data: { result: 'success', lead_time_s: 60, restored_at: null } });
    const s = await ev.deployStarted({ ctx: ctx({ runId: 2, deployId: 'd-2' }), time: '2026-12-01T09:00:00Z', subject: SHA, data: { version: 'v', image_digest: null, source_commit: SHA, deploy_commit: null } });
    const o = deployOutcomes([b, a, s]);
    expect(o).toHaveLength(1);
    expect(o[0]).toMatchObject({ id: 'd-1', state: 'success', lead_time_s: 60 });
  });

  it('sem eventos: tudo "sem dados"', () => {
    const d = computeDoraFromEvents([], { now: new Date('2026-12-18T00:00:00Z') });
    expect(d.metrics.deployment_frequency.class).toBe('sem dados');
    expect(d.metrics.change_failure_rate.ratio).toBeNull();
    expect(median([])).toBeNull();
    expect(median([1, 3])).toBe(2);
    expect(classify('x', 1)).toBe('n/a');
  });

  it('incidente aberto quando a última falha ainda não tem success depois', async () => {
    const c = ctx({ runId: 5, deployId: 'd-5' });
    const f = await ev.deployFinished({ ctx: c, time: '2026-12-17T10:00:00Z', subject: SHA, data: { result: 'failure', lead_time_s: null, restored_at: null } });
    const d = computeDoraFromEvents([f], { now: new Date('2026-12-18T00:00:00Z') });
    expect(d.totals.open_incident).toEqual({ since: f.time, deployment_id: 'd-5' });
    expect(d.metrics.time_to_restore.failures_without_restored_at).toBe(1);
    expect(d.totals.rollback).toBe(0);
  });
});
