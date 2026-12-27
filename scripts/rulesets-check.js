#!/usr/bin/env node
'use strict';

/**
 * Deriva dos rulesets que impedem replay em env/sandbox (correção 12; scripts/lib/rulesets.js).
 *
 *   node scripts/rulesets-check.js check   ativos no GitHub = .github/rulesets/*.json = fixação; sai 1 se divergir
 *   node scripts/rulesets-check.js pin     (dono, token de admin) confere e grava id e updated_at em policy/data/rulesets.json
 *
 * check roda no job promote do release.yml, antes do promote. Liga e desliga em
 * policy/data/rulesets.json (drift_check: on|off), que está no perímetro (gates.lock).
 * Variáveis: GITHUB_REPOSITORY, GITHUB_TOKEN ou GH_TOKEN.
 */

const fs = require('node:fs');
const path = require('node:path');
const { gh, paginate } = require('./github');
const { FLAG_FILE, checkDrift, buildPins } = require('./lib/rulesets');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, '.github/rulesets');
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

async function main() {
  const cmd = process.argv[2];
  if (!['check', 'pin'].includes(cmd)) {
    console.error('uso: rulesets-check.js check|pin');
    return 2;
  }
  const config = readJson(path.join(ROOT, FLAG_FILE));
  const expected = fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).sort().map((f) => readJson(path.join(DIR, f)));
  const base = `/repos/${process.env.GITHUB_REPOSITORY || 'thallesdaniell/esteira-agentica'}/rulesets`;
  const api = { list: () => paginate(base), get: (id) => gh('GET', `${base}/${id}`) };

  if (cmd === 'pin') {
    const r = await buildPins({ expected, api });
    for (const e of r.errors) console.error(`  - ${e}`);
    if (!r.ok) return 1;
    config.rulesets.pins = r.pins;
    fs.writeFileSync(path.join(ROOT, FLAG_FILE), `${JSON.stringify(config, null, 2)}\n`);
    console.log(`${FLAG_FILE}: ${expected.length} rulesets fixados (drift_check: ${config.rulesets.drift_check})`);
    return 0;
  }
  const r = await checkDrift({ config, expected, api });
  if (r.mode === 'off') {
    console.log(`::warning title=rulesets::checagem de deriva DESLIGADA (${FLAG_FILE}, drift_check: off): o release não confere a barreira contra replay`);
    return 0;
  }
  for (const e of r.errors) console.log(`::error title=rulesets::${e}`);
  console.log(r.ok ? `rulesets ok: ${expected.length} ativos no GitHub iguais a .github/rulesets/ e à fixação` : 'PROMOÇÃO RECUSADA: a barreira contra replay (rulesets) divergiu da versionada');
  return r.ok ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.log(`::error title=rulesets::${err.message}`);
    process.exit(1);
  },
);
