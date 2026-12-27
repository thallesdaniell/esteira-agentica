'use strict';

/**
 * Backfill (uma vez) da base de eventos com o histórico que já existe:
 *  - branch learning-data (data/gates.jsonl e data/deploys.jsonl, docs/learning-data.md);
 *  - docs/dora.json do branch dora (um evento por promoção assinada de env/sandbox,
 *    correções 14 e 15) ou, com --deployments github, a API de Deployments.
 * Puro (sem rede nem git): testado em test/scripts/backfill.test.js.
 *
 * Ids determinísticos: rodar de novo não duplica nada. Um gate do
 * learning-data recebe o MESMO id que o emit-event.js daria ao mesmo gate
 * (repo + run + tentativa + estágio + gate). Deploys do histórico usam
 * deployid "gh-<id do GitHub Deployment>"; promoção sem GitHub Deployment conhecido usa o
 * deployid do emissor (run + commit de promoção).
 *
 * Simulados: deploys (e o G9 do mesmo run) vindos de incident/<run> ou com
 * FAULT_RATE injetado levam simulated=true no envelope. Quem descobre isso é o
 * scripts/backfill-events.js (git: refs incident/* e deploy/rollout.yaml do
 * commit de ambiente); aqui chegam só os conjuntos simulatedRuns/simulatedCommits.
 *
 * Ordem causal: o G9 reprovado do histórico recebe occurred_at = instante do
 * abort do mesmo run (o learning-data não guardou a hora da análise; o abort é
 * o limite superior), para não aparecer depois do rollback na linha do tempo.
 */

const { shared } = require('./events');

const STAGES = new Set(['pr', 'release', 'deploy', 'local']);
const SHA_RE = /^[0-9a-f]{7,40}$/;

function iso(v) {
  return v && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null;
}

function parseJsonl(text) {
  return String(text || '')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

const wfName = (w) => (w ? (String(w).endsWith('.yml') ? w : `${w}.yml`) : null);
const https = (u) => (typeof u === 'string' && u.startsWith('https://') ? u : null);

const asSet = (v) => new Set([...(v || [])].map(String));

/** O deploy/gate veio de uma falha injetada? (run de incident/<run> ou commit de ambiente com FAULT_RATE) */
function simulatedOf({ runId, deployCommit }, { simulatedRuns, simulatedCommits }) {
  if (runId && simulatedRuns.has(String(runId))) return true;
  return Boolean(deployCommit) && [...simulatedCommits].some((c) => c.startsWith(deployCommit) || deployCommit.startsWith(c));
}

/** run_id -> aborted_at (ISO) das linhas "deploy" do learning-data com rollback. */
function abortedAtByRun(learningDeploys = []) {
  const out = {};
  for (const l of learningDeploys) if (l.kind === 'deploy' && l.run_id && iso(l.aborted_at)) out[String(l.run_id)] = iso(l.aborted_at);
  return out;
}

async function gateEventsFromLearning(lines, { thresholds = {}, simulatedRuns = [], simulatedCommits = [], abortedAt = {} } = {}) {
  const sim = { simulatedRuns: asSet(simulatedRuns), simulatedCommits: asSet(simulatedCommits) };
  const out = [];
  for (const l of lines) {
    if (l.kind !== 'gate' || !/^(G[1-9]|G10|W[1-3])$/.test(l.gate || '')) continue;
    const subject = l.source_commit || l.commit;
    if (!SHA_RE.test(subject || '') || !l.run_id) continue;
    const toolError = l.status === 'error';
    const status = toolError ? 'fail' : ['pass', 'fail', 'warn', 'skip'].includes(l.status) ? l.status : null;
    if (!status) continue;
    const passed = status === 'pass' || status === 'skip';
    const deployCommit = SHA_RE.test(l.deploy_commit || '') ? l.deploy_commit : null;
    const simulated = l.stage === 'deploy' && simulatedOf({ runId: l.run_id, deployCommit }, sim);
    const occurredAt = l.gate === 'G9' && status === 'fail' ? abortedAt[String(l.run_id)] : undefined;
    out.push(
      await shared.gateFinished({
        ctx: { repository: l.repository, workflow: wfName(l.workflow), runId: l.run_id, runAttempt: l.run_attempt || 1, pr: l.pr, simulated: simulated || undefined },
        time: l.date,
        subject,
        data: {
          gate: l.gate,
          status,
          reason: passed
            ? `${status} (importado do learning-data)`
            : `${toolError ? 'ferramenta falhou' : status}; motivo detalhado não registrado no learning-data (assinatura ${l.error_signature || 'n/d'}; ver evidência)`,
          measured: typeof l.measured_value === 'number' ? l.measured_value : null,
          threshold: thresholds[l.gate] ?? null,
          error_signature: /^[0-9a-f]{16}$/.test(l.error_signature || '') ? l.error_signature : null,
          duration_s: null,
          stage: STAGES.has(l.stage) ? l.stage : 'release',
          evidence_url: https(l.log_url),
          blocking: typeof l.blocking === 'boolean' ? l.blocking : undefined,
          tool_error: toolError || undefined,
          log_url: https(l.log_url),
          deploy_commit: deployCommit,
          occurred_at: occurredAt,
          backfill: true,
        },
      }),
    );
  }
  return out;
}

/**
 * Evento de docs/dora.json -> deployment de deployEventsFromHistory. Desde a correção 14 o id é o
 * commit da promoção assinada e o GitHub Deployment vem em deployment_id (null nas anteriores à
 * correção 13); antes, o id era o do GitHub Deployment.
 */
function fromDoraEvent(e) {
  if (!/^[0-9a-f]{40}$/.test(String(e.id))) return e;
  return { ...e, id: e.deployment_id ?? null, deploy_commit: e.id };
}

/**
 * Junta os deploys do histórico e as linhas "deploy" do learning-data pelo id do deployment ou,
 * sem ele, pelo run e commit de promoção.
 * deployments: [{ id, sha, created_at, state, rollback, at, started_at, aborted_at, restored_at, deploy_commit?, image?, run_id? }]
 *   (docs/dora.json "events" por fromDoraEvent, ou a API por normalizeApiDeployment)
 * leadHoursBySha: { sha: horas } (docs/dora.json "lead_times") ou firstCommitBySha (ISO).
 */
async function deployEventsFromHistory({ deployments = [], learningDeploys = [], leadHoursBySha = {}, firstCommitBySha = {}, repository = null, simulatedRuns = [], simulatedCommits = [] }) {
  const sim = { simulatedRuns: asSet(simulatedRuns), simulatedCommits: asSet(simulatedCommits) };
  const learn = new Map(learningDeploys.filter((l) => l.kind === 'deploy' && l.deployment_id).map((l) => [Number(l.deployment_id), l]));
  // docs/dora.json da fonte GitHub Deployments usa o id numérico; o da base de eventos, "gh-<id>"
  const byId = new Map();
  const noId = [];
  for (const d of deployments) {
    const same = d.id === null && [...learn].find(([, l]) => l.run_id === d.run_id && l.deploy_commit === d.deploy_commit);
    const id = d.id === null ? same && same[0] : Number(String(d.id).replace(/^gh-/, ''));
    if (Number.isFinite(id)) byId.set(id, d);
    else if (d.id === null && d.run_id && d.deploy_commit) noId.push([null, d]);
  }
  // deploys que só existem no learning-data (sem GitHub Deployment listado)
  for (const [id, l] of learn) {
    if (!byId.has(id)) {
      byId.set(id, {
        id,
        sha: l.source_commit || l.commit,
        state: l.status === 'success' ? 'success' : 'failure',
        rollback: l.status === 'rollback',
        at: l.date,
        started_at: l.started_at || null,
        aborted_at: l.aborted_at || null,
        restored_at: l.restored_at || null,
      });
    }
  }
  const out = [];
  for (const [id, d] of [...[...byId].sort((a, b) => a[0] - b[0]), ...noId]) {
    const l = learn.get(id) || {};
    const sha = l.source_commit || d.sha || l.commit;
    if (!SHA_RE.test(sha || '')) continue;
    const deployCommit = SHA_RE.test(l.deploy_commit || '') ? l.deploy_commit : SHA_RE.test(d.deploy_commit || '') ? d.deploy_commit : null;
    const image = l.image || d.image || null;
    const digest = image && /@(sha256:[0-9a-f]{64})$/.exec(image);
    const runId = l.run_id || d.run_id;
    const simulated = d.simulated === true || simulatedOf({ runId, deployCommit }, sim) || /^incident\b/i.test(d.description || '');
    const ctx = { repository: l.repository || repository, workflow: wfName(l.workflow) || 'release.yml', runId, runAttempt: l.run_attempt || 1, deployId: id === null ? shared.deployId(runId, deployCommit) : `gh-${id}`, simulated: simulated || undefined };
    const startedAt = iso(l.started_at) || iso(d.started_at) || iso(d.created_at) || iso(d.at);
    const finishedAt = iso(d.at) || iso(l.date);
    const restoredAt = iso(l.restored_at) || iso(d.restored_at);
    const abortedAt = iso(l.aborted_at) || iso(d.aborted_at);
    const rollback = Boolean(d.rollback) || l.status === 'rollback';
    const result = d.state === 'success' ? 'success' : rollback ? 'aborted' : 'failure';
    const rate = typeof l.measured_value === 'number' ? Math.min(1, Math.max(0, l.measured_value)) : null;
    let lead = null;
    if (result === 'success') {
      if (typeof leadHoursBySha[sha] === 'number') lead = Math.round(leadHoursBySha[sha] * 3600);
      else if (firstCommitBySha[sha] && finishedAt) lead = Math.max(0, Math.round((Date.parse(finishedAt) - Date.parse(firstCommitBySha[sha])) / 1000));
    }
    out.push(
      await shared.deployStarted({
        ctx,
        time: startedAt || finishedAt,
        subject: sha,
        data: { version: `sandbox-${sha.slice(0, 7)}`, image_digest: digest ? digest[1] : null, image, source_commit: sha, deploy_commit: deployCommit, github_deployment_id: id ?? undefined, backfill: true },
      }),
    );
    if (d.state !== 'success' && d.state !== 'failure') continue; // ainda em andamento: só o início
    if (rollback) {
      out.push(
        await shared.rollback({
          ctx,
          time: abortedAt || restoredAt || finishedAt,
          subject: sha,
          data: { trigger: 'G9', threshold: shared.ERROR_RATE_LIMIT, from_version: (deployCommit || sha).slice(0, 12), to_version: 'versão estável anterior', backfill: true },
        }),
      );
    }
    out.push(
      await shared.deployFinished({
        ctx,
        time: finishedAt,
        subject: sha,
        data: {
          result,
          lead_time_s: lead,
          restored_at: restoredAt,
          started_at: startedAt,
          duration_s: startedAt && finishedAt ? Math.max(0, Math.round((Date.parse(finishedAt) - Date.parse(startedAt)) / 1000)) : null,
          error_rate: rate,
          source_commit: sha,
          github_deployment_id: id ?? undefined,
          log_url: https(l.log_url),
          observed_by: 'backfill',
          backfill: true,
        },
      }),
    );
  }
  return out;
}

function stamp(description, key) {
  const m = new RegExp(`${key}=(\\S+)`).exec(description || '');
  return m ? iso(m[1]) : null;
}

/** Desfecho de um GitHub Deployment: último status terminal; null = sem desfecho. */
function apiOutcome(d) {
  const last = (d.statuses || [])
    .filter((s) => ['success', 'failure', 'error'].includes(s.state))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
    .at(-1);
  if (!last) return null;
  const ok = last.state === 'success';
  return { state: ok ? 'success' : 'failure', rollback: !ok && /rollback/i.test(last.description || ''), at: last.created_at, started_at: d.created_at, aborted_at: stamp(last.description, 'aborted_at'), restored_at: stamp(last.description, 'restored_at') };
}

/** GitHub Deployment da API (com statuses) -> formato de deployEventsFromHistory. */
function normalizeApiDeployment(d) {
  const o = apiOutcome(d) || {};
  return {
    id: d.id,
    sha: (d.payload && d.payload.source_sha) || d.sha,
    deploy_commit: d.payload && d.payload.deploy_commit,
    image: d.payload && d.payload.image,
    created_at: d.created_at,
    description: d.description || undefined,
    state: o.state || null,
    rollback: Boolean(o.rollback),
    at: o.at || null,
    started_at: o.started_at || d.created_at,
    aborted_at: o.aborted_at || null,
    restored_at: o.restored_at || null,
  };
}

module.exports = { parseJsonl, fromDoraEvent, gateEventsFromLearning, deployEventsFromHistory, normalizeApiDeployment, abortedAtByRun, simulatedOf };
