#!/usr/bin/env node
'use strict';

/**
 * Medidor externo do G9 (correção 5): checksum da fonte do loadgen e fixação da
 * imagem publicada no canônico.
 *
 *   node scripts/loadgen-pin.js source [--commit <sha>]
 *       imprime o checksum de loadgen/ (árvore do git do commit; padrão HEAD) =
 *       (cd loadgen && sha256sum Dockerfile contract.js contract.json loadgen.js) | sha256sum
 *   node scripts/loadgen-pin.js check
 *       sai 1 se a fonte do HEAD não for a de policy/data/g9.json loadgen.source_sha256
 *   node scripts/loadgen-pin.js pin --image ghcr.io/thallesdaniell/esteira-agentica-loadgen@sha256:<digest> [--commit <sha>]
 *       grava a imagem e o checksum da fonte em policy/data/g9.json (bloco loadgen e
 *       manifests Deployment/loadgen), troca a linha image: de deploy/loadgen.yaml e
 *       regenera a tabela do G9 em docs/gates.md. Sem commit: quem roda confere o
 *       diff (área de CODEOWNERS).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const render = require('./lib/render');
const g9c = require('./lib/g9-canonical');

const LOADGEN_REF_RE = /^ghcr\.io\/thallesdaniell\/esteira-agentica-loadgen@sha256:[0-9a-f]{64}$/;

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
}

function sourceOf(commit) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'loadgen-src-'));
  try {
    const r = render.renderCommit({ commit, outDir: out });
    if (!r.loadgen_source_sha256) throw new Error(`loadgen/ ausente no commit ${commit}`);
    return r.loadgen_source_sha256;
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
}

function main() {
  const cmd = process.argv[2];
  const commit = arg('commit', 'HEAD');
  if (cmd === 'source') {
    console.log(sourceOf(commit));
    return 0;
  }
  if (cmd === 'check') {
    const r = g9c.checkLoadgenSource(g9c.loadCanonical(), { loadgen_source_sha256: sourceOf(commit) });
    console.log(r.display);
    for (const e of r.errors) console.log(`  - ${e}`);
    return r.status === 'pass' ? 0 : 1;
  }
  if (cmd === 'pin') {
    const image = arg('image');
    if (!LOADGEN_REF_RE.test(image || '')) throw new Error(`--image precisa ser ghcr.io/thallesdaniell/esteira-agentica-loadgen@sha256:<digest>: ${image}`);
    const source = sourceOf(commit);
    const data = JSON.parse(fs.readFileSync(g9c.DATA_FILE, 'utf8'));
    const g9 = data.g9;
    g9.loadgen.image = image;
    g9.loadgen.source_sha256 = source;
    g9.manifests[g9c.LOADGEN_KEY].spec.template.spec.containers[0].image = image;
    fs.writeFileSync(g9c.DATA_FILE, JSON.stringify(data, null, 2) + '\n');
    const yamlFile = 'deploy/loadgen.yaml';
    const y = fs.readFileSync(yamlFile, 'utf8');
    const y2 = y.replace(/(^\s*image:\s*)ghcr\.io\/thallesdaniell\/esteira-agentica-loadgen@sha256:\S+/m, `$1${image}`);
    if (y2 === y && !y.includes(image)) throw new Error(`${yamlFile}: linha image: do loadgen não encontrada`);
    fs.writeFileSync(yamlFile, y2);
    fs.writeFileSync(g9c.DOCS_FILE, g9c.replaceInDocs(fs.readFileSync(g9c.DOCS_FILE, 'utf8'), g9));
    console.log(`loadgen fixado: ${image} (fonte ${source}); confira o diff de ${g9c.DATA_FILE}, ${yamlFile} e ${g9c.DOCS_FILE}`);
    return 0;
  }
  console.error('uso: loadgen-pin.js source|check|pin --image <ref@sha256:...>');
  return 2;
}

try {
  process.exit(main());
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
