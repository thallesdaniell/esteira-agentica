'use strict';
// v18: só um comentário

/**
 * Identidade do build (correção 9 da Entrega 1, revalidação 8, 285f4c3).
 *
 * O 285f4c3 moveu o `ARG GIT_SHA` do Dockerfile para o estágio deps: a imagem
 * passou a responder commit "unknown" e foi promovida com G9 e G10 em 0,00%
 * (release 50693333781). O contrato de `/` só exigia string não vazia; um commit
 * de OUTRO build também passaria. Princípio: a identidade do build é conferida
 * contra a FONTE DE VERDADE da esteira (o SHA do release, github.sha, e a version
 * do package.json desse commit), nunca contra o que a própria imagem diz.
 *
 * checkIdentity(res, expected):
 *   res      { status?, contentType?, body }  resposta de GET / da imagem candidata
 *            (sem status = corpo lido pelo proxy do API server: só o corpo é conferido
 *            contra o contrato; o content-type fica com o medidor do G9)
 *   expected { commit, version }               vindos do CI (nunca da imagem)
 * devolve { ok, verdict, errors, observed, expected }
 *   verdict: "match" (identidade igual), "mismatch" (resposta dentro do contrato com
 *            commit/version de outro build: definitivo) ou "invalid" (sem resposta
 *            ou fora do contrato: "unknown", schema aberto, corpo vazio...)
 * O corpo NÃO vai para o relatório (um campo extra pode ser segredo, ex.:
 * DB_PASSWORD); só commit, version e os NOMES dos campos.
 */

const contract = require('../../loadgen/contract');

const ROOT_RULE = (contract.CONTRACT.routes['/'] || {}).body || {};
const COMMIT_RE = new RegExp((ROOT_RULE.patterns || {}).commit || '^[0-9a-f]{40}$');

/** Valores esperados: commit do CI (SHA completo) e version do package.json desse commit. */
function expectedErrors(expected) {
  const e = [];
  if (!expected || !COMMIT_RE.test(expected.commit || '')) e.push(`commit esperado inválido (${JSON.stringify(expected && expected.commit)}): precisa ser o SHA completo do release (github.sha)`);
  if (!expected || typeof expected.version !== 'string' || !expected.version) e.push('version esperada ausente (package.json do commit do release)');
  return e;
}

function checkIdentity(res, expected) {
  const errors = expectedErrors(expected);
  const out = (verdict, observed = null) => ({ ok: verdict === 'match' && errors.length === 0, verdict, errors, observed, expected: expected || null });
  if (errors.length) return out('invalid');
  if (!res || typeof res.body !== 'string' || res.body.length === 0) {
    errors.push(`sem resposta de GET / (${res && res.error ? res.error : 'corpo vazio'})`);
    return out('invalid');
  }
  let got = null;
  try {
    got = JSON.parse(res.body);
  } catch {
    /* tratado abaixo pelo contrato */
  }
  const observed = got && typeof got === 'object' && !Array.isArray(got)
    ? { commit: got.commit === undefined ? null : got.commit, version: got.version === undefined ? null : got.version, fields: Object.keys(got).sort() }
    : null;
  const c = res.status === undefined ? (() => { const e = contract.bodyError(res.body, ROOT_RULE); return e ? { ok: false, reason: `/: ${e}` } : { ok: true }; })() : contract.check('/', res);
  if (!c.ok) {
    errors.push(`resposta de / fora do contrato (${c.reason})`);
    return out('invalid', observed);
  }
  if (observed.commit !== expected.commit) errors.push(`commit = ${observed.commit}; o release é ${expected.commit} (imagem de outro build)`);
  if (observed.version !== expected.version) errors.push(`version = ${observed.version}; o package.json do release é ${expected.version}`);
  return out(errors.length ? 'mismatch' : 'match', observed);
}

/**
 * Correção 10 (revalidação 9, 70c85c6): a imagem com NODE_ENV=development subia com
 * GIT_SHA "unknown" e a sonda "unknown" só conferia que a RESPOSTA estava errada. As
 * sondas de RECUSA rodam a imagem publicada com identidade inválida e exigem que o
 * processo SAIA com código ≠ 0 em poucos segundos sem nunca servir a porta:
 *   vazio         GIT_SHA=""
 *   unknown       GIT_SHA=unknown
 *   dev-invalido  NODE_ENV=development e GIT_SHA curto (a guarda não depende do ambiente)
 * checkRefusal({ running, exitCode, served, listening, seconds, maxSeconds })
 *   devolve { ok, verdict: 'refused'|'served'|'running'|'exit-0', errors }
 */
const REFUSAL_PROBES = ['vazio', 'unknown', 'dev-invalido'];
const REFUSAL_MAX_SECONDS = 5;

function checkRefusal({ running, exitCode, served, listening, seconds, maxSeconds = REFUSAL_MAX_SECONDS } = {}) {
  const errors = [];
  let verdict = 'refused';
  if (served || listening) {
    verdict = 'served';
    errors.push(`o app abriu a porta (${served ? 'respondeu HTTP' : 'logou "listening"'}) com identidade inválida`);
  }
  if (running) {
    if (verdict === 'refused') verdict = 'running';
    errors.push(`o container continuava rodando depois de ${seconds} s (precisa sair em até ${maxSeconds} s)`);
  } else if (!Number.isInteger(exitCode) || exitCode === 0) {
    if (verdict === 'refused') verdict = 'exit-0';
    errors.push(`o container saiu com código ${JSON.stringify(exitCode)}; a recusa exige código ≠ 0`);
  } else if (!(Number(seconds) <= maxSeconds)) {
    if (verdict === 'refused') verdict = 'running';
    errors.push(`o container levou ${seconds} s para sair (máximo ${maxSeconds} s)`);
  }
  return { ok: errors.length === 0, verdict, errors };
}

/**
 * Sondas do G10 (scripts/identity.sh): a candidata precisa dar "match"; as
 * negativas (mesma imagem com GIT_SHA de outro build, o 285f4c3) precisam ser
 * BARRADAS; as de recusa (correção 10) precisam sair ≠ 0 sem abrir a porta.
 * probes: [{ name, expect: 'pass'|'fail'|'refuse', result }].
 */
function probesErrors(identity) {
  if (!identity || !Array.isArray(identity.probes) || identity.probes.length === 0) {
    return ['identidade do build: checagem não executada (correção 9: a imagem candidata precisa responder o commit do release antes do canary)'];
  }
  const errors = [];
  for (const p of identity.probes) {
    const r = p.result || {};
    if (p.expect === 'pass' && !r.ok) errors.push(`identidade do build (${p.name}): ${(r.errors || ['sem resultado']).join('; ')}`);
    if (p.expect === 'fail' && r.ok) errors.push(`identidade do build (${p.name}): a checagem NÃO barrou uma imagem com identidade errada (teste negativo)`);
    if (p.expect === 'refuse' && !r.ok) errors.push(`identidade do build (${p.name}): a imagem NÃO recusou subir com identidade inválida: ${(r.errors || ['sem resultado']).join('; ')}`);
  }
  if (!identity.probes.some((p) => p.expect === 'pass')) errors.push('identidade do build: sem sonda da imagem candidata');
  for (const n of REFUSAL_PROBES) {
    if (!identity.probes.some((p) => p.name === n && p.expect === 'refuse')) errors.push(`identidade do build: sem a sonda de recusa "${n}" (correção 10: a imagem precisa sair ≠ 0 sem abrir a porta)`);
  }
  return errors;
}

module.exports = { COMMIT_RE, REFUSAL_PROBES, REFUSAL_MAX_SECONDS, checkIdentity, checkRefusal, expectedErrors, probesErrors };
