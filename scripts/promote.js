#!/usr/bin/env node
'use strict';

/**
 * CLI do job promote (chamado por scripts/promote.sh):
 *
 *   node scripts/promote.js verify --sha <sha> --run-id <id> --dir <dir> [--dir <dir> ...]
 *       sai com 1 se faltar gate G1-G8 ou G10 (nenhum pode vir skip), se algum não passou, ou se o relatório é de outro SHA/run
 *   node scripts/promote.js pin --dir <deploy> --digest sha256:...
 *       troca a imagem do app em todo .yaml pelo digest publicado (a do loadgen, fixada no canônico, fica)
 *   node scripts/promote.js package --sha <sha> --rendered <render>/package.json --require <dir do G7> --dir <dir> [--dir ...]
 *       sai com 1 se o pacote renderizado agora não for o mesmo (checksum) que o G7 (obrigatório)
 *       e o G10 (se houver) registraram neste run em <dir>/package.json
 *   node scripts/promote.js record --sha <sha> --digest sha256:... --run-id <id> [--run-url u]
 *        [--previous <deploy sha>] [--package-sha sha256:...] --dir <dir> [--dir ...] > promotion.json
 */

const fs = require('node:fs');
const path = require('node:path');
const { digestRef, pinImages, verifyGateReports, verifyPackage, promotionRecord } = require('./lib/promote');

function parseArgs(argv) {
  const args = { _: [], dir: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2);
      const value = argv[i + 1];
      i++;
      if (key === 'dir') args.dir.push(value);
      else args[key] = value;
    } else args._.push(argv[i]);
  }
  return args;
}

function loadReports(dirs) {
  return dirs.flatMap((d) =>
    fs.existsSync(d)
      ? fs
          .readdirSync(d)
          .filter((f) => /^[GW]\d+\.json$/.test(f))
          .map((f) => JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')))
      : [],
  );
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const [command] = args._;
  if (command === 'verify' || command === 'record') {
    const v = verifyGateReports(loadReports(args.dir), { sha: args.sha, runId: args['run-id'] });
    if (command === 'verify') {
      for (const e of v.errors) console.log(`::error title=promote::${e}`);
      console.log(v.ok ? `gates do ${args.sha} neste run: ${JSON.stringify(v.gates)}` : 'PROMOÇÃO RECUSADA');
      return v.ok ? 0 : 1;
    }
    if (!v.ok) throw new Error(`gates não aprovados: ${v.errors.join('; ')}`);
    const rec = promotionRecord({
      sourceCommit: args.sha,
      digest: args.digest,
      runId: args['run-id'],
      runUrl: args['run-url'],
      previousDeployCommit: args.previous,
      packageSha256: args['package-sha'],
      gates: v.gates,
    });
    process.stdout.write(JSON.stringify(rec, null, 2) + '\n');
    return 0;
  }
  if (command === 'package') {
    const rendered = JSON.parse(fs.readFileSync(args.rendered, 'utf8'));
    const recorded = args.dir
      .filter((d) => fs.existsSync(path.join(d, 'package.json')))
      .map((d) => ({ origin: d, data: JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8')) }));
    if (!args.require) throw new Error('package: --require <dir do G7> obrigatório');
    const v = verifyPackage(rendered, recorded, { sha: args.sha, required: [args.require] });
    for (const r of recorded) console.log(`pacote registrado em ${r.origin}: ${r.data.sha256}`);
    for (const e of v.errors) console.log(`::error title=promote::${e}`);
    console.log(v.ok ? `promote pacote: ${rendered.sha256} (o mesmo validado no G7 e testado no G10)` : 'PROMOÇÃO RECUSADA: pacote diferente do validado');
    return v.ok ? 0 : 1;
  }
  if (command === 'pin') {
    const ref = digestRef(args.digest);
    const dir = args.dir[0];
    // a imagem do medidor externo do G9 vem do canônico do commit promovido (o G7 já conferiu)
    const loadgenImage = require('./lib/g9-canonical').loadCanonical().loadgen.image;
    let total = 0;
    for (const f of fs.readdirSync(dir).filter((x) => /\.ya?ml$/.test(x))) {
      const file = path.join(dir, f);
      const { text, count, stray } = pinImages(fs.readFileSync(file, 'utf8'), ref, { allowed: [loadgenImage] });
      if (stray.length) throw new Error(`${file}: imagem fora do padrão do app: ${stray.join(', ')}`);
      fs.writeFileSync(file, text);
      total += count;
    }
    if (total === 0) throw new Error(`nenhuma imagem do app encontrada em ${dir}`);
    console.log(`${total} referência(s) fixadas em ${ref}`);
    return 0;
  }
  console.error('uso: promote.js verify|pin|record ...');
  return 2;
}

try {
  process.exit(main());
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
