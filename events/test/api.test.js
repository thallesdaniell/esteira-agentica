import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import * as ev from '../src/lib/events.js';
import { computeDoraFromEvents, deployOutcomes, median, classify, SMALL_SAMPLE } from '../src/lib/dora.js';
import { call, ctx, gateEvent, login, post, rows, SHA } from './helpers.js';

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
    // 3 deploys reais: amostra pequena no lugar da classe (a faixa calculada fica em band)
    expect(d.metrics.time_to_restore).toMatchObject({ median_minutes: 1, samples: 1, band: 'elite', class: 'amostra pequena (3 deploys em 30 dias)' });
    expect(d.sample).toMatchObject({ small: true, real_deploys: 3, min_days: 14, min_real_deploys: 10 });
    expect(d.simulated).toMatchObject({ deployments: 0, rollback: 0 });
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
    for (const s of ['DORA', 'Deploys', 'Saúde dos gates', 'Recomendações da IA', '/app.js?v=']) expect(page).toContain(s);
    expect(page).not.toContain('chart.umd.min.js');
    const js = await (await call('/app.js', { headers: { cookie } })).text();
    expect(js).toContain('Sem dados até a Entrega 2');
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

describe('marco 2: simulado, ordem causal e reprovações sem motivo', () => {
  const T0 = Date.parse('2026-12-18T11:00:00Z');
  const at = (s) => new Date(T0 + s * 1000).toISOString();
  const simCtx = ctx({ runId: 9100, deployId: ev.deployId(9100, sha('7')), simulated: true });

  async function incidente() {
    const c = simCtx;
    return [
      await ev.deployStarted({ ctx: c, time: at(0), subject: SHA, data: { version: 'sandbox-inc', image_digest: null, source_commit: SHA, deploy_commit: sha('7'), scenario: 'incident' } }),
      await ev.canaryStep({ ctx: c, time: at(30), subject: SHA, data: { step: 1, weight: 20, analysis_status: 'failed' } }),
      // G9 gravado DEPOIS do fim (relatório no fim do e2e), mas a análise falhou em t=30s
      await ev.gateFinished({ ctx: c, time: at(60), subject: SHA, data: { gate: 'G9', status: 'fail', reason: 'erro máx. 59,3% (limite 5%), ROLLBACK', measured: 0.593, threshold: 0.05, error_signature: '53db466693189ef9', duration_s: 40, stage: 'deploy', evidence_url: null, occurred_at: at(30) } }),
      // abort no MESMO segundo da falha da análise: desempate põe a reprovação antes do rollback
      await ev.rollback({ ctx: c, time: at(30), subject: SHA, data: { from_version: sha('7').slice(0, 12), to_version: sha('6').slice(0, 12) } }),
      await ev.deployFinished({ ctx: c, time: at(45), subject: SHA, data: { result: 'aborted', lead_time_s: null, restored_at: at(40), started_at: at(0), error_rate: 0.593 } }),
    ];
  }

  beforeAll(async () => {
    const res = await post('/events', [
      ...(await incidente()),
      // histórico importado sem motivo (learning-data só guardou a assinatura)
      await gateEvent({ gate: 'G6', status: 'fail', reason: 'fail; motivo detalhado não registrado no learning-data', error_signature: 'fedcba9876543210', backfill: true }, { runId: 9101 }),
    ]);
    expect(res.status).toBe(202);
  });

  it('envelope: simulated=true aceito pelo schema; schemaversion continua "1"', async () => {
    const [e] = await rows("json_extract(event, '$.simulated') = 1 AND type = 'deploy.started'");
    expect(JSON.parse(e.event)).toMatchObject({ simulated: true, schemaversion: '1' });
    const bad = { ...(await incidente())[0], simulated: 'sim' };
    expect((await post('/events', [bad])).status).toBe(400);
  });

  it('append-only: o mesmo id sem simulated (outro corpo) recebe 409 e não muda a linha gravada', async () => {
    const [started] = await incidente();
    const real = { ...started };
    delete real.simulated;
    const res = await post('/events', [real]);
    expect(res.status).toBe(409);
    const [kept] = await rows('id = ?1', started.id);
    expect(JSON.parse(kept.event).simulated).toBe(true);
  });

  it('DORA: o rollback de teste fica fora da taxa de falha real e aparece em simulated', async () => {
    const d = await get('/api/dora?days=90');
    expect(d.totals).toMatchObject({ deployments: 4, failure: 1 });
    expect(d.simulated).toMatchObject({ deployments: 1, failure: 1, rollback: 1, time_to_restore: { samples: 1, median_minutes: 0.7 } });
    expect(d.events.find((e) => e.simulated)).toMatchObject({ id: simCtx.deployId, state: 'failure' });
    const { deploys } = await get('/api/deploys?days=90');
    expect(deploys.find((x) => x.deployid === simCtx.deployId)).toMatchObject({ simulated: true, result: 'aborted' });
    expect(deploys.filter((x) => x.simulated)).toHaveLength(1);
  });

  it('linha do tempo em ordem causal: análise falhou -> rollback -> fim, mesmo com o G9 gravado por último', async () => {
    const t = await get(`/api/deploys/${simCtx.deployId}`);
    // (gates do release do mesmo commit também entram, antes; aqui só os do run do incidente)
    expect(t.timeline.filter((e) => e.runid === 9100).map((e) => e.type)).toEqual(['deploy.started', 'deploy.canary.step', 'pipeline.gate.finished', 'deploy.rollback', 'deploy.finished']);
    const g9 = t.timeline.find((e) => e.type === 'pipeline.gate.finished' && e.runid === 9100);
    expect(g9.at).toBe(at(30)); // momento do fato
    expect(g9.time).toBe(at(60)); // momento da gravação (preservado)
    expect(t.timeline.filter((e) => e.runid === 9100).every((e) => e.simulated)).toBe(true);
    const ats = t.timeline.map((e) => Date.parse(e.at));
    expect([...ats].sort((a, b) => a - b)).toEqual(ats);
  });

  it('desempate no mesmo instante: gate.finished, depois rollback, depois finished', () => {
    const mk = (type, id, data = {}) => ({ type, id, time: at(10), data });
    const order = [mk('deploy.finished', 'c'), mk('deploy.rollback', 'b'), mk('pipeline.gate.finished', 'z', { occurred_at: at(10) })].sort(ev.causalCompare).map((e) => e.type);
    expect(order).toEqual(['pipeline.gate.finished', 'deploy.rollback', 'deploy.finished']);
    expect(ev.occurredAt(mk('pipeline.gate.finished', 'x', { occurred_at: 'inválido' }))).toBe(Date.parse(at(10)));
  });

  it('reprovações: só as com motivo em destaque; as antigas sem motivo agrupadas', async () => {
    const g = await get('/api/gates?days=90');
    expect(g.failures.every((f) => f.has_reason)).toBe(true);
    expect(g.failures.map((f) => f.gate)).toEqual(['G9', 'G2']);
    expect(g.failures[0]).toMatchObject({ simulated: true, at: at(30) });
    expect(g.failures_without_reason.count).toBe(1);
    expect(g.failures_without_reason.items[0]).toMatchObject({ gate: 'G6', has_reason: false });
  });

  it('regra de amostra pequena é uma constante só (14 dias, 10 deploys reais)', () => {
    expect(SMALL_SAMPLE).toEqual({ min_days: 14, min_real_deploys: 10 });
  });
});
