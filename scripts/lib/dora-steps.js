'use strict';

/**
 * Classifica cada tentativa do job deploy de um release pelos passos que a API do Actions
 * registra (correção 15 da Entrega 1, revalidação 14). Quem escreve a conclusion é o GitHub.
 *
 * Vale o PRIMEIRO passo que falhou: antes de a imagem nova ser aplicada no cluster é infra
 * (kind, Argo CD, versão base); desse passo em diante é falha de mudança. Os dois lados ficam em
 * policy/data/dora-steps.json, no perímetro. Na dúvida (passo fora da lista, job sem passo
 * nenhum) conta como falha de mudança.
 */

const STEPS_FILE = 'policy/data/dora-steps.json';
const BAD = new Set(['failure', 'cancelled', 'timed_out']);

function parseSteps(text) {
  const r = JSON.parse(text).dora_steps || {};
  const fail = (msg) => { throw new Error(`${STEPS_FILE}: ${msg}`); };
  const names = (v) => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string' && x);
  if (typeof r.job !== 'string' || !r.job) fail('job ausente');
  for (const k of ['before_apply', 'from_apply']) if (!names(r[k])) fail(`${k} precisa ser uma lista de nomes de passo`);
  if (!r.undivided || typeof r.undivided.step !== 'string' || !Array.isArray(r.undivided.before_apply)) fail('undivided ausente ou incompleto');
  const all = [...r.before_apply, ...r.from_apply, r.undivided.step];
  const twice = all.find((x, i) => all.indexOf(x) !== i);
  if (twice) fail(`passo "${twice}" nos dois lados ou repetido`);
  for (const e of r.undivided.before_apply) {
    for (const k of ['run_id', 'run_attempt']) if (!Number.isInteger(e[k])) fail(`${k} inválido em ${JSON.stringify(e)}`);
    if (typeof e.reason !== 'string' || !e.reason) fail(`reason obrigatória em ${JSON.stringify(e)}`);
  }
  return r;
}

function classifyJob(job, rules) {
  const steps = [...(job.steps || [])].sort((a, b) => a.number - b.number);
  const base = { run_attempt: job.run_attempt, job_id: job.id, started_at: job.started_at, finished_at: job.completed_at };
  if (job.status !== 'completed') return { ...base, kind: 'running', step: null, reason: 'job deploy em andamento' };
  if (job.conclusion === 'success') {
    const applied = steps.find((s) => s.name === rules.from_apply[0] || s.name === rules.undivided.step);
    return { ...base, kind: 'success', step: applied ? applied.name : null, reason: 'job deploy verde' };
  }
  // sem passo vermelho (ex.: o runner sumiu), decide o último que chegou a começar
  const reached = steps.filter((s) => s.conclusion !== 'skipped' && !['pending', 'queued'].includes(s.status));
  const step = steps.find((s) => BAD.has(s.conclusion)) || reached.at(-1);
  if (!step) return { ...base, kind: 'change', step: null, reason: `job deploy em ${job.conclusion} sem nenhum passo na API` };
  const at = { ...base, step: step.name };
  const how = BAD.has(step.conclusion) ? `passo em ${step.conclusion}` : `job em ${job.conclusion}, parou neste passo`;
  if (step.name === rules.undivided.step) {
    const known = rules.undivided.before_apply.find((e) => e.run_id === job.run_id && e.run_attempt === job.run_attempt);
    return known ? { ...at, kind: 'infra', reason: known.reason } : { ...at, kind: 'change', reason: `${how}; passo único, sem registro de parada antes da imagem nova` };
  }
  if (rules.before_apply.includes(step.name)) return { ...at, kind: 'infra', reason: `${how}, antes de a imagem nova ser aplicada` };
  return { ...at, kind: 'change', reason: rules.from_apply.includes(step.name) ? `${how}, a partir da aplicação da imagem nova` : `${how}; passo fora de ${STEPS_FILE}` };
}

/**
 * jobs: GET /actions/runs/<id>/jobs?filter=all (todas as tentativas). Devolve, por tentativa do
 * job deploy que rodou: { kind: success|change|infra|running, run_attempt, job_id, step, reason,
 * started_at, finished_at }.
 */
function classifyJobs(jobs, rules) {
  return jobs
    .filter((j) => (j.name === rules.job || j.name.startsWith(`${rules.job} / `)) && j.conclusion !== 'skipped')
    .map((j) => classifyJob(j, rules))
    .sort((a, b) => a.run_attempt - b.run_attempt);
}

module.exports = { STEPS_FILE, parseSteps, classifyJobs };
