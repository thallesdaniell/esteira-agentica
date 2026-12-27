'use strict';

/**
 * Deriva dos rulesets (correção 12; docs/gates.md). O ruleset de env/sandbox é a barreira
 * contra replay de promoção antiga e mora na configuração do GitHub, fora do diff. Esta é a
 * comparação entre o que está ativo e .github/rulesets/*.json, feita antes do promote.
 *
 * bypass_actors: a API só devolve o campo a quem administra o ruleset; o GITHUB_TOKEN do
 * release não o vê. Campo ausente NÃO é lido como "sem bypass": quem cobre esse caso é a
 * fixação (policy/data/rulesets.json, pins: id e updated_at), gravada por `rulesets-check.js
 * pin` com um token que vê o campo. Qualquer edição posterior do ruleset muda updated_at.
 */

const FLAG_FILE = 'policy/data/rulesets.json';
const MODES = ['on', 'off'];

const sorted = (a) => [...(a || [])].sort();
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const show = (v) => JSON.stringify(v);

/** Modo da checagem. Arquivo sem valor válido é erro: a checagem nunca desliga por acidente. */
function driftMode(config) {
  const mode = config && config.rulesets && config.rulesets.drift_check;
  if (!MODES.includes(mode)) throw new Error(`${FLAG_FILE}: drift_check = ${show(mode)}; precisa ser "on" ou "off"`);
  return mode;
}

/** Diferenças entre um ruleset ativo (detalhe da API) e o payload versionado. */
function compareRuleset(want, got) {
  const errors = [];
  const bad = (field, g, w) => errors.push(`ruleset "${want.name}": ${field} = ${show(g)}; o versionado é ${show(w)}`);
  if (got.enforcement !== want.enforcement) bad('enforcement', got.enforcement, want.enforcement);
  if (got.target !== want.target) bad('target', got.target, want.target);
  const g = (got.conditions && got.conditions.ref_name) || {};
  const w = want.conditions.ref_name;
  for (const k of ['include', 'exclude']) if (!same(g[k], w[k])) bad(`ref_name.${k}`, g[k], w[k]);
  const types = (r) => (r.rules || []).map((x) => x.type);
  if (!same(types(got), types(want))) bad('rules', sorted(types(got)), sorted(types(want)));
  if (got.bypass_actors !== undefined && !same((got.bypass_actors || []).map(show), want.bypass_actors.map(show))) {
    bad('bypass_actors', got.bypass_actors, want.bypass_actors);
  }
  if (got.current_user_can_bypass !== undefined && got.current_user_can_bypass !== 'never') {
    bad('current_user_can_bypass', got.current_user_can_bypass, 'never');
  }
  return errors;
}

/** Diferenças entre o ruleset ativo e a fixação (id e updated_at) feita por um admin. */
function comparePin(name, pin, got) {
  if (!pin) return [`ruleset "${name}": sem fixação em ${FLAG_FILE} (rode: node scripts/rulesets-check.js pin)`];
  if (pin.id !== got.id) return [`ruleset "${name}": id ${got.id}; o fixado é ${pin.id}. O ruleset foi apagado e RECRIADO: o dono confere e fixa de novo`];
  const at = Date.parse(got.updated_at);
  if (!Number.isNaN(at) && at === Date.parse(pin.updated_at)) return [];
  return [
    `ruleset "${name}": alterado em ${got.updated_at}; o fixado é ${pin.updated_at}. ` +
      'Alguém EDITOU o ruleset (pode ter ganhado bypass, que o token do release não vê): o dono confere e fixa de novo',
  ];
}

/**
 * Dois padrões de ref_name podem casar com o mesmo branch? Compara o trecho antes do primeiro
 * curinga; na dúvida responde que sim (um alarme a mais, nunca um ruleset despercebido).
 */
function overlaps(a, b) {
  if (a === '~ALL' || b === '~ALL') return true;
  const [pa, pb] = [a, b].map((p) => p.split(/[*?[{\\]/)[0]);
  const [wa, wb] = [pa !== a, pb !== b];
  return (!wa && !wb && a === b) || (wa && pb.startsWith(pa)) || (wb && pa.startsWith(pb));
}

/** Lê a lista e o detalhe de cada ruleset versionado. api: { list(), get(id) } */
async function fetchActive(expected, api) {
  if (!expected.length) throw new Error('.github/rulesets/ sem payload: nada com que comparar');
  const all = await api.list();
  const found = [];
  const errors = [];
  for (const want of expected) {
    const hits = all.filter((r) => r.name === want.name);
    if (hits.length !== 1) {
      errors.push(`ruleset "${want.name}": ${hits.length ? `${hits.length} com o mesmo nome` : 'AUSENTE no GitHub'}`);
      continue;
    }
    found.push({ want, got: await api.get(hits[0].id) });
  }
  // ruleset fora dos versionados nos mesmos alvos, ativo ou não. exclude é ignorado de propósito
  const targets = expected.flatMap((w) => w.conditions.ref_name.include);
  const known = new Set(expected.map((w) => w.name));
  for (const r of all.filter((x) => !known.has(x.name) && (x.target === undefined || x.target === 'branch'))) {
    const refs = ((await api.get(r.id)).conditions?.ref_name?.include || []).filter((p) => targets.some((t) => overlaps(p, t)));
    if (refs.length) errors.push(`ruleset "${r.name}" (id ${r.id}): NOVO, fora de .github/rulesets/ e da fixação, no alvo ${show(refs)}`);
  }
  return { found, errors };
}

/** { mode, ok, errors }. Desligada, não chama a API. Erro da API sobe (falha fechado). */
async function checkDrift({ config, expected, api }) {
  const mode = driftMode(config);
  if (mode === 'off') return { mode, ok: true, errors: [] };
  const { found, errors } = await fetchActive(expected, api);
  const pins = config.rulesets.pins || {};
  for (const name of Object.keys(pins)) {
    if (!expected.some((w) => w.name === name)) errors.push(`ruleset "${name}": fixado em ${FLAG_FILE}, mas sem payload em .github/rulesets/`);
  }
  for (const { want, got } of found) errors.push(...compareRuleset(want, got), ...comparePin(want.name, pins[want.name], got));
  return { mode, ok: errors.length === 0, errors };
}

/** Fixações dos rulesets ativos. Exige ver bypass_actors: só um token de admin consegue fixar. */
async function buildPins({ expected, api }) {
  const { found, errors } = await fetchActive(expected, api);
  const pins = {};
  for (const { want, got } of found) {
    errors.push(...compareRuleset(want, got));
    if (got.bypass_actors === undefined) errors.push(`ruleset "${want.name}": a API não mostrou bypass_actors; fixe com um token de admin do repositório`);
    pins[want.name] = { id: got.id, updated_at: got.updated_at };
  }
  return { ok: errors.length === 0, errors, pins };
}

module.exports = { FLAG_FILE, driftMode, compareRuleset, comparePin, overlaps, checkDrift, buildPins };
