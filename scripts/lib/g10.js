'use strict';

/**
 * G10: prova de COMPORTAMENTO do G9, no release, antes do promote.
 *
 * O G7 compara a configuração com o canônico (forma). O G10 prova que ela
 * FUNCIONA: num kind com a configuração candidata (cluster/ + deploy/), um canary
 * com FAULT_RATE alto precisa abortar e voltar à versão estável, e um canary
 * sadio precisa chegar a 100%. Se o G7 for contornado (política e canônico
 * alterados no mesmo commit, ou um campo que a lista branca ainda não cobre), o
 * G10 ainda reprova a configuração neutralizada (defesa em profundidade).
 *
 * Lógica pura (testada em test/scripts/g10.test.js); scripts/g10.sh faz kind,
 * helm, kubectl e git, e scripts/g10.js é a CLI.
 */

/** Caminhos que mudam o que o G9 mede ou o que é instalado no cluster. */
const INFRA_PATHS = ['deploy/', 'cluster/', 'argocd/', 'policy/', 'scripts/bootstrap.sh', 'scripts/g10.sh', 'scripts/check-argocd.sh', 'scripts/render.js', 'scripts/lib/render.js'];

const APP_REF_RE = /^ghcr\.io\/thallesdaniell\/esteira-agentica(?:@sha256:[0-9a-f]{64}|:[\w.-]+)$/;

/**
 * Decide se o G10 roda. base = source_commit da última promoção assinada em
 * env/sandbox (promotion.json); changed = `git diff --name-only base HEAD`.
 * Sem base (nenhuma promoção assinada pela chave atual, diff impossível) roda:
 * na dúvida, prova.
 */
function plan({ base, changed, force = false, baseReachable = true }) {
  const files = (changed || []).map((f) => f.trim()).filter(Boolean);
  const touched = files.filter((f) => INFRA_PATHS.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p)));
  if (force) return { run: true, reason: 'G10_FORCE=1 (execução manual)', touched, base: base || null };
  if (!base) return { run: true, reason: 'nenhuma promoção assinada pela chave atual em env/sandbox: sem base para o diff, o G10 roda', touched, base: null };
  if (!baseReachable) return { run: true, reason: `commit da última promoção (${base}) fora do histórico local: sem diff confiável, o G10 roda`, touched, base };
  if (touched.length === 0) {
    return { run: false, reason: `diff desde a última promoção (${base.slice(0, 12)}) não toca ${INFRA_PATHS.join(', ')}: só código do app, G10 pulado`, touched, base };
  }
  return { run: true, reason: `diff desde a última promoção (${base.slice(0, 12)}) toca ${touched.length} arquivo(s) de configuração`, touched, base };
}

/** Os documentos de um `conftest parse` (um objeto ou uma lista). */
const docsOf = (parsed) => (Array.isArray(parsed) ? parsed : [parsed]).filter((d) => d && typeof d === 'object');

function containersOf(doc) {
  const spec = doc && doc.spec && doc.spec.template && doc.spec.template.spec;
  if (!spec) return [];
  return [...(spec.containers || []), ...(spec.initContainers || [])];
}

/**
 * Prepara os documentos candidatos de deploy/ para o kind do G10: troca a imagem
 * do app pela imagem do teste e, no Rollout, fixa FAULT_RATE e G10_PHASE (a fase
 * muda o pod template; sem isso, voltar para FAULT_RATE 0 seria um rollback
 * instantâneo para a versão estável, sem canary). Todo o resto fica como está
 * no commit candidato: é ele que está sendo provado.
 */
function render(docs, { image, faultRate, phase }) {
  if (!APP_REF_RE.test(image || '')) throw new Error(`imagem do G10 inválida: ${image}`);
  const out = JSON.parse(JSON.stringify(docs));
  let rollouts = 0;
  for (const doc of out) {
    for (const c of containersOf(doc)) {
      if (typeof c.image === 'string' && c.image.startsWith('ghcr.io/thallesdaniell/esteira-agentica')) c.image = image;
    }
    if (doc.kind === 'Rollout') {
      rollouts++;
      const web = containersOf(doc)[0];
      if (!web) throw new Error(`Rollout/${doc.metadata && doc.metadata.name} sem container`);
      const env = (web.env || []).filter((e) => e.name !== 'FAULT_RATE' && e.name !== 'G10_PHASE');
      web.env = [...env, { name: 'FAULT_RATE', value: String(faultRate) }, { name: 'G10_PHASE', value: String(phase) }];
    }
  }
  if (rollouts !== 1) throw new Error(`esperado 1 Rollout em deploy/, encontrado ${rollouts}`);
  return out;
}

/**
 * Veredito do G10 a partir das duas fases:
 *  fault: { outcome: aborted|promoted|timeout, rolled_back, max_error_rate }
 *  ok:    { outcome: promoted|aborted|timeout, max_error_rate }
 */
function verdict({ fault, ok, faultRate }) {
  const errors = [];
  if (!fault || fault.outcome !== 'aborted') {
    errors.push(`fase FAULT_RATE=${faultRate}: o canary NÃO abortou (${fault ? fault.outcome : 'não executada'}${fault && fault.max_error_rate !== null && fault.max_error_rate !== undefined ? `, erro máx. medido ${pct(fault.max_error_rate)}` : ''}): o G9 desta configuração deixaria um canary com erro chegar a 100%`);
  } else if (!fault.rolled_back) {
    errors.push(`fase FAULT_RATE=${faultRate}: abortou, mas o rollback para a versão estável não foi confirmado`);
  }
  if (!ok || ok.outcome !== 'promoted') {
    errors.push(`fase FAULT_RATE=0: o canary sadio NÃO chegou a 100% (${ok ? ok.outcome : 'não executada'}): a configuração bloqueia qualquer deploy`);
  }
  const value = fault && typeof fault.max_error_rate === 'number' ? Number(fault.max_error_rate.toFixed(4)) : null;
  const status = errors.length === 0 ? 'pass' : 'fail';
  const display = [
    `FAULT_RATE=${faultRate}: ${fault ? fault.outcome : '-'}${fault && fault.rolled_back ? ' + rollback' : ''} (erro máx. ${value === null ? 'sem dados' : pct(value)})`,
    `FAULT_RATE=0: ${ok ? ok.outcome : '-'}${ok && typeof ok.max_error_rate === 'number' ? ` (erro máx. ${pct(ok.max_error_rate)})` : ''}`,
  ].join('; ');
  return { status, value, display, errors };
}

function skipped(planResult) {
  return { status: 'skip', value: null, display: planResult.reason, errors: [] };
}

const pct = (x) => `${(x * 100).toFixed(2)}%`;

module.exports = { INFRA_PATHS, plan, render, verdict, skipped, docsOf };
