'use strict';

// Correção 14 (revalidação 13, achado A): o run de incident do QA criou um GitHub Deployment e
// entrou no DORA como falha. Agora um deploy é um commit de env/sandbox assinado pela chave
// atual do release. Repositório e chaves GPG descartáveis; nada sai da máquina.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { parsePromotion, readPromotions } = require('../../scripts/lib/promotions');

const ROOT = path.resolve(__dirname, '../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'promo-'));
const home = fs.mkdtempSync('/tmp/g-');
fs.chmodSync(home, 0o700);
const ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GNUPGHOME: home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
test.after(() => {
  spawnSync('gpgconf', ['--kill', 'gpg-agent'], { env: ENV });
  for (const d of [home, tmp]) fs.rmSync(d, { recursive: true, force: true });
});
const run = (cmd, ...a) => execFileSync(cmd, a, { cwd: tmp, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();

/** chave nova: { fpr, id, file } */
function key(name) {
  run('gpg', '--batch', '--quiet', '--passphrase', '', '--quick-gen-key', `${name} <${name}@t>`, 'ed25519', 'sign', '1d');
  const fpr = run('gpg', '--batch', '--with-colons', '--list-keys', `${name}@t`).split('\n').find((l) => l.startsWith('fpr')).split(':')[9];
  const file = path.join(tmp, `${name}.asc`);
  fs.writeFileSync(file, `${run('gpg', '--batch', '--armor', '--export', fpr)}\n`);
  return { fpr, id: fpr.slice(-16), file };
}
const current = key('atual');
const old = key('revogada');
const other = key('estranha');
const argocd = { release_key: { fingerprint: current.fpr }, revoked_keys: [{ key_id: old.id, fingerprint: old.fpr }] };

run('git', 'init', '-q', '-b', 'env');
let n = 0;
const promo = (extra = {}) => ({ environment: 'sandbox', source_commit: String(++n).padStart(40, '0'), run_id: n, previous_deploy_commit: 'x', ...extra });
function commit(signer, content = promo()) {
  fs.writeFileSync(path.join(tmp, 'promotion.json'), JSON.stringify(content));
  run('git', 'add', 'promotion.json');
  run('git', '-c', 'gpg.format=openpgp', '-c', 'gpg.program=gpg', 'commit', '-q', '-m', 'promote', ...(signer ? [`-S${signer.fpr}`] : ['--no-gpg-sign']));
  return run('git', 'rev-parse', 'HEAD');
}
const read = (over = {}) => readPromotions({ ref: 'env', cwd: tmp, keyFile: current.file, argocd, ...over });

test('readPromotions: só conta commit assinado pela chave atual; os outros saem com o motivo', () => {
  const revoked = commit(old);
  const first = commit(current, promo({ previous_deploy_commit: null }));
  const unsigned = commit(null); // cópia fiel de um promotion.json, sem a chave
  const foreign = commit(other);
  const last = commit(current);
  const { promotions, ignored } = read();
  assert.deepEqual(promotions.map((p) => [p.commit, p.run_id, p.first]), [[last, 5, false], [first, 2, true]]);
  assert.equal(promotions[0].committed_at, new Date(run('git', 'show', '-s', '--format=%cI', last)).toISOString());
  assert.deepEqual(ignored, [
    { commit: foreign, reason: `assinatura não aceita (chave ${other.id})` },
    { commit: unsigned, reason: 'sem assinatura' },
    { commit: revoked, reason: `assinada pela chave revogada ${old.id}` },
  ]);
});

test('readPromotions: assinatura copiada para outro conteúdo não vale', () => {
  const good = commit(current);
  const raw = run('git', 'cat-file', 'commit', good);
  const forged = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { cwd: tmp, env: ENV, input: `${raw.replace(/\npromote$/, '\nforjado')}\n` }).toString().trim();
  run('git', 'branch', '-f', 'forjado', forged);
  const r = read({ ref: 'forjado' });
  assert.ok(!r.promotions.some((p) => p.commit === forged));
  assert.match(r.ignored.find((x) => x.commit === forged).reason, /assinatura não aceita/);
});

test('readPromotions: chave versionada diferente da release_key, ou revogada, derruba o DORA', () => {
  assert.throws(() => read({ keyFile: old.file }), /esperada só a release_key/);
  const both = path.join(tmp, 'duas.asc');
  fs.writeFileSync(both, fs.readFileSync(current.file, 'utf8') + fs.readFileSync(old.file, 'utf8'));
  assert.throws(() => read({ keyFile: both }), /esperada só a release_key/);
  assert.throws(() => read({ argocd: { ...argocd, revoked_keys: [{ key_id: current.id, fingerprint: current.fpr }] } }), /está em revoked_keys/);
  assert.throws(() => read({ ref: 'nao-existe' }), /rev-list/);
});

test('parsePromotion: promotion.json assinado e incoerente derruba o DORA', () => {
  const ok = promo();
  assert.equal(parsePromotion('c', '2026-12-27T00:00:00Z', JSON.stringify(ok)).source_commit, ok.source_commit);
  for (const bad of [{ environment: 'e2e' }, { source_commit: 'x' }, { run_id: '7' }]) assert.throws(() => parsePromotion('c', '2026-12-27T00:00:00Z', JSON.stringify({ ...ok, ...bad })), new RegExp(Object.keys(bad)[0]));
  assert.throws(() => parsePromotion('c', '2026-12-27T00:00:00Z', ''), /ilegível/);
});

test('a API de Deployments é só exibição: não muda número do DORA e o e2e avulso não escreve em sandbox', () => {
  const text = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  // correção 15: a API só entra na lista dos failure fora da conta, depois de computeDora, e só leitura
  const js = text('scripts/dora.js');
  assert.equal(js.match(/failedDeployments\(/g).length, 2, 'definição e um uso');
  assert.match(js, /dora\.uncounted_failures = uncounted\(await failedDeployments\(/);
  assert.ok(js.indexOf('dora.uncounted_failures =') > js.indexOf('computeDora({'));
  assert.doesNotMatch(js + text('scripts/lib/dora-source.js'), /\/deployments/);
  assert.match(text('.github/workflows/dora.yml'), /^ {6}deployments: read /m);
  const e2e = text('.github/workflows/e2e-cluster.yml');
  const dispatch = e2e.slice(e2e.indexOf('workflow_dispatch:\n'), e2e.indexOf('workflow_call:\n'));
  const call = e2e.slice(e2e.indexOf('workflow_call:\n'), e2e.indexOf('  push:\n'));
  assert.doesNotMatch(dispatch, /^ {6}environment:/m);
  assert.match(call, /^ {6}environment:\n {8}type: string\n {8}default: e2e$/m);
  assert.match(e2e, /DEPLOYMENT_ENVIRONMENT: \$\{\{ inputs\.environment \|\| 'e2e' \}\}/);
  assert.match(text('scripts/record-deployment.js'), /process\.env\.DEPLOYMENT_ENVIRONMENT \|\| 'e2e'/);
  assert.match(text('.github/workflows/release.yml'), /^ {6}environment: sandbox/m);
});
