'use strict';

// Correção 13 (revalidação 12, achado 3): a checagem de downgrade do promote não tinha teste.
// Roda o scripts/promote.sh inteiro num clone descartável, com origin local (bare) e uma
// chave GPG de teste: nada sai da máquina.
//   mais nova  -> aceita: commit assinado em cima do topo
//   igual      -> idempotente: sai 0 com changed=false e env/sandbox não anda (mesmo digest)
//   mais antiga-> recusada, env/sandbox não anda
//   merge sem assinatura com a T1 no primeiro pai -> a antiga continua recusada
//   sem promoção anterior -> aceita (primeiro promote, previous_deploy_commit null)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../..');
const DIGEST = `sha256:${'a'.repeat(64)}`;
const GATES = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G10'];
const RUN_ID = '7';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'promote-'));
// caminho curto: o socket do gpg-agent tem limite de tamanho
const home = fs.mkdtempSync('/tmp/g-');
fs.chmodSync(home, 0o700);
// ambiente limpo: no Actions, GITHUB_REF/GITHUB_OUTPUT do job do G1 não podem chegar ao promote.sh
const ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GITHUB_|GIT_|GATE_|RUN_ID$|RUN_URL$|SOURCE_SHA$|ENV_BRANCH$|REMOTE$|MAIN_REF$|PUSH$|SIGNING_KEY$)/.test(k))),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
};
const GPG = { ...ENV, GNUPGHOME: home };
test.after(() => {
  spawnSync('gpgconf', ['--kill', 'gpg-agent'], { env: GPG });
  for (const d of [home, tmp]) fs.rmSync(d, { recursive: true, force: true });
});
const git = (cwd, ...a) => execFileSync('git', a, { cwd, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();

execFileSync('gpg', ['--batch', '--quiet', '--passphrase', '', '--quick-gen-key', 't <t@t>', 'ed25519', 'sign', '1d'], { env: GPG, stdio: 'ignore' });
const SIGNING_KEY = execFileSync('gpg', ['--batch', '--armor', '--export-secret-keys'], { env: GPG }).toString();
const PUBKEY = path.join(tmp, 'pub.asc');
fs.writeFileSync(PUBKEY, execFileSync('gpg', ['--batch', '--armor', '--export'], { env: GPG }));

// main de teste: a árvore deste checkout (scripts, deploy, policy...) e três commits M1 < M2 < M3
const seed = path.join(tmp, 'seed');
for (const f of execFileSync('git', ['ls-files', '-z'], { cwd: ROOT }).toString().split('\0').filter(Boolean)) {
  if (!fs.existsSync(path.join(ROOT, f))) continue;
  fs.mkdirSync(path.dirname(path.join(seed, f)), { recursive: true });
  fs.copyFileSync(path.join(ROOT, f), path.join(seed, f));
}
git(seed, 'init', '-q', '-b', 'main');
git(seed, 'add', '-A');
const M = [1, 2, 3].map((n) => {
  git(seed, 'commit', '-q', '--allow-empty', '-m', `M${n}`);
  return git(seed, 'rev-parse', 'HEAD');
});

/** clone descartável com origin próprio, sem env/sandbox */
let n = 0;
const packages = new Map(); // package.json do render por SHA (o que o G7 registraria)
function world() {
  const dir = path.join(tmp, `w${++n}`);
  const origin = `${dir}.git`;
  git(tmp, 'clone', '-q', '--bare', seed, origin);
  git(tmp, 'clone', '-q', origin, dir);
  const tip = () => spawnSync('git', ['rev-parse', '--verify', '--quiet', 'refs/heads/env/sandbox'], { cwd: origin, env: ENV, encoding: 'utf8' }).stdout.trim();
  const promote = (sha, digest = DIGEST) => {
    const reports = path.join(dir, 'reports', sha);
    fs.mkdirSync(reports, { recursive: true });
    for (const gate of GATES) fs.writeFileSync(path.join(reports, `${gate}.json`), JSON.stringify({ gate, status: 'pass', blocking: true, context: { commit: sha, run_id: Number(RUN_ID) } }));
    if (!packages.has(sha)) {
      const rendered = fs.mkdtempSync(path.join(tmp, 'render-'));
      execFileSync('node', ['scripts/render.js', '--commit', sha, '--out', rendered, '--strict'], { cwd: dir, env: ENV, stdio: 'ignore' });
      packages.set(sha, path.join(rendered, 'package.json'));
    }
    fs.copyFileSync(packages.get(sha), path.join(reports, 'package.json'));
    const r = spawnSync('bash', ['scripts/promote.sh'], { cwd: dir, encoding: 'utf8', env: { ...ENV, SOURCE_SHA: sha, DIGEST: digest, RUN_ID, REPORT_DIRS: reports, SIGNING_KEY, RELEASE_PUBKEY_FILE: PUBKEY } });
    const out = Object.fromEntries([...r.stdout.matchAll(/^(deploy_sha|base_sha|changed)=(.*)$/gm)].map((m) => [m[1], m[2]]));
    return { status: r.status, all: r.stdout + r.stderr, ...out };
  };
  const ok = (sha) => {
    const r = promote(sha);
    assert.equal(r.status, 0, r.all);
    return r;
  };
  const record = (c) => JSON.parse(git(origin, 'show', `${c}:promotion.json`));
  const signed = (c) => spawnSync('git', ['-c', 'gpg.format=openpgp', 'verify-commit', c], { cwd: origin, env: GPG }).status === 0;
  return { dir, origin, tip, promote, ok, record, signed };
}

const REFUSED = /é mais antigo que o código já promovido/;

test('promote: sem promoção anterior (primeiro promote) aceita e cria env/sandbox assinado', () => {
  const w = world();
  assert.equal(w.tip(), '');
  const r = w.ok(M[1]);
  assert.deepEqual([r.changed, r.base_sha, r.deploy_sha], ['true', '', w.tip()]);
  assert.equal(w.record(w.tip()).previous_deploy_commit, null);
  assert.equal(w.record(w.tip()).source_commit, M[1]);
  assert.equal(git(w.origin, 'rev-list', '--count', 'env/sandbox'), '1');
  assert.ok(w.signed(w.tip()));
});

test('promote: promoção mais nova é aceita, em cima da anterior', () => {
  const w = world();
  const t1 = w.ok(M[0]).deploy_sha;
  // outro digest: um release novo publica outra imagem
  const r = w.promote(M[1], `sha256:${'b'.repeat(64)}`);
  assert.equal(r.status, 0, r.all);
  assert.deepEqual([r.changed, r.base_sha, r.deploy_sha], ['true', t1, w.tip()]);
  assert.equal(git(w.origin, 'rev-parse', 'env/sandbox^'), t1);
  assert.equal(w.record(w.tip()).source_commit, M[1]);
  assert.equal(w.record(w.tip()).previous_deploy_commit, t1);
  assert.ok(w.signed(w.tip()));
});

test('promote: promoção igual (mesmo SHA e digest) é idempotente: sai 0, changed=false, nada escrito', () => {
  const w = world();
  const t = w.ok(M[1]).deploy_sha;
  const r = w.ok(M[1]);
  assert.deepEqual([r.changed, r.deploy_sha], ['false', t]);
  assert.match(r.all, /nada a promover/);
  assert.equal(w.tip(), t);
});

test('promote: promoção mais antiga é recusada e env/sandbox não anda', () => {
  const w = world();
  const t = w.ok(M[2]).deploy_sha;
  for (const old of [M[0], M[1]]) {
    const r = w.promote(old, `sha256:${'b'.repeat(64)}`);
    assert.equal(r.status, 1, r.all);
    assert.match(r.all, REFUSED);
    assert.equal(w.tip(), t);
  }
});

test('promote: merge sem assinatura com a T1 no primeiro pai não esconde a T2: a antiga é recusada', () => {
  const w = world();
  const D2 = `sha256:${'b'.repeat(64)}`;
  const t1 = w.ok(M[0]).deploy_sha;
  const t2 = w.promote(M[2], D2).deploy_sha;
  assert.equal(t2, w.tip());
  assert.notEqual(t2, t1);
  const merge = git(w.origin, 'commit-tree', '--no-gpg-sign', '-p', t1, '-p', t2, '-m', 'merge', `${t1}^{tree}`);
  git(w.origin, 'update-ref', 'refs/heads/env/sandbox', merge, t2);
  for (const old of [M[0], M[1]]) {
    const r = w.promote(old);
    assert.equal(r.status, 1, r.all);
    assert.match(r.all, REFUSED);
    assert.equal(w.tip(), merge);
  }
  // a mais nova continua passando e a base é a T2, não a T1
  const r = w.promote(M[2], D2);
  assert.equal(r.status, 0, r.all);
  assert.equal(r.base_sha, t2);
});
