#!/usr/bin/env node
/**
 * Eventos de EXEMPLO para o ambiente local (wrangler dev): um PR com G2
 * reprovado, um release com canary 20/50/100 aprovado e um incidente com
 * rollback (inclui a duplicata do Argo Rollouts notifications, que é ignorada).
 *
 *   EVENTS_URL=http://127.0.0.1:8787 EVENTS_TOKEN=... node events/scripts/sample-events.js
 * Marcados com runid >= 900000000 e repositório "exemplo/esteira-agentica".
 * Rode UMA vez por base: os horários são relativos a agora, então uma 2ª rodada
 * gera os mesmos ids com outro conteúdo e a base responde 409 (append-only).
 */
import * as ev from '../src/lib/events.js';

const url = (process.env.EVENTS_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const token = process.env.EVENTS_TOKEN;
if (!token) throw new Error('EVENTS_TOKEN obrigatório');
const repo = 'exemplo/esteira-agentica';
const now = Date.now();
const at = (minAgo) => new Date(now - minAgo * 60000).toISOString();
const hex = (c, n = 40) => c.repeat(n);

async function send(path, body) {
  const res = await fetch(`${url}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const out = await res.json();
  console.log(`${path} -> ${res.status} ${JSON.stringify(out)}`);
  if (!res.ok) process.exitCode = 1;
}

const gate = (ctx, minAgo, sha, data) =>
  ev.gateFinished({ ctx, time: at(minAgo), subject: sha, data: { measured: null, threshold: null, error_signature: null, duration_s: 3.1, evidence_url: `https://github.com/${repo}/actions/runs/${ctx.runId}`, ...data } });

// 1) PR #12: G2 reprovado
const pr = { repository: repo, workflow: 'pr.yml', runId: 900000001, runAttempt: 1, pr: 12 };
const prSha = hex('1');
const prEvents = [
  await gate(pr, 180, prSha, { gate: 'G1', status: 'pass', reason: '61/61 testes passando', measured: 61, threshold: 'todos os testes passando', stage: 'pr' }),
  await gate(pr, 180, prSha, { gate: 'G2', status: 'fail', reason: '2 erro(s): no-unused-vars src/server.js; eqeqeq src/loadgen.js', measured: 2, threshold: 'eslint sem nenhum erro', error_signature: 'a1b2c3d4e5f60718', stage: 'pr' }),
  await gate(pr, 180, prSha, { gate: 'G3', status: 'pass', reason: 'cobertura 93.4%', measured: 93.4, threshold: 80, stage: 'pr' }),
  await gate(pr, 180, prSha, { gate: 'G6', status: 'pass', reason: '0 segredo(s)', measured: 0, threshold: 'gitleaks sem achados', stage: 'pr' }),
  await ev.runFinished({ ctx: pr, time: at(178), subject: prSha, data: { workflow: 'pr.yml', conclusion: 'failure', duration_s: 212 } }),
];

// 2) release com canary aprovado
async function release(runId, minAgo, sha, deploySha, { fail = false } = {}) {
  const c = { repository: repo, workflow: 'release.yml', runId, runAttempt: 1 };
  const d = { ...c, deployId: ev.deployId(runId, deploySha) };
  const out = [];
  for (const [g, m, r] of [['G1', 61, '61/61 testes passando'], ['G3', 93.4, 'cobertura 93.4%'], ['G7', 0, '0 violação(ões)'], ['G8', 0, '0 vulnerabilidade(s) HIGH/CRITICAL']]) {
    out.push(await gate(c, minAgo, sha, { gate: g, status: 'pass', reason: r, measured: m, threshold: g === 'G3' ? 80 : null, stage: 'release', deploy_commit: deploySha }));
  }
  out.push(await ev.deployStarted({ ctx: d, time: at(minAgo - 2), subject: sha, data: { version: `sandbox-${sha.slice(0, 7)}`, image_digest: `sha256:${hex('e', 64)}`, image: `ghcr.io/${repo}@sha256:${hex('e', 64)}`, source_commit: sha, deploy_commit: deploySha, scenario: fail ? 'incident' : 'release' } }));
  const steps = fail ? [[20, 'successful', 0.012], [50, 'failed', 0.593]] : [[20, 'successful', 0.004], [50, 'successful', 0.006], [100, 'successful', 0.003]];
  for (const [i, [w, s, r]] of steps.entries()) {
    const m = { step: i + 1, weight: w, analysis_status: s, error_rate: r, healthz: 'ok', threshold: 0.05, analysis_run: `web-${i + 1}` };
    out.push(await ev.canaryStep({ ctx: d, time: at(minAgo - 3 - i), subject: sha, data: m }));
    out.push(await ev.canaryMeasured({ ctx: d, time: at(minAgo - 3 - i), subject: sha, data: m }));
  }
  const started = at(minAgo - 3);
  if (fail) {
    out.push(await gate({ ...c, workflow: 'e2e-cluster.yml' }, minAgo - 5, sha, { gate: 'G9', status: 'fail', reason: 'erro máx. 59.30% (limite 5%), ROLLBACK: passo 2: métrica error-rate failed', measured: 0.593, threshold: 0.05, stage: 'deploy', error_signature: '53db466693189ef9', deploy_commit: deploySha }));
    out.push(await ev.rollback({ ctx: d, time: at(minAgo - 4.9), subject: sha, data: { trigger: 'G9', threshold: 0.05, from_version: deploySha.slice(0, 12), to_version: hex('9', 12) } }));
    out.push(await ev.deployFinished({ ctx: d, time: at(minAgo - 5), subject: sha, data: { result: 'aborted', lead_time_s: null, restored_at: at(minAgo - 5), started_at: started, error_rate: 0.593, observed_by: 'e2e' } }));
  } else {
    out.push(await gate({ ...c, workflow: 'e2e-cluster.yml' }, minAgo - 7, sha, { gate: 'G9', status: 'pass', reason: 'erro máx. 0.60% (limite 5%), 0 falha(s) de /healthz, 3 análise(s)', measured: 0.006, threshold: 0.05, stage: 'deploy', deploy_commit: deploySha }));
    out.push(await ev.deployFinished({ ctx: d, time: at(minAgo - 7), subject: sha, data: { result: 'success', lead_time_s: 2400, restored_at: null, started_at: started, error_rate: 0.006, observed_by: 'e2e' } }));
  }
  out.push(await ev.runFinished({ ctx: c, time: at(minAgo - 8), subject: sha, data: { workflow: 'release.yml', conclusion: fail ? 'failure' : 'success', duration_s: 640 } }));
  return { events: out, d };
}

await send('/events', prEvents);
const ok = await release(900000002, 120, hex('2'), hex('3'));
await send('/events', ok.events);
const bad = await release(900000003, 60, hex('4'), hex('5'), { fail: true });
// o runner grava o incidente; o Argo Rollouts notifications manda os mesmos fatos (mesmo id e
// corpo): duplicatas ignoradas, registradas em event_repeats (canal argo-hook)
const argo = (trigger, status) => ({
  trigger, rollout: 'web', namespace: 'sandbox',
  context: { deployId: bad.d.deployId, runId: String(bad.d.runId), runAttempt: '1', repository: repo, workflow: 'release.yml', sourceCommit: hex('4'), deployCommit: hex('5'), stableCommit: hex('9') },
  status: { currentStepIndex: 5, phase: 'Degraded', stableRS: '9999', currentPodHash: '5555', ...status },
  steps: [{ setWeight: 20 }, { pause: {} }, { analysis: {} }, { setWeight: 50 }, { pause: {} }, { analysis: {} }, { setWeight: 100 }, { analysis: {} }],
});
await send('/events', bad.events);
await send('/hooks/argo-rollouts', argo('on-analysis-run-failed', {}));
await send('/hooks/argo-rollouts', argo('on-rollout-aborted', { abort: true, abortedAt: at(54.9), message: 'RolloutAborted' }));
