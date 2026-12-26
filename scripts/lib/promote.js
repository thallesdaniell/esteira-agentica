'use strict';

/**
 * Lógica pura do job promote do release (scripts/promote.sh usa via
 * scripts/promote.js). Sem rede e sem git: testada em test/scripts/promote.test.js.
 *
 * O promote é o ÚNICO escritor do branch env/sandbox, que é o que o Argo CD
 * sincroniza. Antes de assinar o commit ele precisa provar que:
 *  1. todos os gates bloqueantes G1-G8 e G10 do SHA promovido passaram NESTE run
 *     (desde a correção 5 o G10 roda em todo release: `skip` não é aceito);
 *  2. o deploy/ copiado da main só referencia a imagem que ele mesmo publicou
 *     (por digest) e, no loadgen, a imagem do medidor externo fixada no canônico
 *     (policy/data/g9.json loadgen.image), que o promote NÃO troca.
 */

const APP_IMAGE_REPO = 'ghcr.io/thallesdaniell/esteira-agentica';
const PLACEHOLDER_DIGEST = `sha256:${'0'.repeat(64)}`;
const REQUIRED_GATES = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G10'];
// gates bloqueantes que podem ser pulados por regra própria. Vazio desde a correção 5:
// o G10 roda em todo release (o commit d91e2d5, só código do app, pulava o G10)
const SKIPPABLE_GATES = [];
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const APP_REF_RE = /ghcr\.io\/thallesdaniell\/esteira-agentica@sha256:[0-9a-f]{64}/g;

function digestRef(digest, repo = APP_IMAGE_REPO) {
  if (!DIGEST_RE.test(digest || '')) throw new Error(`digest inválido: ${digest}`);
  if (digest === PLACEHOLDER_DIGEST) throw new Error('digest placeholder não pode ser promovido');
  return `${repo}@${digest}`;
}

/**
 * Troca toda referência à imagem do app (placeholder ou digest antigo) pela
 * referência nova. Falha se sobrar alguma linha `image:` diferente dela e das
 * `allowed` (a imagem do loadgen fixada no canônico, que o promote não troca).
 */
function pinImages(text, ref, { allowed = [] } = {}) {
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
    .filter((img) => img !== ref && !allowed.includes(img));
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

/**
 * O pacote que o promote vai gravar é o MESMO que o G7 validou e o G10 testou:
 * rendered = package.json do render feito agora (de SOURCE_SHA); recorded =
 * [{ origin, data }] com os package.json dos relatórios deste run (G7:
 * gates-report-release-a<n>; G10: gates-report-g10-a<n>, n = run_attempt). O do G7 é obrigatório.
 */
function verifyPackage(rendered, recorded, { sha, required }) {
  if (!Array.isArray(required) || required.length === 0) throw new Error('verifyPackage: required (origem do G7) obrigatório');
  const errors = [];
  if (!rendered || !rendered.sha256) errors.push('pacote não renderizado');
  if (rendered && rendered.errors && rendered.errors.length) errors.push(`árvore fora da lista branca: ${rendered.errors.join('; ')}`);
  if (rendered && sha && rendered.commit !== sha) errors.push(`pacote renderizado de ${rendered.commit}, não de ${sha}`);
  for (const origin of required) if (!recorded.some((r) => r.origin === origin)) errors.push(`${origin}: package.json ausente (o G7 deste run não registrou o checksum do pacote)`);
  for (const r of recorded) {
    if (!r.data || r.data.sha256 !== (rendered && rendered.sha256)) errors.push(`${r.origin}: pacote ${r.data && r.data.sha256} diferente do renderizado agora ${rendered && rendered.sha256}`);
    if (r.data && sha && r.data.commit !== sha) errors.push(`${r.origin}: pacote do commit ${r.data.commit}, não de ${sha}`);
  }
  return { ok: errors.length === 0, errors };
}

/** Conteúdo de promotion.json, gravado na raiz do commit em env/sandbox. */
function promotionRecord({ sourceCommit, digest, runId, runUrl, previousDeployCommit, gates, packageSha256 = null, promotedAt = new Date() }) {
  return {
    schema_version: '1.1',
    environment: 'sandbox',
    package_sha256: packageSha256,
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

module.exports = { APP_IMAGE_REPO, PLACEHOLDER_DIGEST, REQUIRED_GATES, SKIPPABLE_GATES, digestRef, pinImages, verifyGateReports, verifyPackage, promotionRecord };
