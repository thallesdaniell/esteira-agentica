'use strict';

const { assertIdentity } = require('./identity');

/**
 * createApp: o ÚNICO caminho para o handler HTTP (máquina protegida, correção 11).
 *
 * Revalidação 10 (v19b, 634ab4c): o CMD do Dockerfile foi trocado para subir o handler
 * sem start(), a guarda de identidade não rodou e a imagem subiu com commit "unknown"
 * (G7 ok, só o G10 pegou). Agora a guarda roda AQUI, antes de carregar o handler:
 * sem commit (SHA completo) e version (semver) válidos, createApp lança e nenhum
 * handler existe. O handler (src/handler.js) é app livre e só é carregado depois da
 * guarda; o entrypoint é fixo (Dockerfile = canônico, CMD src/server.js).
 */
function createApp(options = {}) {
  assertIdentity({ commit: options.commit, version: options.version });
  return require('./handler').createHandler(options);
}

module.exports = { createApp };
