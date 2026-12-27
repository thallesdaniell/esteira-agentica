#!/usr/bin/env node
'use strict';

/**
 * Contrato da imagem no artefato (correção 10, revalidação 9, 70c85c6).
 *
 *   node scripts/image-contract.js --image <ref> --sha <sha do release> [--source registry|local] [--out <arq.json>]
 *     registry (padrão): lê a config da imagem PUBLICADA sem pull
 *       (docker buildx imagetools inspect <ref@digest> --format '{{json .Image}}');
 *       no release a ref é a do digest (needs.image.outputs.image).
 *     local: docker image inspect <ref> (imagem construída na máquina).
 *   Sai 0 só se o Env da imagem for exatamente o de policy/data/image.json com
 *   GIT_SHA = --sha (e NODE_ENV = production) e, correção 11, Entrypoint, Cmd, User e
 *   WorkingDir iguais a image.json config; 1 = divergiu; 2 = erro de uso/leitura.
 */

const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const ic = require('./lib/image-contract');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
}

// Config inteira (Env, Cmd, Entrypoint, User, WorkingDir; correção 11)
function readConfig(image, source) {
  if (source === 'local') {
    return JSON.parse(execFileSync('docker', ['image', 'inspect', image, '--format', '{{json .Config}}'], { encoding: 'utf8' }));
  }
  const cfg = JSON.parse(execFileSync('docker', ['buildx', 'imagetools', 'inspect', image, '--format', '{{json .Image}}'], { encoding: 'utf8' }));
  // imagem de uma plataforma: {config: {Env}}; índice multiplataforma: {"linux/amd64": {...}}
  const one = cfg.config ? cfg : cfg['linux/amd64'] || Object.values(cfg)[0] || {};
  return one.config || {};
}

function main() {
  const image = arg('image', '');
  const sha = arg('sha', '');
  const source = arg('source', 'registry');
  if (!image) {
    console.error('uso: image-contract.js --image <ref> --sha <sha> [--source registry|local] [--out <arq.json>]');
    return 2;
  }
  if (source === 'registry' && !/@sha256:[0-9a-f]{64}$/.test(image)) {
    console.error(`contrato da imagem: a ref precisa ser por digest (…@sha256:<64 hex>), recebido ${image}`);
    return 2;
  }
  let config;
  try {
    config = readConfig(image, source);
  } catch (err) {
    console.error(`contrato da imagem: não li a config de ${image} (${source}): ${err.message.split('\n')[0]}`);
    return 2;
  }
  const r = ic.checkImageConfig(config, { sha, canonical: ic.loadCanonical() });
  console.log(`contrato da imagem (${source}) ${image}: ${r.ok ? 'OK' : 'DIVERGIU'}; NODE_ENV=${JSON.stringify(r.observed.NODE_ENV)} GIT_SHA=${JSON.stringify(r.observed.GIT_SHA)} Entrypoint=${JSON.stringify(r.observed.Entrypoint)} Cmd=${JSON.stringify(r.observed.Cmd)}; esperado NODE_ENV="production" GIT_SHA=${JSON.stringify(sha)} Entrypoint=${JSON.stringify(ic.FLOOR_CONFIG.Entrypoint)} Cmd=${JSON.stringify(ic.FLOOR_CONFIG.Cmd)} (policy/data/image.json)`);
  for (const e of r.errors) console.log(`  - ${e}`);
  if (arg('out')) fs.writeFileSync(arg('out'), JSON.stringify({ image, source, sha, checked_at: new Date().toISOString(), ...r }, null, 2) + '\n');
  return r.ok ? 0 : 1;
}

process.exit(main());
