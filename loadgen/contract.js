'use strict';

/**
 * Avaliador do CONTRATO de sucesso por rota (correção 8, revalidação 7, 9d66b49).
 *
 * O commit 9d66b49 fez `/` devolver 200 com corpo vazio (`res.end(info.body)`,
 * propriedade inexistente) e foi promovido com o G9 em 0,00%: o medidor esperava
 * só "2xx" em `/` e o app só contava não-2xx. Princípio desde então: o sinal de
 * sucesso é um CONTRATO COMPLETO por rota conhecida (status exato, content-type e
 * corpo válido), não uma lista de exceções. Os dados ficam em contract.json (fonte
 * única); este módulo só os aplica. Usado pelo loadgen (classify), pelo app
 * (src/app.js, conta a resposta que ele mesmo dá) e pelos testes do G1.
 *
 * Correção 9 (revalidação 8, 285f4c3): a imagem respondia commit "unknown" e
 * passou. O contrato de `/` agora confere o FORMATO (commit = SHA completo,
 * version = semver, schema fechado); o VALOR (commit = SHA do release) é conferido
 * por scripts/identity.js no G10 e no deploy, com o esperado vindo do CI.
 *
 * check(route, { status, contentType, body }) devolve:
 *   { ok: true }
 *   { ok: false, class, reason }   class: "2xx_other" (2xx diferente do status do
 *                                  contrato, ex.: 204), "1xx"/"3xx"/"4xx"/"5xx"
 *                                  (status fora do contrato) ou "body" (content-type
 *                                  ou corpo fora do contrato)
 * Rota fora do contrato: só a faixa 2xx é sucesso (sem corpo exigido).
 */

const CONTRACT = require('./contract.json');

/** Tipo de mídia do content-type, sem parâmetros e em minúsculas ("application/json; charset=utf-8" -> "application/json"). */
function mediaType(raw) {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return typeof v === 'string' ? v.split(';')[0].trim().toLowerCase() : '';
}

const fail = (cls, reason) => ({ ok: false, class: cls, reason });
const statusClass = (s) => `${Math.floor(s / 100)}xx`;

/** Expressões de `patterns` compiladas uma vez (o loadgen avalia milhares de respostas). */
const REGEX = new Map();
function regex(p) {
  if (!REGEX.has(p)) REGEX.set(p, new RegExp(p));
  return REGEX.get(p);
}

/**
 * Corpo (texto) contra a regra `body` do contrato; devolve o motivo da falha ou null.
 * Regra: json ("object"), equals (valor exato), nonempty_strings, patterns (correção 9:
 * campo string que casa a expressão; `/` exige commit ^[0-9a-f]{40}$ e version semver)
 * e exact (schema fechado: só os campos de equals, nonempty_strings e patterns).
 */
function bodyError(text, rule) {
  if (!rule) return null;
  if (typeof text !== 'string' || text.length === 0) return 'corpo vazio';
  let got;
  try {
    got = JSON.parse(text);
  } catch {
    return 'corpo não é JSON válido';
  }
  if (rule.json === 'object' && (!got || typeof got !== 'object' || Array.isArray(got))) return 'corpo JSON não é um objeto';
  for (const [k, v] of Object.entries(rule.equals || {})) {
    if (got[k] !== v) return `campo ${k} = ${JSON.stringify(got[k])}; o contrato exige ${JSON.stringify(v)}`;
  }
  for (const k of rule.nonempty_strings || []) {
    if (typeof got[k] !== 'string' || got[k].length === 0) return `campo ${k} ausente ou não é string não vazia`;
  }
  for (const [k, p] of Object.entries(rule.patterns || {})) {
    if (typeof got[k] !== 'string' || !regex(p).test(got[k])) return `campo ${k} = ${JSON.stringify(got[k])} não casa ${p}`;
  }
  if (rule.exact) {
    const allowed = new Set([...Object.keys(rule.equals || {}), ...(rule.nonempty_strings || []), ...Object.keys(rule.patterns || {})]);
    const extra = Object.keys(got).filter((k) => !allowed.has(k));
    if (extra.length) return `campo(s) fora do contrato: ${extra.join(', ')}`;
  }
  return null;
}

/** Resposta `res` ({ status, contentType, body }) contra o contrato da rota `route`. */
function check(route, res, contract = CONTRACT) {
  const status = Number(res && res.status);
  if (!Number.isInteger(status)) return fail('status', 'sem status');
  const c = (contract.routes || {})[route];
  if (!c) return status >= 200 && status < 300 ? { ok: true } : fail(statusClass(status), `status ${status} em rota fora do contrato`);
  if (status !== c.status) {
    const cls = status >= 200 && status < 300 ? '2xx_other' : statusClass(status);
    return fail(cls, `status ${status}; o contrato de ${route} exige ${c.status}`);
  }
  if (c.content_type && mediaType(res.contentType) !== c.content_type) {
    return fail('body', `content-type ${JSON.stringify(res.contentType || '')}; o contrato de ${route} exige ${c.content_type}`);
  }
  const err = bodyError(res.body, c.body);
  return err ? fail('body', `${route}: ${err}`) : { ok: true };
}

/** Rotas com contrato. */
const routes = (contract = CONTRACT) => Object.keys(contract.routes || {});

module.exports = { CONTRACT, check, mediaType, bodyError, routes };
