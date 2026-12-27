'use strict';

/**
 * Fonte do DORA (correções 13 a 15 da Entrega 1, revalidações 12 a 14).
 *
 * A lista de deploys são as promoções assinadas de env/sandbox (lib/promotions.js). O desfecho,
 * a medição e os horários de cada uma vêm do artefato gates-report-deploy do run que o
 * promotion.json assinado cita, que só o próprio run escreve: precisa ser o release.yml da main
 * no source_commit da promoção, e os bytes baixados precisam ter o digest que a API declara.
 * Correção 15: o desfecho também vem dos passos do job deploy desse run, em todas as tentativas
 * (lib/dora-steps.js). Conta como falha: rollback no artefato, passo que falhou a partir da
 * aplicação da imagem nova ou rollback de um run avulso cujo deploy_commit é a própria promoção.
 * Falha antes disso é infra e fica à parte. O incident do e2e-cluster cria um commit filho,
 * assinado por chave efêmera: não é a promoção e não conta. A API de Deployments só alimenta a
 * lista do que ficou fora da conta (uncounted), nunca um número. O learning-data é CACHE: diferente da fonte = erro com a
 * entrada que divergiu. Os deploys de teste (simulated) vêm de policy/data/dora-simulated.json,
 * no perímetro da main (só entra com o ok do dono).
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { reconcile } = require('./learning');

const ARTIFACT = 'gates-report-deploy';
const WORKFLOW = '.github/workflows/release.yml';
const E2E_WORKFLOW = '.github/workflows/e2e-cluster.yml';
const MARKS_FILE = 'policy/data/dora-simulated.json';
const DAY = 86400000;

/** motivo para não confiar no run citado pela promoção, ou null */
function untrusted(run, promotion, repo) {
  const head = run.head_repository && run.head_repository.full_name;
  if (!head || head.toLowerCase() !== repo.toLowerCase()) return `veio do repositório ${head}`;
  if (run.path !== WORKFLOW) return `é do workflow ${run.path}`;
  if (run.event !== 'push') return `veio do evento ${run.event}`;
  if (run.head_branch !== 'main') return `rodou no branch ${run.head_branch}, não na main`;
  if (run.head_sha !== promotion.source_commit) return `rodou no commit ${run.head_sha}, não no source_commit ${promotion.source_commit}`;
  return null;
}

/** JSON de um arquivo do zip, ou null se o arquivo não existe nele */
function zipJson(buf, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-'));
  try {
    const file = path.join(dir, 'a.zip');
    fs.writeFileSync(file, buf);
    const r = spawnSync('unzip', ['-p', file, name], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r.error) throw r.error;
    if (r.status === 11) return null; // nome não encontrado
    if (r.status !== 0) throw new Error(`unzip ${name}: ${(r.stderr || '').trim()}`);
    return JSON.parse(r.stdout);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** desfecho declarado: uma linha inconsistent guarda o original em reported_status */
const declared = (r) => (r.status === 'inconsistent' ? r.reported_status : r.status);

/** o registro do deploy num artefato: deploy.json ou, nos anteriores à correção 13, G9.json */
function deployOf(buf) {
  const d = zipJson(buf, 'deploy.json');
  if (d) {
    return { run_id: d.run_id, run_attempt: d.run_attempt, deploy_commit: d.deploy_commit, source_commit: d.source_commit, deployment_id: d.deployment_id ?? null, status: declared(d), measured_value: d.measured_value ?? null, started_at: d.started_at || d.date, finished_at: d.date, aborted_at: d.aborted_at || null, restored_at: d.restored_at || null };
  }
  const g = zipJson(buf, 'G9.json');
  if (!g) return null;
  const c = g.context || {};
  return { run_id: c.run_id, run_attempt: c.run_attempt, deploy_commit: c.deploy_commit, source_commit: c.source_commit, deployment_id: null, status: ['pass', 'warn'].includes(g.status) ? 'success' : 'rollback', measured_value: g.measured ? g.measured.value : null, started_at: g.started_at, finished_at: g.finished_at, aborted_at: null, restored_at: null };
}

/** baixa um artefato e confere o digest declarado pela API; devolve deployOf ou null */
async function readArtifact(a, download, fail) {
  const buf = await download(a);
  const got = `sha256:${crypto.createHash('sha256').update(buf).digest('hex')}`;
  if (got !== a.digest) fail(`artefato ${a.id} com digest ${got}, a API declara ${a.digest}`);
  return deployOf(buf);
}

/** Registros de deploy de um run avulso do e2e-cluster da main (candidatos a incident). */
async function readStray(run, { repo, artifacts, download }) {
  const head = run.head_repository && run.head_repository.full_name;
  if (!head || head.toLowerCase() !== repo.toLowerCase() || run.path !== E2E_WORKFLOW || run.head_branch !== 'main') return [];
  const fail = (msg) => { throw new Error(`e2e avulso (run ${run.id}): ${msg}`); };
  const out = [];
  for (const a of artifacts.filter((x) => !x.expired)) {
    const d = await readArtifact(a, download, fail);
    if (!d) continue;
    if (Number(d.run_id) !== run.id) fail(`o artefato ${a.id} diz que é do run ${d.run_id}`);
    out.push(d);
  }
  return out;
}

/**
 * Lê o deploy de uma promoção assinada. run: o run que ela cita; artifacts: os
 * gates-report-deploy dele; jobs: as tentativas do job deploy (lib/dora-steps.js classifyJobs);
 * strays: registros dos runs avulsos (readStray). Devolve { ...promoção, status, measured_value,
 * horários, verified, attempts, failures, infra, passed } ou, sem desfecho, status null e reason.
 * failures diz cada motivo de falha; infra, as tentativas que pararam antes da imagem nova.
 * Lança dizendo a promoção se a fonte não for confiável.
 *
 * Uma promoção é UM deploy. Com mais de uma tentativa no run, a que falhou vale: um re-run
 * verde não apaga a falha.
 */
async function readSource(promotion, { repo, run, artifacts, jobs, strays = [], download, windowDays, now = new Date() }) {
  const fail = (msg) => { throw new Error(`promoção ${promotion.commit.slice(0, 12)} (run ${promotion.run_id}): ${msg}`); };
  if (!run || run.id !== promotion.run_id) fail('run não encontrado na API');
  const why = untrusted(run, promotion, repo);
  if (why) fail(`o run ${why}`);
  const base = { ...promotion, deployment_id: null, measured_value: null, started_at: promotion.committed_at, finished_at: run.updated_at, aborted_at: null, restored_at: null, attempts: [], job_attempts: jobs.length };
  const of = (kind) => jobs.filter((j) => j.kind === kind);
  const at = ({ run_attempt, job_id, step, reason, started_at, finished_at }) => ({ run_id: run.id, run_attempt, job_id, step, reason, started_at, finished_at });
  const broken = of('change').map((j) => ({ source: 'passo', ...at(j) }));
  const incidents = strays.filter((s) => s.deploy_commit === promotion.commit && s.status !== 'success');
  base.infra = of('infra').map(at);
  base.passed = of('success').map(at)[0] || null;
  base.failures = [...broken, ...incidents.map((s) => ({ source: 'incident', run_id: s.run_id, run_attempt: s.run_attempt, step: null, reason: 'rollback medido num e2e avulso desta mesma promoção' }))];
  const green = run.status === 'completed' && run.conclusion === 'success';

  if (green && !base.passed) fail('o run está verde, mas sem job deploy verde na API');

  const live = artifacts.filter((a) => !a.expired);
  if (live.length < artifacts.length) {
    if (Date.parse(promotion.committed_at) >= now.getTime() - windowDays * DAY) fail(`artefato ${ARTIFACT} expirado dentro da janela do DORA`);
    if (live.length === 0) return { ...base, status: green && !base.failures.length ? 'success' : 'failure', finished_at: promotion.committed_at, verified: false };
  }

  const attempts = [];
  for (const a of live) {
    const d = await readArtifact(a, download, fail);
    if (!d) continue; // o e2e parou antes de medir (ex.: o cluster não subiu)
    if (Number(d.run_id) !== promotion.run_id) fail(`o artefato ${a.id} diz que é do run ${d.run_id}`);
    if (d.deploy_commit !== promotion.commit) continue; // re-run completo: outra promoção do mesmo run
    if (d.source_commit !== promotion.source_commit) fail(`o artefato ${a.id} diz source_commit ${d.source_commit}`);
    for (const k of ['started_at', 'finished_at']) if (!Number.isFinite(Date.parse(d[k]))) fail(`o artefato ${a.id} não tem ${k}`);
    attempts.push(d);
  }
  attempts.sort((x, y) => x.run_attempt - y.run_attempt);
  for (const i of base.infra) if (attempts.some((x) => x.run_attempt === i.run_attempt)) fail(`a tentativa ${i.run_attempt} está como infra (${i.step}) e o artefato registra o deploy`);
  const rollbacks = attempts.filter((x) => x.status !== 'success');
  const failures = [...rollbacks.map((x) => ({ source: 'artefato', run_id: run.id, run_attempt: x.run_attempt, step: null, reason: `${x.status} registrado no artefato ${ARTIFACT}` })), ...base.failures];
  const ended = (x, status) => ({ ...base, deployment_id: x.deployment_id ?? null, status, measured_value: x.measured_value ?? null, started_at: x.started_at, finished_at: x.finished_at, aborted_at: x.aborted_at || null, restored_at: x.restored_at || null, attempts, failures, verified: true });
  // o rollback medido vem antes do passo: é ele que tem os horários do Argo Rollouts
  const measured = rollbacks[0] || incidents[0];
  if (measured) return ended(measured, measured.status);
  if (broken.length) return ended(broken[0], 'failure');
  if (attempts.length) return ended(attempts[0], 'success');
  if (base.passed) {
    // até a correção 13 o primeiro deploy (sem canary, sem G9) não publicava artefato
    if (artifacts.length === 0 && promotion.first) return { ...base, status: 'success', verified: true };
    fail(`sem registro deste deploy no artefato ${ARTIFACT}`);
  }
  if (run.status !== 'completed' || of('running').length) return { ...base, status: null, reason: 'run em andamento' };
  return { ...base, status: null, reason: base.infra.length ? 'só falhas de infra: a imagem nova não chegou ao cluster' : `o run terminou em ${run.conclusion} sem rodar o job deploy` };
}

/** Deploys de teste aprovados pelo dono: Map deployment_id -> entrada de policy/data/dora-simulated.json. */
function parseMarks(text) {
  const list = JSON.parse(text).dora_simulated;
  if (!Array.isArray(list)) throw new Error(`${MARKS_FILE}: dora_simulated ausente`);
  const marks = new Map();
  for (const m of list) {
    for (const k of ['deployment_id', 'run_id']) if (!Number.isInteger(m[k])) throw new Error(`${MARKS_FILE}: ${k} inválido em ${JSON.stringify(m)}`);
    if (!/^[0-9a-f]{40}$/.test(m.source_commit || '')) throw new Error(`${MARKS_FILE}: source_commit inválido em ${JSON.stringify(m)}`);
    if (typeof m.note !== 'string' || !m.note) throw new Error(`${MARKS_FILE}: note obrigatória em ${JSON.stringify(m)}`);
    if (marks.has(m.deployment_id)) throw new Error(`${MARKS_FILE}: deployment ${m.deployment_id} repetido`);
    marks.set(m.deployment_id, m);
  }
  return marks;
}

/**
 * Confere o cache (linhas kind=deploy do learning-data) contra a fonte. simulated: toda linha
 * contra marks (parseMarks). Medição, desfecho e run: as linhas dos runs que as promoções
 * citam. Linhas de outros runs (e2e avulso, promoções de chave revogada) não entram em conta
 * nenhuma. Devolve as divergências.
 */
function compareLearning(deploys, records, marks) {
  const errors = [];
  const rows = records.filter((r) => r.kind === 'deploy');
  for (const [id, m] of marks) {
    const mine = rows.filter((r) => Number(r.deployment_id) === id);
    if (!mine.length) errors.push(`deployment ${id} (run ${m.run_id}): está em ${MARKS_FILE} e não está no learning-data`);
    for (const r of mine) if (r.run_id !== m.run_id) errors.push(`deployment ${id} (run ${r.run_id}): run_id ${m.run_id} em ${MARKS_FILE}`);
  }
  const cited = new Set(deploys.map((d) => d.run_id));
  const byCommit = new Map(deploys.map((d) => [d.commit, d]));
  const seen = new Set();
  for (const r of rows) {
    const simulated = r.simulated ?? false;
    const marked = marks.has(Number(r.deployment_id));
    if (simulated !== marked) errors.push(`deployment ${r.deployment_id} (run ${r.run_id}): simulated ${JSON.stringify(simulated)} no learning-data, ${marked} na fonte (${MARKS_FILE})`);
    if (!cited.has(r.run_id)) continue;
    const d = byCommit.get(r.deploy_commit);
    const where = `run ${r.run_id}, tentativa ${r.run_attempt}`;
    if (!d || d.run_id !== r.run_id) {
      errors.push(`${where}: deploy_commit ${r.deploy_commit} no learning-data não é promoção assinada desse run`);
      continue;
    }
    if (d.verified === false) continue;
    const source = d.attempts.length ? d.attempts.find((x) => x.run_attempt === r.run_attempt) : d.status === 'success' && d;
    if (!source) {
      errors.push(`promoção ${d.commit.slice(0, 12)} (${where}): está no learning-data e não na fonte`);
      continue;
    }
    seen.add(`${d.commit}/${d.attempts.length ? r.run_attempt : ''}`);
    const cache = { status: declared(r), measured_value: r.measured_value ?? null };
    for (const k of Object.keys(cache)) {
      if (cache[k] !== source[k]) errors.push(`promoção ${d.commit.slice(0, 12)} (${where}): ${k} ${cache[k]} no learning-data, ${source[k]} na fonte`);
    }
  }
  for (const d of deploys) {
    if (!d.status || d.verified === false) continue;
    if (!d.attempts.length && d.status !== 'success') continue; // falha vista só no passo do job: não há registro
    for (const n of d.attempts.length ? d.attempts.map((x) => x.run_attempt) : ['']) {
      if (!seen.has(`${d.commit}/${n}`)) errors.push(`promoção ${d.commit.slice(0, 12)} (run ${d.run_id}${n && `, tentativa ${n}`}): ausente no learning-data`);
    }
  }
  return errors;
}

/** Deploy success com medição (da fonte) acima do limite do G9 conta como falha. */
function applyLimit(deploys, { maxErrorRate } = {}) {
  return deploys.map((d) => {
    const r = reconcile({ kind: 'deploy', gate: 'G9', status: d.status, measured_value: d.measured_value }, { maxErrorRate });
    return r.status === 'inconsistent' ? { ...d, inconsistent: true, inconsistency: r.inconsistency, failures: [...(d.failures || []), { source: 'medição', run_id: d.run_id, run_attempt: null, step: null, reason: r.inconsistency }] } : d;
  });
}

/**
 * GitHub Deployments em failure que não são falha na conta, cada um com o motivo. Só exibição:
 * qualquer workflow com deployments: write escreve nessa API. deployments: [{ id, environment,
 * sha, created_at, run_id, workflow, deploy_commit }]; promotions: a saída de readSource.
 */
function uncounted(deployments, { promotions, ignored, marks }) {
  const signed = new Map(promotions.map((p) => [p.commit, p]));
  const refused = new Map(ignored.map((x) => [x.commit, x.reason]));
  const why = (d) => {
    if (!d.deploy_commit) return 'sem deploy_commit no registro: não dá para ligar a uma promoção assinada';
    const short = d.deploy_commit.slice(0, 12);
    const p = signed.get(d.deploy_commit);
    if (p) return `é da promoção assinada ${short}, que conta como ${p.status || 'sem desfecho'}: os passos do job e o artefato não registram falha`;
    if (refused.has(d.deploy_commit)) return `promoção ${short} ${refused.get(d.deploy_commit)}`;
    return `${short} não é promoção de env/sandbox; run ${d.workflow ? `do ${d.workflow}` : 'desconhecido'}, sem promoção assinada`;
  };
  return deployments
    .filter((d) => !['failure', 'rollback'].includes((signed.get(d.deploy_commit) || {}).status))
    .map((d) => ({ ...d, reason: why(d) + (marks.has(d.id) ? `; teste marcado ${marks.get(d.id).note}` : '') }));
}

module.exports = { ARTIFACT, MARKS_FILE, E2E_WORKFLOW, parseMarks, readSource, readStray, compareLearning, applyLimit, uncounted };
