'use strict';

const { CONTRACT } = require('../loadgen/contract');

/**
 * Guarda de identidade do build (máquina protegida, correção 11; ver docs/gates.md).
 *
 * Correção 9 (revalidação 8, 285f4c3): commit "unknown" passou no G9 e no G10; o app
 * não sobe sem identidade: commit e version precisam casar os padrões do contrato de
 * `/` (loadgen/contract.json patterns: SHA completo e semver).
 * Correção 10 (revalidação 9, 70c85c6): a guarda vale em qualquer NODE_ENV.
 * Correção 11 (revalidação 10, v19b/634ab4c): a guarda ficava em start(); um CMD que
 * subisse createApp sem start() pulava a guarda. Agora ela roda DENTRO de createApp
 * (src/app.js), o caminho obrigatório de qualquer entrypoint HTTP, e este módulo, o
 * de createApp e o entrypoint (src/server.js) são máquina protegida (gates.lock).
 *
 * identityErrors devolve a lista de problemas (vazia = identidade válida).
 */
function identityErrors({ commit, version }, contract = CONTRACT) {
  const patterns = ((contract.routes['/'] || {}).body || {}).patterns || {};
  const errors = [];
  for (const [k, v] of Object.entries({ commit, version })) {
    const p = patterns[k];
    if (typeof v !== 'string' || v.length === 0 || v === 'unknown') errors.push(`${k} ausente ou "unknown" (${JSON.stringify(v)})`);
    else if (!p) errors.push(`${k}: loadgen/contract.json sem patterns.${k} (contrato de / incompleto)`);
    else if (!new RegExp(p).test(v)) errors.push(`${k} = ${JSON.stringify(v)} não casa ${p} (loadgen/contract.json)`);
  }
  return errors;
}

/** Lança se a identidade for inválida (qualquer NODE_ENV, qualquer entrypoint). */
function assertIdentity(identity) {
  const errors = identityErrors(identity);
  if (errors.length) {
    throw new Error(`identidade do build inválida, o app não sobe (qualquer NODE_ENV): ${errors.join('; ')} (GIT_SHA vem do build-arg do release; ver Dockerfile)`);
  }
}

module.exports = { identityErrors, assertIdentity };
