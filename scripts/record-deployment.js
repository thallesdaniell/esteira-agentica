#!/usr/bin/env node
'use strict';

/**
 * GitHub Deployment por deploy, SÓ PARA EXIBIÇÃO (correção 14): o DORA lê as promoções
 * assinadas de env/sandbox (lib/promotions.js), não esta API. DEPLOYMENT_ENVIRONMENT: o
 * release passa "sandbox"; o e2e-cluster avulso fica no padrão, "e2e".
 *
 *   node scripts/record-deployment.js start --sha <commit> [--image ref] [--deploy-commit sha] [--description txt]
 *       -> imprime o id do deployment (status in_progress)
 *   node scripts/record-deployment.js finish --id <id> --state success|failure [--description txt] [--log-url url]
 *       (rollback = failure com descrição "rollback: ...")
 */

const { gh } = require('./github');

const ENVIRONMENT = process.env.DEPLOYMENT_ENVIRONMENT || 'e2e';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error('GITHUB_REPOSITORY ausente');
  const runUrl = process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL || 'https://github.com'}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : undefined;
  const command = process.argv[2];

  if (command === 'start') {
    const sha = arg('sha');
    if (!sha) throw new Error('--sha obrigatório');
    const d = await gh('POST', `/repos/${repo}/deployments`, {
      ref: sha,
      environment: ENVIRONMENT,
      auto_merge: false,
      required_contexts: [],
      production_environment: false,
      transient_environment: false,
      description: (arg('description', `canary de ${sha.slice(0, 7)}`) || '').slice(0, 140),
      payload: {
        source_sha: sha,
        image: arg('image'),
        deploy_commit: arg('deploy-commit'),
        run_url: runUrl,
      },
    });
    await gh('POST', `/repos/${repo}/deployments/${d.id}/statuses`, {
      state: 'in_progress',
      description: 'canary em andamento (Argo Rollouts)',
      log_url: arg('log-url', runUrl),
    });
    process.stdout.write(String(d.id));
    return 0;
  }

  if (command === 'finish') {
    const id = arg('id');
    const state = arg('state');
    if (!id || !['success', 'failure'].includes(state)) throw new Error('--id e --state success|failure obrigatórios');
    await gh('POST', `/repos/${repo}/deployments/${id}/statuses`, {
      state,
      description: (arg('description', state) || '').slice(0, 140),
      log_url: arg('log-url', runUrl),
      auto_inactive: true,
    });
    console.log(`deployment ${id}: ${state}`);
    return 0;
  }

  console.error('uso: record-deployment.js start|finish ...');
  return 2;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err.message);
    process.exit(1);
  },
);
