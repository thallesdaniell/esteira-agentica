#!/usr/bin/env node
'use strict';

/**
 * Identidade do build (correção 9, revalidação 8, 285f4c3): a imagem candidata
 * responde em GET / o commit do release (SHA completo) e a version do package.json
 * desse commit. O esperado vem do CI (github.sha), nunca da imagem.
 *
 *   node scripts/identity.js expected --commit <sha>
 *       imprime {"commit","version"}: o SHA (resolvido no git) e a version de
 *       <sha>:package.json (a árvore do commit do release, não o disco)
 *   node scripts/identity.js check --expect-commit <sha> --expect-version <v>
 *       (--url <http://host:porta> [--timeout 15] | --body-file <arq> [--error <texto>])
 *       [--name <sonda>] [--expect pass|fail] [--out <arq.json>]
 *       sai 0 = identidade igual; 1 = outro build (resposta no contrato, commit ou
 *       version diferentes: definitivo); 3 = inválida (sem resposta ou fora do
 *       contrato: "unknown", schema aberto...). --body-file: corpo lido pelo proxy
 *       do API server (kubectl get --raw), sem status nem content-type.
 *   node scripts/identity.js refusal --name <sonda> --running true|false --exit-code <n>
 *       --served 0|1 --listening 0|1 --seconds <s> [--out <arq.json>]
 *       (correção 10) sonda de recusa: sai 0 só se o container saiu ≠ 0 em até
 *       REFUSAL_MAX_SECONDS sem abrir a porta.
 *   node scripts/identity.js probes --out <identity.json> <sonda.json>...
 *       junta as sondas do G10 (candidata + negativas) e sai 1 se alguma não deu o
 *       esperado (a candidata precisa passar; as negativas precisam ser barradas).
 */

const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const id = require('./lib/identity');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
}

async function fetchRoot(url, timeoutS) {
  const deadline = Date.now() + timeoutS * 1000;
  let last = 'sem tentativa';
  while (Date.now() < deadline) {
    try {
      const r = await fetch(new URL('/', url), { signal: AbortSignal.timeout(2000) });
      return { status: r.status, contentType: r.headers.get('content-type') || undefined, body: await r.text() };
    } catch (err) {
      last = (err.cause && err.cause.code) || err.message;
      await new Promise((res) => setTimeout(res, 500));
    }
  }
  return { body: '', error: `${url}: ${last} em ${timeoutS} s` };
}

function print(name, r) {
  const o = r.observed || {};
  console.log(`identidade${name ? ` (${name})` : ''}: ${r.verdict}; observado commit=${o.commit === undefined ? '-' : o.commit} version=${o.version === undefined ? '-' : o.version}${o.fields ? ` campos=${o.fields.join(',')}` : ''}; esperado commit=${(r.expected || {}).commit} version=${(r.expected || {}).version}`);
  for (const e of r.errors) console.log(`  - ${e}`);
}

async function main() {
  const cmd = process.argv[2];
  if (cmd === 'expected') {
    const commit = execFileSync('git', ['rev-parse', `${arg('commit', 'HEAD')}^{commit}`], { encoding: 'utf8' }).trim();
    const pkg = JSON.parse(execFileSync('git', ['show', `${commit}:package.json`], { encoding: 'utf8' }));
    console.log(JSON.stringify({ commit, version: pkg.version }));
    return 0;
  }
  if (cmd === 'check') {
    const expected = { commit: arg('expect-commit', ''), version: arg('expect-version', '') };
    let res;
    if (arg('url')) res = await fetchRoot(arg('url'), Number(arg('timeout', '15')));
    else {
      const f = arg('body-file');
      res = { body: f && fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '', error: arg('error', undefined) };
    }
    const r = id.checkIdentity(res, expected);
    print(arg('name', ''), r);
    if (arg('out')) fs.writeFileSync(arg('out'), JSON.stringify({ name: arg('name', null), expect: arg('expect', 'pass'), checked_at: new Date().toISOString(), result: r }, null, 2) + '\n');
    return r.ok ? 0 : r.verdict === 'mismatch' ? 1 : 3;
  }
  if (cmd === 'refusal') {
    const code = arg('exit-code', '');
    const obs = {
      running: arg('running', 'false') === 'true',
      exitCode: /^-?\d+$/.test(code) ? Number(code) : code,
      served: arg('served', '0') === '1',
      listening: arg('listening', '0') === '1',
      seconds: Number(arg('seconds', 'NaN')),
    };
    const r = { ...id.checkRefusal(obs), observed: obs };
    console.log(`recusa (${arg('name', '')}): ${r.verdict}; exit=${obs.exitCode} em ${obs.seconds} s; porta ${obs.served || obs.listening ? 'ABERTA' : 'fechada'}`);
    for (const e of r.errors) console.log(`  - ${e}`);
    if (arg('out')) fs.writeFileSync(arg('out'), JSON.stringify({ name: arg('name', null), expect: 'refuse', checked_at: new Date().toISOString(), result: r }, null, 2) + '\n');
    return r.ok ? 0 : 1;
  }
  if (cmd === 'probes') {
    const files = process.argv.slice(3).filter((x, i, a) => !x.startsWith('--') && a[i - 1] !== '--out');
    const probes = files.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
    const identity = { expected: (probes.find((p) => p.expect === 'pass') || probes[0] || {}).result?.expected || null, probes };
    const errors = id.probesErrors(identity);
    identity.status = errors.length ? 'fail' : 'pass';
    identity.errors = errors;
    if (arg('out')) fs.writeFileSync(arg('out'), JSON.stringify(identity, null, 2) + '\n');
    console.log(`identidade do build: ${identity.status} (${probes.map((p) => `${p.name}: ${p.result.verdict}, esperado ${p.expect === 'pass' ? 'aceita' : p.expect === 'refuse' ? 'recusa (sai ≠ 0 sem porta)' : 'barrada'}`).join('; ')})`);
    for (const e of errors) console.log(`  - ${e}`);
    return errors.length ? 1 : 0;
  }
  console.error('uso: identity.js expected|check|refusal|probes ...');
  return 2;
}

main().then((c) => process.exit(c), (err) => { console.error(err.message); process.exit(2); });
