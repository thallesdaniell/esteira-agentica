'use strict';

const { errorSignature } = require('./signature');

/**
 * Dados de aprendizado (entrada da IA na Entrega 2/3): uma linha JSON por
 * resultado de gate ou desfecho de deploy, append-only no branch learning-data.
 * Schema documentado em docs/learning-data.md.
 */

// 1.1: source_commit, deploy_commit, started_at/aborted_at/restored_at
// 1.2: status "inconsistent" (+ reported_status, inconsistency), simulated, note
const LEARNING_SCHEMA_VERSION = '1.2';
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

/**
 * Antes de gravar, o status de uma linha do G9 (gate G9 ou deploy) é recalculado a
 * partir de measured_value (taxa de erro máxima medida no canary) e do limite
 * (policy/data/g9.json max_error_rate). Se a linha diz que passou mas a medição
 * passou do limite, ela é gravada como status "inconsistent" (com o status
 * declarado em reported_status) e o DORA a conta como falha.
 *
 * Caso real: incidente 50450203619 (revalidação 3 do QA) gravou deploy "success"
 * com measured_value 0.5833: o G9 tinha sido neutralizado e o canary com 58% de
 * erro chegou a 100%. A direção contrária (falha com medição abaixo do limite)
 * não é inconsistente: o G9 também reprova por /healthz e por medição com erro.
 */
const PASS_STATUSES = { deploy: ['success'], gate: ['pass', 'warn'] };

function reconcile(record, { maxErrorRate } = {}) {
  if (!record || record.gate !== 'G9') return record;
  if (typeof maxErrorRate !== 'number' || !Number.isFinite(maxErrorRate)) return record;
  const m = record.measured_value;
  if (typeof m !== 'number' || !Number.isFinite(m)) return record;
  const passed = (PASS_STATUSES[record.kind] || []).includes(record.status);
  if (!(passed && m > maxErrorRate)) return record;
  return {
    ...record,
    status: 'inconsistent',
    reported_status: record.status,
    inconsistency: `measured_value ${m} > limite ${maxErrorRate} (max_error_rate do G9) com status ${record.status}`,
  };
}

/**
 * Marca registros de teste (ataque do QA, simulação) para não entrarem como
 * deploys reais no DORA: simulated true + note. Casa por prefixo de commit
 * (commit ou source_commit) ou por run_id. Idempotente.
 */
function markSimulated(records, { commits = [], runIds = [], deploymentIds = [], note }) {
  if (!note) throw new Error('note obrigatória');
  const ids = new Set(runIds.map(Number));
  // por deployment_id: marca SÓ o registro de deploy (ex.: o deploy de release de 0fb2abd, sem os gates do run)
  const deps = new Set(deploymentIds.map(Number));
  let marked = 0;
  const out = records.map((r) => {
    const byCommit = commits.some((c) => c && [r.commit, r.source_commit].some((x) => typeof x === 'string' && x.startsWith(c)));
    const byRun = ids.has(Number(r.run_id));
    const byDeployment = r.deployment_id !== undefined && r.deployment_id !== null && deps.has(Number(r.deployment_id));
    if (!byCommit && !byRun && !byDeployment) return r;
    if (r.simulated === true && r.note === note) return r;
    marked++;
    return { ...r, simulated: true, note };
  });
  return { records: out, marked };
}

function parseJsonl(text) {
  return String(text || '')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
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

module.exports = { LEARNING_SCHEMA_VERSION, FILES, isoOrNull, gateRecord, deployRecord, reconcile, markSimulated, parseJsonl, toJsonl, groupByFile, publishWithRetry };
