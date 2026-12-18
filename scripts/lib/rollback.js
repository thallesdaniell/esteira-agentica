'use strict';

/**
 * Estado do rollback a partir do que o Argo Rollouts grava no cluster
 * (kubectl get rollout,rs -o json). Puro: testado em test/scripts/rollback.test.js.
 *
 *  aborted_at: status.abortedAt do Rollout (a análise G9 reprovou e o controller abortou);
 *  restored:   o rollback terminou: stableRS é a versão estável de antes do deploy,
 *              o ReplicaSet dela tem todas as réplicas prontas e nenhum outro
 *              ReplicaSet do Rollout tem réplica (o canary foi zerado).
 * O e2e consulta a cada 2 s e grava restored_at = primeira consulta com restored.
 * (Os eventos Kubernetes do Rollout seriam a fonte natural, mas o filtro anti-spam
 * do client-go descarta eventos depois de ~25 por objeto: no teste local os eventos
 * de scale do rollback não apareceram.)
 */
function rollbackState(list, stableHash) {
  const items = (list && list.items) || [];
  const rollout = items.find((i) => i.kind === 'Rollout') || {};
  const status = rollout.status || {};
  const desired = (rollout.spec && rollout.spec.replicas) || 1;
  const rs = items.filter((i) => i.kind === 'ReplicaSet');
  const hashOf = (r) => ((r.metadata || {}).labels || {})['rollouts-pod-template-hash'];
  const stable = rs.find((r) => hashOf(r) === stableHash);
  const stableReady = stable ? (stable.status || {}).readyReplicas || 0 : 0;
  const others = rs.filter((r) => hashOf(r) && hashOf(r) !== stableHash).reduce((n, r) => n + ((r.status || {}).replicas || 0), 0);
  const aborted = status.abort === true;
  return {
    aborted,
    aborted_at: status.abortedAt || null,
    stable_ready: stableReady,
    desired,
    canary_replicas: others,
    restored: aborted && status.stableRS === stableHash && stableReady >= desired && others === 0,
  };
}

module.exports = { rollbackState };
