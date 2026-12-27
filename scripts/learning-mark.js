#!/usr/bin/env node
'use strict';

/**
 * Marca registros do learning-data como teste. Sozinha a marca NÃO tira o deploy do DORA: a
 * fonte é policy/data/dora-simulated.json (PR na main com o ok do dono, correção 13), e o DORA
 * falha se as duas diferirem. Rode depois do merge desse PR, para sincronizar o cache.
 *
 *   node scripts/learning-mark.js --dir <checkout do learning-data> --note qa-attack \
 *        [--commit 38c1e79] [--run-id 50450203619] [--deployment-id 8676470297] [--dry-run]
 *
 * Reescreve data/gates.jsonl e data/deploys.jsonl no diretório indicado
 * (simulated: true, note), sem commit e sem push: quem roda confere o diff e
 * publica. Idempotente. --commit casa por prefixo (commit ou source_commit);
 * --deployment-id casa só o registro com esse deployment_id (sem os gates do run);
 * --commit, --run-id e --deployment-id podem se repetir.
 */

const fs = require('node:fs');
const path = require('node:path');
const { FILES, markSimulated, parseJsonl, toJsonl } = require('./lib/learning');

function parseArgs(argv) {
  const args = { commit: [], 'run-id': [], 'deployment-id': [] };
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    const value = next === undefined || next.startsWith('--') ? true : argv[++i];
    if (Array.isArray(args[key])) args[key].push(value);
    else args[key] = value;
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (typeof args.dir !== 'string' || typeof args.note !== 'string' || (args.commit.length === 0 && args['run-id'].length === 0 && args['deployment-id'].length === 0)) {
    console.error('uso: learning-mark.js --dir <learning-data> --note <texto> [--commit <sha>]... [--run-id <id>]... [--deployment-id <id>]... [--dry-run]');
    return 2;
  }
  let total = 0;
  for (const file of Object.values(FILES)) {
    const full = path.join(args.dir, file);
    if (!fs.existsSync(full)) continue;
    const { records, marked } = markSimulated(parseJsonl(fs.readFileSync(full, 'utf8')), { commits: args.commit, runIds: args['run-id'], deploymentIds: args['deployment-id'], note: args.note });
    console.log(`${file}: ${marked} registro(s) marcado(s) simulated:true note:${args.note}`);
    total += marked;
    if (!args['dry-run'] && marked) fs.writeFileSync(full, toJsonl(records));
  }
  console.log(`total: ${total}${args['dry-run'] ? ' (dry-run: nada gravado)' : ''}`);
  return 0;
}

process.exit(main());
