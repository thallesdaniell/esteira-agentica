'use strict';

/**
 * Contrato da imagem verificado NO ARTEFATO (correção 10 da Entrega 1, revalidação 9).
 *
 * O 70c85c6 trocou no Dockerfile `ENV NODE_ENV=production` por development; a guarda
 * de identidade do app só valia em produção e o release 50917965127 ficou verde com a
 * imagem NODE_ENV=development. O G7 confere o Dockerfile do commit; aqui a esteira
 * confere a CONFIG DA IMAGEM PUBLICADA (por digest), que é o que roda: o env precisa
 * ser exatamente o de policy/data/image.json (a mesma fonte do G7, sem segunda cópia),
 * com o placeholder ${GIT_SHA} trocado pelo SHA do release (github.sha, do CI, nunca
 * da imagem). O formato do SHA vem de loadgen/contract.json (patterns.commit).
 *
 * checkImageEnv(envList, { sha, canonical }) -> { ok, errors, observed }
 *   envList   Config.Env da imagem (["K=V", ...])
 *   sha       SHA completo do release
 *   canonical policy/data/image.json .image (env, base_env)
 */

const fs = require('node:fs');
const path = require('node:path');
const { COMMIT_RE } = require('./identity');

const DATA_FILE = path.join(__dirname, '..', '..', 'policy', 'data', 'image.json');
const PLACEHOLDER = '${GIT_SHA}';

function loadCanonical(file = DATA_FILE) {
  return JSON.parse(fs.readFileSync(file, 'utf8')).image;
}

function parseEnv(envList) {
  const map = {};
  const dup = [];
  for (const kv of envList || []) {
    const i = kv.indexOf('=');
    const k = i < 0 ? kv : kv.slice(0, i);
    if (Object.hasOwn(map, k)) dup.push(k);
    map[k] = i < 0 ? '' : kv.slice(i + 1);
  }
  return { map, dup };
}

function checkImageEnv(envList, { sha, canonical }) {
  const errors = [];
  if (!canonical || !canonical.env || Object.keys(canonical.env).length === 0) errors.push('policy/data/image.json sem image.env (contrato da imagem ausente)');
  if (!COMMIT_RE.test(sha || '')) errors.push(`SHA do release inválido (${JSON.stringify(sha)}): precisa casar ${COMMIT_RE.source} (github.sha)`);
  if (!Array.isArray(envList)) errors.push('config da imagem sem Env');
  const { map, dup } = parseEnv(envList);
  const want = canonical && canonical.env ? canonical.env : {};
  // piso fixo (vale mesmo se image.json mudar junto com o Dockerfile)
  if (want.NODE_ENV !== 'production') errors.push(`policy/data/image.json env.NODE_ENV = ${JSON.stringify(want.NODE_ENV)}; o piso exige "production"`);
  if (want.GIT_SHA !== PLACEHOLDER) errors.push(`policy/data/image.json env.GIT_SHA = ${JSON.stringify(want.GIT_SHA)}; o piso exige "${PLACEHOLDER}" (só do build-arg)`);
  for (const k of dup) errors.push(`Env da imagem: ${k} repetido`);
  for (const [k, v] of Object.entries(want)) {
    const exp = v === PLACEHOLDER ? sha : v;
    if (!Object.hasOwn(map, k)) errors.push(`Env da imagem: ${k} ausente (esperado ${JSON.stringify(exp)})`);
    else if (map[k] !== exp) errors.push(`Env da imagem: ${k} = ${JSON.stringify(map[k])}; o contrato exige ${JSON.stringify(exp)}`);
  }
  if (map.GIT_SHA !== undefined && !COMMIT_RE.test(map.GIT_SHA)) errors.push(`Env da imagem: GIT_SHA = ${JSON.stringify(map.GIT_SHA)} não casa ${COMMIT_RE.source} (build sem --build-arg GIT_SHA=<sha completo>?)`);
  const allowed = new Set([...Object.keys(want), ...((canonical && canonical.base_env) || [])]);
  for (const k of Object.keys(map)) if (!allowed.has(k)) errors.push(`Env da imagem: ${k} fora da lista branca (policy/data/image.json env + base_env)`);
  return { ok: errors.length === 0, errors: [...new Set(errors)], observed: { NODE_ENV: map.NODE_ENV, GIT_SHA: map.GIT_SHA, keys: Object.keys(map) } };
}

module.exports = { DATA_FILE, PLACEHOLDER, loadCanonical, parseEnv, checkImageEnv };
