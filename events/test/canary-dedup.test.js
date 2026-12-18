import { describe, expect, it } from 'vitest';
import * as ev from '../src/lib/events.js';
import { deployCtx, DEPLOY_SHA, post, rows, SHA } from './helpers.js';

const STEPS = [
  { setWeight: 20 }, { pause: { duration: '10s' } }, { analysis: {} },
  { setWeight: 50 }, { pause: { duration: '10s' } }, { analysis: {} },
  { setWeight: 100 }, { analysis: {} },
];

function argoBody(runId, trigger, status = {}) {
  const c = deployCtx(runId);
  return {
    trigger,
    rollout: 'web',
    namespace: 'sandbox',
    context: { deployId: c.deployId, runId: String(runId), runAttempt: '1', repository: c.repository, workflow: c.workflow, sourceCommit: SHA, deployCommit: DEPLOY_SHA },
    status: { currentStepIndex: 3, phase: 'Progressing', stableRS: 'aaa111', currentPodHash: 'bbb222', ...status },
    steps: STEPS,
  };
}

const e2eStep = (runId, weight, over = {}) =>
  ev.canaryStep({ ctx: deployCtx(runId), time: '2026-12-18T11:00:30Z', subject: SHA, data: { step: [20, 50, 100].indexOf(weight) + 1, weight, analysis_status: 'successful', error_rate: 0.004, healthz: 'ok', threshold: 0.05, analysis_run: 'web-x-3', observed_by: 'e2e', ...over } });

describe('deduplicação entre as duas fontes do canary (Argo notifications + e2e)', () => {
  it('mesmo id nas duas fontes; e2e depois do Argo enriquece (taxa de erro) sem duplicar', async () => {
    const run = 3001;
    const r1 = await post('/hooks/argo-rollouts', argoBody(run, 'on-rollout-step-completed'));
    expect(await r1.json()).toMatchObject({ accepted: 1, written: 1 });
    const step = await e2eStep(run, 20);
    const r2 = await post('/events', step);
    expect((await r2.json()).written).toBe(1);
    const got = await rows("deployid = ?1 AND type = 'deploy.canary.step'", deployCtx(run).deployId);
    expect(got).toHaveLength(1);
    expect(got[0].id).toBe(step.id);
    expect(JSON.parse(got[0].event).data).toMatchObject({ error_rate: 0.004, healthz: 'ok', observed_by: 'e2e' });
  });

  it('Argo depois do e2e é ignorado (a cópia menos completa não substitui)', async () => {
    const run = 3002;
    const step = await e2eStep(run, 20);
    await post('/events', step);
    const r = await post('/hooks/argo-rollouts', argoBody(run, 'on-rollout-step-completed'));
    expect(await r.json()).toMatchObject({ accepted: 1, written: 0, ignored: 1 });
    const got = await rows('id = ?1', step.id);
    expect(got).toHaveLength(1);
    expect(JSON.parse(got[0].event).data.observed_by).toBe('e2e');
  });

  it('análise reprovada + abort: um canary.step e um rollback, com a taxa que disparou', async () => {
    const run = 3003;
    const c = deployCtx(run);
    await post('/hooks/argo-rollouts', argoBody(run, 'on-analysis-run-failed', { currentStepIndex: 5 }));
    await post('/hooks/argo-rollouts', argoBody(run, 'on-rollout-aborted', { abort: true, abortedAt: '2026-12-18T11:01:59Z', message: 'RolloutAborted: metric "error-rate" assessed Failed' }));
    const failed = await e2eStep(run, 50, { analysis_status: 'failed', error_rate: 0.593, healthz: 'ok' });
    const rb = await ev.rollback({ ctx: c, time: '2026-12-18T11:02:03Z', subject: SHA, data: { trigger: 'G9', error_rate: 0.593, threshold: 0.05, from_version: DEPLOY_SHA.slice(0, 12), to_version: 'c'.repeat(12), restored_at: '2026-12-18T11:02:03Z', aborted_at: '2026-12-18T11:01:59Z', started_at: '2026-12-18T11:01:23Z', observed_by: 'e2e' } });
    await post('/events', [failed, rb]);
    const steps = await rows("deployid = ?1 AND type = 'deploy.canary.step'", c.deployId);
    const rbs = await rows("deployid = ?1 AND type = 'deploy.rollback'", c.deployId);
    expect(steps).toHaveLength(1);
    expect(rbs).toHaveLength(1);
    expect(JSON.parse(rbs[0].event).data).toMatchObject({ error_rate: 0.593, threshold: 0.05, restored_at: '2026-12-18T11:02:03Z' });
  });

  it('on-rollout-completed vira deploy.finished e o e2e (com lead time) substitui', async () => {
    const run = 3004;
    const c = deployCtx(run);
    await post('/hooks/argo-rollouts', argoBody(run, 'on-rollout-completed', { currentStepIndex: 8, phase: 'Healthy' }));
    const fin = await ev.deployFinished({ ctx: c, time: '2026-12-18T11:05:00Z', subject: SHA, data: { result: 'success', lead_time_s: 900, restored_at: null, started_at: '2026-12-18T11:01:00Z', observed_by: 'e2e' } });
    await post('/events', fin);
    const got = await rows("deployid = ?1 AND type = 'deploy.finished'", c.deployId);
    expect(got).toHaveLength(1);
    expect(JSON.parse(got[0].event).data.lead_time_s).toBe(900);
  });

  it('ignora: sem deployId no contexto, passo que não é análise, gatilho desconhecido; exige token', async () => {
    const run = 3005;
    const semCtx = argoBody(run, 'on-rollout-step-completed');
    semCtx.context.deployId = '';
    expect(await (await post('/hooks/argo-rollouts', semCtx)).json()).toMatchObject({ accepted: 0 });
    expect(await (await post('/hooks/argo-rollouts', argoBody(run, 'on-rollout-step-completed', { currentStepIndex: 1 }))).json()).toMatchObject({ accepted: 0 });
    expect(await (await post('/hooks/argo-rollouts', argoBody(run, 'on-rollout-paused'))).json()).toMatchObject({ accepted: 0 });
    expect((await post('/hooks/argo-rollouts', argoBody(run, 'on-rollout-completed'), null)).status).toBe(401);
    expect((await post('/hooks/argo-rollouts', '{x')).status).toBe(400);
  });

  it('peso do passo e ids determinísticos', async () => {
    expect(ev.weightAt(STEPS, 2)).toBe(20);
    expect(ev.weightAt(STEPS, 5)).toBe(50);
    expect(ev.weightAt(STEPS, 7)).toBe(100);
    expect(ev.weightAt([], 3)).toBeNull();
    expect(await ev.eventId('a', 1)).toBe(await ev.eventId('a', '1'));
    expect(await ev.eventId('a', 1)).not.toBe(await ev.eventId('a', 2));
    expect(() => ev.deployId(null, 'x')).toThrow();
    expect(ev.completeness({ a: null, b: [1, null, { c: 2 }] })).toBe(2);
  });
});
