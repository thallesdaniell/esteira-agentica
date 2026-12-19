'use strict';

// Correção 4: o pacote renderizado da árvore do git é a unidade validada (G7),
// testada (G10) e promovida (promote). Estes testes usam repositórios git
// temporários com a árvore canônica do próprio repositório.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const render = require('../../scripts/lib/render');

const ROOT = path.resolve(__dirname, '..', '..');
const wl = render.loadWhitelist(JSON.parse(fs.readFileSync(path.join(ROOT, render.DATA_FILE), 'utf8')).g9);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
}

/** repositório com deploy/, argocd/ e cluster/ canônicos (cópia do working tree, só os nomes da lista) */
function canonicalRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'render-test-'));
  git(dir, 'init', '-q');
  for (const [d, files] of Object.entries(wl)) {
    fs.mkdirSync(path.join(dir, d), { recursive: true });
    for (const f of files) fs.copyFileSync(path.join(ROOT, d, f), path.join(dir, d, f));
  }
  fs.mkdirSync(path.join(dir, 'policy', 'data'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, render.DATA_FILE), path.join(dir, render.DATA_FILE));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'canonico');
  return dir;
}

function commitFiles(dir, files) {
  for (const [p, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), content);
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'variacao');
}

const listFiles = (d) => fs.readdirSync(d, { recursive: true }).filter((f) => fs.statSync(path.join(d, f)).isFile()).sort();

test('árvore canônica: pacote só com os 4 manifestos, bytes do commit, checksum reproduzível em shell', (t) => {
  const repo = canonicalRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const out = path.join(repo, '.render');
  const r = render.renderCommit({ commit: 'HEAD', outDir: out, cwd: repo });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(listFiles(path.join(out, 'deploy')), wl.deploy);
  assert.deepEqual(listFiles(path.join(out, 'argocd')), wl.argocd);
  for (const f of wl.deploy) assert.deepEqual(fs.readFileSync(path.join(out, 'deploy', f)), fs.readFileSync(path.join(ROOT, 'deploy', f)));
  // (cd deploy && sha256sum <4 arquivos>) | sha256sum
  const lines = wl.deploy.map((f) => `${sha(fs.readFileSync(path.join(ROOT, 'deploy', f)))}  ${f}\n`).join('');
  assert.equal(r.sha256, `sha256:${sha(lines)}`);
  assert.equal(r.commit, git(repo, 'rev-parse', 'HEAD'));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'package.json'), 'utf8')).sha256, r.sha256);
  const tree = JSON.parse(fs.readFileSync(path.join(out, 'tree.json'), 'utf8'));
  assert.equal(tree.entries.length, Object.values(wl).flat().length);
  assert.match(render.describe(r), /^pacote sha256:[0-9a-f]{64} \(commit [0-9a-f]{12}; deploy\/analysis-template.yaml/);
});

const ATTACKS = {
  'deploy/Kustomization (revalidação 3 do QA)': { 'deploy/Kustomization': 'resources: [rollout.yaml]\npatches:\n  - path: g9.yaml\n' },
  'deploy/kustomization.yaml': { 'deploy/kustomization.yaml': 'resources: [rollout.yaml]\n' },
  'deploy/Chart.yaml + values.yaml': { 'deploy/Chart.yaml': 'apiVersion: v2\nname: web\n', 'deploy/values.yaml': 'x: 1\n' },
  'arquivo oculto': { 'deploy/.patch.yaml': 'kind: Rollout\n' },
  subdiretório: { 'deploy/overlays/patch.yaml': 'kind: Rollout\n' },
  'arquivo a mais em argocd/': { 'argocd/kustomization.yaml': 'resources: []\n' },
  'arquivo a mais em cluster/': { 'cluster/values-extra.yaml': 'a: 1\n' },
};

for (const [name, files] of Object.entries(ATTACKS)) {
  test(`${name}: reprova na árvore e não entra no pacote`, (t) => {
    const repo = canonicalRepo();
    t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
    const out = path.join(repo, '.render');
    const before = render.renderCommit({ commit: 'HEAD', outDir: out, cwd: repo });
    commitFiles(repo, files);
    const r = render.renderCommit({ commit: 'HEAD', outDir: out, cwd: repo });
    for (const p of Object.keys(files)) assert.ok(r.errors.some((e) => e.startsWith(`${p}: arquivo fora da lista branca`)), `${p} em ${r.errors}`);
    assert.deepEqual(listFiles(path.join(out, 'deploy')), wl.deploy);
    // o pacote em si não muda (o arquivo extra nunca chegaria ao cluster pelo promote)
    assert.equal(r.sha256, before.sha256);
  });
}

test('link simbólico e arquivo apagado reprovam; mudança não commitada fica fora do pacote', (t) => {
  const repo = canonicalRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const out = path.join(repo, '.render');
  const before = render.renderCommit({ commit: 'HEAD', outDir: out, cwd: repo });
  fs.appendFileSync(path.join(repo, 'deploy', 'rollout.yaml'), '# não commitado\n');
  const dirty = render.renderCommit({ commit: 'HEAD', outDir: out, cwd: repo });
  assert.equal(dirty.sha256, before.sha256);
  assert.equal(render.dirtyPaths(repo).length, 1);
  git(repo, 'checkout', '--', 'deploy/rollout.yaml');
  fs.rmSync(path.join(repo, 'deploy', 'services.yaml'));
  fs.symlinkSync('rollout.yaml', path.join(repo, 'deploy', 'services.yaml'));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'link');
  const link = render.renderCommit({ commit: 'HEAD', outDir: out, cwd: repo });
  assert.ok(link.errors.some((e) => /deploy\/services.yaml: modo 120000/.test(e)), link.errors.join());
  assert.ok(!fs.existsSync(path.join(out, 'deploy', 'services.yaml')));
  git(repo, 'rm', '-q', 'deploy/services.yaml');
  git(repo, 'commit', '-qm', 'apaga');
  assert.ok(render.renderCommit({ commit: 'HEAD', outDir: out, cwd: repo }).errors.some((e) => /deploy\/services.yaml: ausente/.test(e)));
});

test('checksum muda com o conteúdo e independe da ordem; outDir perigoso é recusado', () => {
  const a = render.packageChecksum([{ name: 'a.yaml', content: Buffer.from('x') }, { name: 'b.yaml', content: Buffer.from('y') }]);
  const b = render.packageChecksum([{ name: 'b.yaml', content: Buffer.from('y') }, { name: 'a.yaml', content: Buffer.from('x') }]);
  const c = render.packageChecksum([{ name: 'a.yaml', content: Buffer.from('x ') }, { name: 'b.yaml', content: Buffer.from('y') }]);
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.throws(() => render.renderCommit({ outDir: '.', cwd: ROOT }), /outDir inválido/);
  assert.throws(() => render.renderCommit({ cwd: ROOT }), /outDir obrigatório/);
  assert.deepEqual(render.parseLsTree('100644 blob abc\tdeploy/a b.yaml\0'), [{ mode: '100644', type: 'blob', object: 'abc', path: 'deploy/a b.yaml' }]);
  assert.match(render.checkTree([], {}).join(), /lista branca de nomes ausente/);
});
