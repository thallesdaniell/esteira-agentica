import { describe, expect, it } from 'vitest';
import * as ev from '../src/lib/events.js';
import { call, deployCtx, DEPLOY_SHA, login, post, repeats, rows, SHA } from './helpers.js';

// As duas fontes do canary: Argo Rollouts notifications (POST /hooks/argo-rollouts, canal argo-hook)
// e o observador do runner no e2e (POST /events, canal api). Mesmo fato = mesmo id E mesmo corpo,
// então a segunda cópia é uma duplicata ignorada (registrada em event_repeats), nunca um 409.

const STABLE_SHA = 'c'.repeat(40);
const STEPS = [
  { setWeight: 20 }, { pause: { duration: '10s' } }, { analysis: {} },
  { setWeight: 50 }, { pause: { duration: '10s' } }, { analysis: {} },
  { setWeight: 100 }, { analysis: {} },
];

function argoBody(runId, trigger, status = {}, ctxOver = {}) {
  const c = deployCtx(runId);
  return {
    trigger,
    rollout: 'web',
    namespace: 'sandbox',
    context: { deployId: c.deployId, runId: String(runId), runAttempt: '1', repository: c.repository, workflow: c.workflow, sourceCommit: SHA, deployCommit: DEPLOY_SHA, stableCommit: STABLE_SHA, ...ctxOver },
    status: { currentStepIndex: 3, phase: 'Progressing', stableRS: 'aaa111', currentPodHash: 'bbb222', ...status },
    steps: STEPS,
  };
}

/** O que o runner grava para uma etapa (scripts/emit-event.js canary): o fato + a medição. */
async function runnerStep(runId, weight, { status = 'successful', errorRate = 0.004, time = '2026-12-18T11:00:30Z' } = {}) {
  const c = deployCtx(runId);
  const m = { step: [20, 50, 100].indexOf(weight) + 1, weight, analysis_status: status, error_rate: errorRate, healthz: 'ok', threshold: 0.05, analysis_run: `web-x-${weight}` };
  return [await ev.canaryStep({ ctx: c, time, subject: SHA, data: m }), await ev.canaryMeasured({ ctx: c, time, subject: SHA, data: m })];
}

describe('duas fontes do canary (Argo notifications + runner): mesmo id e mesmo corpo', () => {
  it('Argo primeiro: a cópia do runner é duplicata; a medição é um evento novo que aponta para a etapa', async () => {
    const run = 3001;
    const r1 = await post('/hooks/argo-rollouts', argoBody(run, 'on-rollout-step-completed'));
    expect(r1.status).toBe(202);
    expect(await r1.json()).toMatchObject({ accepted: 1, written: 1, ignored: 0 });
    const [step, measured] = await runnerStep(run, 20);
    const r2 = await post('/events', [step, measured]);
    expect(r2.status).toBe(202);
    expect(await r2.json()).toEqual({ accepted: 2, written: 1, ignored: 1 });
    const got = await rows("deployid = ?1 AND type = 'deploy.canary.step'", deployCtx(run).deployId);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ id: step.id, channel: 'argo-hook', body_hash: await ev.bodyHash(step) });
    expect((await repeats(step.id)).map((r) => [r.outcome, r.channel])).toEqual([['duplicate', 'api']]);
    expect(measured.data.step_event_id).toBe(step.id);
  });

  it('runner primeiro: a notificação do Argo é a duplicata ignorada', async () => {
    const run = 3002;
    const [step, measured] = await runnerStep(run, 20);
    await post('/events', [step, measured]);
    const r = await post('/hooks/argo-rollouts', argoBody(run, 'on-rollout-step-completed'));
    expect(r.status).toBe(202);
    expect(await r.json()).toMatchObject({ accepted: 1, written: 0, ignored: 1, trigger: 'on-rollout-step-completed' });
    expect((await rows('id = ?1', step.id))[0].channel).toBe('api');
    expect((await repeats(step.id)).map((r) => [r.outcome, r.channel])).toEqual([['duplicate', 'argo-hook']]);
  });

  it('incidente: análise reprovada + abort pelas duas fontes, taxa e restored_at no deploy.finished do runner', async () => {
    const run = 3003;
    const c = deployCtx(run);
    expect((await post('/hooks/argo-rollouts', argoBody(run, 'on-analysis-run-failed', { currentStepIndex: 5 }))).status).toBe(202);
    expect((await post('/hooks/argo-rollouts', argoBody(run, 'on-rollout-aborted', { abort: true, abortedAt: '2026-12-18T11:01:59Z' }))).status).toBe(202);
    const [failed, measured] = await runnerStep(run, 50, { status: 'failed', errorRate: 0.593 });
    const rb = await ev.rollback({ ctx: c, time: '2026-12-18T11:02:01Z', subject: SHA, data: { trigger: 'G9', threshold: 0.05, from_version: DEPLOY_SHA.slice(0, 12), to_version: STABLE_SHA.slice(0, 12) } });
    const fin = await ev.deployFinished({ ctx: c, time: '2026-12-18T11:02:30Z', subject: SHA, data: { result: 'aborted', lead_time_s: null, restored_at: '2026-12-18T11:02:03Z', started_at: '2026-12-18T11:01:23Z', error_rate: 0.593, observed_by: 'e2e' } });
    const res = await post('/events', [failed, measured, rb, fin]);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ accepted: 4, written: 2, ignored: 2 });
    const rbs = await rows("deployid = ?1 AND type = 'deploy.rollback'", c.deployId);
    expect(rbs).toHaveLength(1);
    expect(rbs[0].time).toBe('2026-12-18T11:01:59.000Z'); // instante do abort, da 1ª cópia (Argo)
    expect(fin.data.rollback_event_id).toBe(rb.id);

    const cookie = await login();
    const t = await (await call(`/api/deploys/${c.deployId}`, { headers: { cookie } })).json();
    const tlRb = t.timeline.find((e) => e.type === 'deploy.rollback');
    expect(tlRb.outcome).toMatchObject({ error_rate: 0.593, restored_at: '2026-12-18T11:02:03Z', finished_id: fin.id });
    expect(t.timeline.find((e) => e.type === 'deploy.canary.step').measured).toMatchObject({ error_rate: 0.593 });

    const d = await (await call(`/api/deploys/${c.deployId}/deliveries`, { headers: { cookie } })).json();
    expect(d).toMatchObject({ deployid: c.deployId, duplicates: 2, conflicts: 0 });
    const byType = Object.fromEntries(d.events.map((e) => [e.type, e]));
    expect(byType['deploy.rollback']).toMatchObject({ channel: 'argo-hook', repeats: [{ outcome: 'duplicate', channel: 'api' }] });
    expect(byType['deploy.canary.step']).toMatchObject({ channel: 'argo-hook', repeats: [{ outcome: 'duplicate', channel: 'api' }] });
    expect(byType['deploy.finished']).toMatchObject({ channel: 'api', repeats: [] });
    expect((await call('/api/deploys/nao-existe/deliveries', { headers: { cookie } })).status).toBe(404);
  });

  it('corpo diferente para o mesmo fato vira 409 também no hook (ex.: contexto do Argo com outro workflow)', async () => {
    const run = 3006;
    const [step] = await runnerStep(run, 20);
    await post('/events', step);
    const res = await post('/hooks/argo-rollouts', argoBody(run, 'on-rollout-step-completed', {}, { workflow: 'outro.yml' }));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ written: 0, conflicts: [{ id: step.id, type: 'deploy.canary.step' }] });
    expect((await repeats(step.id))[0]).toMatchObject({ outcome: 'conflict', channel: 'argo-hook' });
  });

  it('on-analysis-run-error vira etapa com analysis_status error', async () => {
    const r = await post('/hooks/argo-rollouts', argoBody(3007, 'on-analysis-run-error', { currentStepIndex: 2 }));
    expect(await r.json()).toMatchObject({ accepted: 1, written: 1 });
    const [got] = await rows("deployid = ?1 AND type = 'deploy.canary.step'", deployCtx(3007).deployId);
    expect(JSON.parse(got.event).data).toEqual({ step: 1, weight: 20, analysis_status: 'error', threshold: 0.05 });
  });

  it('ignora: sem deployId, passo que não é análise, abort sem stableCommit, completed (só o runner grava o fim); exige token', async () => {
    const run = 3005;
    const semCtx = argoBody(run, 'on-rollout-step-completed');
    semCtx.context.deployId = '';
    expect(await (await post('/hooks/argo-rollouts', semCtx)).json()).toMatchObject({ accepted: 0 });
    expect(await (await post('/hooks/argo-rollouts', argoBody(run, 'on-rollout-step-completed', { currentStepIndex: 1 }))).json()).toMatchObject({ accepted: 0 });
    expect(await (await post('/hooks/argo-rollouts', argoBody(run, 'on-rollout-aborted', {}, { stableCommit: '' }))).json()).toMatchObject({ accepted: 0 });
    expect(await (await post('/hooks/argo-rollouts', argoBody(run, 'on-rollout-completed', { phase: 'Healthy' }))).json()).toMatchObject({ accepted: 0 });
    expect(await (await post('/hooks/argo-rollouts', argoBody(run, 'on-rollout-paused'))).json()).toMatchObject({ accepted: 0 });
    expect((await post('/hooks/argo-rollouts', argoBody(run, 'on-rollout-aborted'), null)).status).toBe(401);
    expect((await post('/hooks/argo-rollouts', '{x')).status).toBe(400);
  });

  it('peso do passo, ids determinísticos e corpo canônico (sem time, chaves em qualquer ordem)', async () => {
    expect(ev.weightAt(STEPS, 2)).toBe(20);
    expect(ev.weightAt(STEPS, 5)).toBe(50);
    expect(ev.weightAt(STEPS, 7)).toBe(100);
    expect(ev.weightAt([], 3)).toBeNull();
    expect(await ev.eventId('a', 1)).toBe(await ev.eventId('a', '1'));
    expect(await ev.eventId('a', 1)).not.toBe(await ev.eventId('a', 2));
    expect(() => ev.deployId(null, 'x')).toThrow();
    const [step] = await runnerStep(1, 20);
    const reordered = Object.fromEntries(Object.entries({ ...step, time: '2030-01-01T00:00:00Z' }).reverse());
    expect(await ev.bodyHash(reordered)).toBe(await ev.bodyHash(step));
    expect(await ev.bodyHash({ ...step, data: { ...step.data, threshold: 0.1 } })).not.toBe(await ev.bodyHash(step));
    expect(ev.canonicalJson({ b: [1, { d: 1, c: undefined }], a: null })).toBe('{"a":null,"b":[1,{"d":1}]}');
  });
});
