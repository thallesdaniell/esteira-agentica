'use strict';

/** Contexto do run a partir das variáveis do GitHub Actions (ou locais). */
function runContext(env = process.env, overrides = {}) {
  const server = env.GITHUB_SERVER_URL || 'https://github.com';
  const repository = env.GITHUB_REPOSITORY || null;
  const runId = env.GITHUB_RUN_ID || null;
  const runUrl = repository && runId ? `${server}/${repository}/actions/runs/${runId}` : null;
  return {
    repository,
    commit: env.GATE_SOURCE_COMMIT || env.GATE_COMMIT || env.GITHUB_SHA || null,
    // código avaliado (main) e commit de promoção em env/sandbox (quando houver)
    sourceCommit: env.GATE_SOURCE_COMMIT || env.GATE_COMMIT || env.GITHUB_SHA || null,
    deployCommit: env.GATE_DEPLOY_COMMIT || null,
    pr: env.GATE_PR ? Number(env.GATE_PR) : null,
    ref: env.GITHUB_REF || null,
    workflow: env.GITHUB_WORKFLOW || null,
    runId: runId ? Number(runId) : null,
    runAttempt: env.GITHUB_RUN_ATTEMPT ? Number(env.GITHUB_RUN_ATTEMPT) : null,
    runUrl,
    logUrl: env.GATE_LOG_URL || runUrl,
    stage: env.GATE_STAGE || null,
    image: env.GATE_IMAGE || null,
    ...overrides,
  };
}

module.exports = { runContext };
