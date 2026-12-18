'use strict';

const { errorSignature } = require('./signature');

/**
 * Dados de aprendizado (entrada da IA na Entrega 2/3): uma linha JSON por
 * resultado de gate ou desfecho de deploy, append-only no branch learning-data.
 * Schema documentado em docs/learning-data.md.
 */

const LEARNING_SCHEMA_VERSION = '1.1'; // 1.1: source_commit, deploy_commit, started_at/aborted_at/restored_at
const FILES = { gate: 'data/gates.jsonl', deploy: 'data/deploys.jsonl' };
const DEPLOY_STATUSES = new Set(['success', 'failure', 'rollback']);

/** ISO-8601 ou null (string vazia / "?" viram null). */
function isoOrNull(v) {
  if (!v || !Number.isFinite(Date.parse(v))) return null;
  return new Date(Date.parse(v)).toISOString();
}

/**
 * source_commit: o código (commit da main avaliado pelos gates).
 * deploy_commit: o commit de promoção em env/sandbox (o que o Argo CD aplica);
 * null quando o evento não chegou a ser promovido (ex.: gate reprovado).
 */
function gateRecord(report, now = new Date(), { sourceCommit, deployCommit } = {}) {
  const c = report.context || {};
  return {
    schema_version: LEARNING_SCHEMA_VERSION,
    kind: 'gate',
    date: now.toISOString(),
    repository: c.repository,
    commit: c.commit,
    source_commit: sourceCommit || c.source_commit || c.commit || null,
    deploy_commit: deployCommit || c.deploy_commit || null,
    pr: c.pr,
    workflow: c.workflow,
    stage: report.stage,
    run_id: c.run_id,
    run_attempt: c.run_attempt,
    gate: report.gate,
    blocking: report.blocking,
    status: report.status,
    measured_value: report.measured ? report.measured.value : null,
    error_signature: report.error_signature || null,
    log_url: report.log_url || null,
  };
}

function deployRecord(opts, now = new Date()) {
  if (!DEPLOY_STATUSES.has(opts.status)) {
    throw new Error(`status de deploy inválido: ${opts.status} (use success|failure|rollback)`);
  }
  const message = opts.message || '';
  return {
    schema_version: LEARNING_SCHEMA_VERSION,
    kind: 'deploy',
    date: now.toISOString(),
    repository: opts.repository || null,
    commit: opts.commit || opts.sourceCommit || null,
    source_commit: opts.sourceCommit || opts.commit || null,
    deploy_commit: opts.deployCommit || null,
    pr: opts.pr ? Number(opts.pr) : null,
    workflow: opts.workflow || null,
    stage: 'deploy',
    run_id: opts.runId ? Number(opts.runId) : null,
    run_attempt: opts.runAttempt ? Number(opts.runAttempt) : null,
    gate: 'G9',
    blocking: true,
    status: opts.status,
    measured_value: opts.value === undefined || opts.value === null || opts.value === '' ? null : Number(opts.value),
    error_signature: opts.status === 'success' ? null : errorSignature(message || `deploy ${opts.status}`),
    deployment_id: opts.deploymentId ? Number(opts.deploymentId) : null,
    // tempo de restauração (DORA): de started_at (a versão ruim começou a receber
    // tráfego) até restored_at (Argo Rollouts concluiu o rollback para a estável)
    started_at: isoOrNull(opts.startedAt),
    aborted_at: isoOrNull(opts.abortedAt),
    restored_at: isoOrNull(opts.restoredAt),
    image: opts.image || null,
    log_url: opts.logUrl || null,
  };
}

function toJsonl(records) {
  return records.map((r) => JSON.stringify(r)).join('\n') + (records.length ? '\n' : '');
}

/** Agrupa registros pelo arquivo de destino. */
function groupByFile(records) {
  const out = {};
  for (const r of records) {
    const file = FILES[r.kind];
    (out[file] = out[file] || []).push(r);
  }
  return out;
}

/**
 * Publica com retry: a cada tentativa refaz o estado a partir do remoto
 * (fetch + reset, equivalente a um rebase das nossas linhas sobre o topo
 * atual) e reaplica o append. Assim duas execuções concorrentes nunca geram
 * conflito de merge no fim do arquivo: a perdedora do push só tenta de novo.
 *
 * ops: { sync(), append(groups), commit(msg), push() -> boolean, sleep(ms) }
 */
async function publishWithRetry(ops, groups, { attempts = 6, baseDelayMs = 500, message = 'learning-data' } = {}) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    await ops.sync();
    await ops.append(groups);
    await ops.commit(message);
    if (await ops.push()) return attempt;
    const delay = baseDelayMs * 2 ** (attempt - 1) + Math.floor(Math.random() * baseDelayMs);
    await ops.sleep(delay);
  }
  throw new Error(`não consegui publicar em learning-data após ${attempts} tentativas`);
}

module.exports = { LEARNING_SCHEMA_VERSION, FILES, isoOrNull, gateRecord, deployRecord, toJsonl, groupByFile, publishWithRetry };
