#!/usr/bin/env node
'use strict';

/**
 * Dados de aprendizado: desde a Entrega 1.5 gravados SÓ na base de eventos
 * (docs/events.md). O branch learning-data está congelado (histórico importado
 * por scripts/backfill-events.js). Este script mantém a interface antiga e
 * delega para scripts/emit-event.js:
 *
 *   learning-append.js gates [--dir gates-report] [--source-commit sha] [--deploy-commit sha]
 *       -> um pipeline.gate.finished por gate
 *   learning-append.js deploy --status success|failure|rollback --commit <sha> --deploy-commit <sha>
 *       [--source-commit sha] [--value 0.02] [--message "..."] [--deployment-id N]
 *       [--started-at iso] [--aborted-at iso] [--restored-at iso] [--deploy-id id]
 *       -> deploy.finished (+ deploy.rollback quando status=rollback)
 *
 * Como o emit-event.js, nunca derruba o job: sem base, grava NDJSON e avisa.
 */

const emit = require('./emit-event');
const { shared } = require('./lib/events');

function passthrough(args, keys) {
  return keys.flatMap((k) => (typeof args[k] === 'string' && args[k] !== '' ? [`--${k}`, args[k]] : []));
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const args = emit.parseArgs(argv);
  const [command] = args._;
  if (command === 'gates') {
    return emit.main(['gates', ...passthrough(args, ['dir', 'source-commit', 'deploy-commit', 'evidence-url']), ...(args['dry-run'] ? ['--dry-run'] : [])], env);
  }
  if (command === 'deploy') {
    const status = args.status;
    if (!['success', 'failure', 'rollback'].includes(status)) {
      console.error('uso: --status success|failure|rollback');
      return 2;
    }
    const source = args['source-commit'] || args.commit;
    const deployCommit = args['deploy-commit'];
    if (!source || !deployCommit) {
      console.error('uso: --commit/--source-commit e --deploy-commit obrigatórios');
      return 2;
    }
    const deployId = args['deploy-id'] || shared.deployId(env.GITHUB_RUN_ID || 'local', deployCommit);
    const common = ['--deploy-id', deployId, '--source-commit', source];
    const dry = args['dry-run'] ? ['--dry-run'] : [];
    if (status === 'rollback') {
      // o rollback é o fato (abort); taxa de erro e restored_at vão no deploy.finished, que aponta para ele
      await emit.main(['rollback', ...common, '--from', deployCommit.slice(0, 12), '--to', 'estavel', ...passthrough(args, ['aborted-at']), ...dry], env);
    }
    const result = status === 'success' ? 'success' : status === 'rollback' ? 'aborted' : 'failure';
    return emit.main(['deploy-finished', ...common, '--result', result, '--error-rate', String(args.value ?? ''),
      '--github-deployment-id', String(args['deployment-id'] ?? ''), ...passthrough(args, ['restored-at', 'started-at']), ...(status === 'rollback' ? ['--rollback'] : []), ...dry], env);
  }
  console.error('uso: learning-append.js gates|deploy ...');
  return 2;
}

if (require.main === module) {
  main().then((code) => process.exit(code));
}

module.exports = { main };
