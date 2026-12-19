'use strict';

/**
 * Lógica pura do job promote do release (scripts/promote.sh usa via
 * scripts/promote.js). Sem rede e sem git: testada em test/scripts/promote.test.js.
 *
 * O promote é o ÚNICO escritor do branch env/sandbox, que é o que o Argo CD
 * sincroniza. Antes de assinar o commit ele precisa provar que:
 *  1. todos os gates bloqueantes G1-G8 e G10 do SHA promovido passaram NESTE run
 *     (G10 pode vir `skip`: o diff desde a última promoção não tocou configuração);
 *  2. o deploy/ copiado da main só referencia a imagem que ele mesmo publicou
 *     (por digest).
 */

const APP_IMAGE_REPO = 'ghcr.io/thallesdaniell/esteira-agentica';
const PLACEHOLDER_DIGEST = `sha256:${'0'.repeat(64)}`;
const REQUIRED_GATES = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G10'];
// gates bloqueantes que podem ser pulados por regra própria (G10: só roda se a configuração mudou)
const SKIPPABLE_GATES = ['G10'];
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const APP_REF_RE = /ghcr\.io\/thallesdaniell\/esteira-agentica@sha256:[0-9a-f]{64}/g;

function digestRef(digest, repo = APP_IMAGE_REPO) {
  if (!DIGEST_RE.test(digest || '')) throw new Error(`digest inválido: ${digest}`);
  if (digest === PLACEHOLDER_DIGEST) throw new Error('digest placeholder não pode ser promovido');
  return `${repo}@${digest}`;
}

/**
 * Troca toda referência à imagem do app (placeholder ou digest antigo) pela
 * referência nova. Falha se sobrar alguma linha `image:` diferente dela.
 */
function pinImages(text, ref) {
  let count = 0;
  const out = text.replace(APP_REF_RE, () => {
    count++;
    return ref;
  });
  const stray = out
    .split('\n')
    .map((l) => l.match(/^\s*-?\s*image:\s*["']?([^"'\s#]+)/))
    .filter(Boolean)
    .map((m) => m[1])
    .filter((img) => img !== ref);
  return { text: out, count, stray };
}

/**
 * Confere os relatórios dos gates (gates-report/*.json dos jobs gates e
 * imagem) contra o SHA e o run que está promovendo.
 */
function verifyGateReports(reports, { sha, runId, required = REQUIRED_GATES }) {
  const errors = [];
  const byGate = {};
  for (const r of reports) {
    const c = r.context || {};
    if (c.commit !== sha) errors.push(`${r.gate}: avaliou o commit ${c.commit}, não ${sha}`);
    if (runId && Number(c.run_id) !== Number(runId)) errors.push(`${r.gate}: veio do run ${c.run_id}, não do run ${runId}`);
    const okStatus = r.status === 'pass' || (r.status === 'skip' && SKIPPABLE_GATES.includes(r.gate));
    if (r.blocking && !okStatus) errors.push(`${r.gate}: status ${r.status} (bloqueante)`);
    if (byGate[r.gate] && byGate[r.gate] !== r.status) errors.push(`${r.gate}: relatórios conflitantes`);
    byGate[r.gate] = r.status;
  }
  for (const g of required) if (!byGate[g]) errors.push(`${g}: relatório ausente`);
  return { ok: errors.length === 0, errors, gates: byGate };
}

/** Conteúdo de promotion.json, gravado na raiz do commit em env/sandbox. */
function promotionRecord({ sourceCommit, digest, runId, runUrl, previousDeployCommit, gates, promotedAt = new Date() }) {
  return {
    schema_version: '1.0',
    environment: 'sandbox',
    source_commit: sourceCommit,
    image: digestRef(digest),
    digest,
    gates,
    run_id: runId ? Number(runId) : null,
    run_url: runUrl || null,
    previous_deploy_commit: previousDeployCommit || null,
    promoted_at: promotedAt.toISOString(),
  };
}

module.exports = { APP_IMAGE_REPO, PLACEHOLDER_DIGEST, REQUIRED_GATES, SKIPPABLE_GATES, digestRef, pinImages, verifyGateReports, promotionRecord };
