'use strict';

// Correção 13 (revalidação 12): GATES_LOCK_DIGEST guardava o digest de um PR aberto (49) e a
// main ficava reprovada no próprio perímetro. Agora GATES_LOCK_DIGEST é sempre o da main e
// GATES_LOCK_APPROVED é o de um PR de perímetro aprovado pelo dono. Correção 14 (revalidação 13):
// APPROVED só vale no guard e no G7 do PR que ela cita; na main só vale DIGEST. Correção 15
// (revalidação 14): APPROVED = <digest>@<PR>@<head sha>; o guard lê o estado do PR na API e exige
// PR aberto, head atual igual ao aprovado e branch em dia com a main (o que o check strict pede).
// O comando rodado aqui é o que está escrito no passo de cada workflow.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const per = require('../../scripts/lib/perimeter');

const root = path.resolve(__dirname, '../..');
const OTHER = `sha256:${'0'.repeat(64)}`;
const VARS = ['GATES_LOCK_DIGEST', 'GATES_LOCK_APPROVED'];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'approved-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
g('init', '-q');
fs.writeFileSync(path.join(dir, 'maquina.js'), "'use strict';\n");
g('add', '-A');
g('commit', '-qm', 'maquina');
const { digest: TREE } = per.computeLock('HEAD', dir);
fs.writeFileSync(path.join(dir, per.LOCK_FILE), per.lockText(per.computeLock('HEAD', dir)));
g('add', '-A');
g('commit', '-qm', 'lock');
const HEAD = g('rev-parse', 'HEAD');

/** o passo do workflow que roda gates-lock.js check: { env, run } */
function step(file) {
  const text = fs.readFileSync(path.join(root, '.github/workflows', file), 'utf8').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  const found = text.split(/\n(?=\s+- )/).filter((s) => /gates-lock\.js check/.test(s));
  assert.equal(found.length, 1, `${file}: um passo com gates-lock.js check`);
  return { text: found[0], run: found[0].match(/run: (node scripts\/gates-lock\.js check .+)/)[1] };
}

// API do GitHub de mentira: o PR e a comparação main...head de cada caso
let api = {};
let calls = [];
const server = http.createServer((req, res) => {
  calls.push(req.url);
  const found = Object.hasOwn(api, req.url);
  res.writeHead(found ? 200 : 404, { 'content-type': 'application/json' });
  res.end(JSON.stringify(found ? api[req.url] : { message: 'Not Found' }));
});
test.before(() => new Promise((ok) => server.listen(0, '127.0.0.1', ok)));
test.after(() => server.close());
const prApi = ({ state = 'open', head = HEAD, behind = 0 } = {}) => ({
  [`/repos/o/r/pulls/${PR}`]: { number: PR, state, head: { sha: head }, base: { ref: 'main' } },
  [`/repos/o/r/compare/main...${head}`]: { behind_by: behind },
});

/** roda o comando do passo; pr: estado do PR na API (prApi) */
async function check(file, digest, approved, pr = {}) {
  api = pr ? prApi(pr) : {};
  calls = [];
  const s = step(file);
  for (const v of VARS) assert.ok(s.text.includes(`${v}: \${{ vars.${v} }}`), `${file}: ${v} no env do passo`);
  const cmd = s.run.replace('scripts/gates-lock.js', `"${path.join(root, 'scripts/gates-lock.js')}"`);
  const p = spawn('bash', ['-c', cmd], { cwd: dir, env: { ...process.env, GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_TOKEN: 't', GITHUB_REPOSITORY: 'o/r', HEAD_SHA: HEAD, GITHUB_SHA: HEAD, PR_NUMBER: String(PR), GITHUB_RUN_ID: '777', GATES_LOCK_DIGEST: digest, GATES_LOCK_APPROVED: approved } });
  const r = { stdout: '', stderr: '' };
  for (const k of ['stdout', 'stderr']) p[k].on('data', (d) => { r[k] += d; });
  r.status = await new Promise((ok) => p.on('close', ok));
  return r;
}

const PR = 54;
const OK = `${TREE}@${PR}@${HEAD}`;
const WFS = [['perimeter-guard', 'perimeter-guard.yml'], ['release', 'release.yml']];

for (const [name, file] of WFS) {
  test(`${name}: árvore igual a GATES_LOCK_DIGEST passa, com qualquer GATES_LOCK_APPROVED`, async () => {
    for (const approved of ['', OTHER, `${OTHER}@${PR}@${HEAD}`, OK]) {
      const r = await check(file, TREE, approved);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stdout, /= gates\.lock = GATES_LOCK_DIGEST /);
    }
  });

  test(`${name}: GATES_LOCK_DIGEST vazia reprova mesmo com GATES_LOCK_APPROVED certa`, async () => {
    const r = await check(file, '', OK);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /GATES_LOCK_DIGEST não configurada/);
  });
}

test('correção 14, guard: o PR certo com o digest certo passa e diz qual variável casou', async () => {
  const r = await check('perimeter-guard.yml', OTHER, OK);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /= gates\.lock = GATES_LOCK_APPROVED \(/);
});

test('correção 14, guard: outro PR com o mesmo digest é recusado', async () => {
  for (const other of [5, 540, 55]) {
    const r = await check('perimeter-guard.yml', OTHER, `${TREE}@${other}@${HEAD}`);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, new RegExp(`aprova este digest só no PR #${other}, e este é o PR #${PR}: recusada`));
  }
});

test('correção 15, guard: GATES_LOCK_APPROVED no formato antigo (<digest> ou <digest>@<PR>) ou malformada é recusada, com o valor certo na mensagem', async () => {
  for (const bad of [TREE, `${TREE}@${PR}`, `${TREE}@${PR}@`, `${TREE}@0${PR}@${HEAD}`, `${OK} `, `${OK}0`, `${TREE}@${PR}@${HEAD.slice(0, 12)}`, `${TREE}@x@${HEAD}`, `x${OK}`]) {
    const r = await check('perimeter-guard.yml', OTHER, bad);
    assert.equal(r.status, 1, `${bad}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /recusada: o formato é <digest>@<número do PR>@<head sha>/);
    assert.ok(r.stdout.includes(`gh variable set GATES_LOCK_APPROVED --body ${OK}`), r.stdout);
  }
});

test('correção 14, guard: outro digest, ou nenhuma aprovação, é recusado', async () => {
  for (const [approved, re] of [['', /GATES_LOCK_APPROVED vazia/], [`${OTHER}@${PR}@${HEAD}`, /GATES_LOCK_APPROVED aprova outro digest/]]) {
    const r = await check('perimeter-guard.yml', OTHER, approved);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /GATES_LOCK_DIGEST = sha256:0+ diferente do digest da árvore protegida/);
    assert.match(r.stdout, re);
  }
});

test('correção 14, release: main igual a GATES_LOCK_APPROVED e diferente de GATES_LOCK_DIGEST falha e diz o que fazer', async () => {
  const r = await check('release.yml', OTHER, OK);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const steps = [`gh variable set GATES_LOCK_DIGEST --body ${TREE}`, 'gh variable delete GATES_LOCK_APPROVED', 'gh run rerun 777 --failed'].map((s) => r.stdout.indexOf(s));
  assert.ok(steps.every((x) => x > 0) && steps[0] < steps[1] && steps[1] < steps[2], r.stdout);
  // o passo do release não informa PR: a aprovação de um PR não vale na main
  assert.doesNotMatch(step('release.yml').run, /--pr/);
});

test('correção 14, G7: GATE_PR (do evento) decide; no release ele é vazio e só GATES_LOCK_DIGEST vale', () => {
  const args = { commit: 'HEAD', cwd: dir, lockRaw: per.readLockAt('HEAD', dir), expected: OTHER, approved: OK };
  assert.equal(per.check({ ...args, pr: String(PR), head: HEAD }).ok, true);
  for (const pr of ['', null, '55']) assert.equal(per.check({ ...args, pr, head: HEAD }).ok, false);
  for (const head of [undefined, '', 'b'.repeat(40)]) assert.equal(per.check({ ...args, pr: String(PR), head }).ok, false);
  const cat = fs.readFileSync(path.join(root, 'scripts/gates-catalog.js'), 'utf8');
  assert.match(cat, /perimeter\.check\(\{[^\n]*pr: process\.env\.GATE_PR \|\| null, head: process\.env\.GATE_COMMIT \}\)/);
  assert.match(fs.readFileSync(path.join(root, '.github/workflows/pr.yml'), 'utf8'), /head_sha: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(fs.readFileSync(path.join(root, '.github/workflows/pr.yml'), 'utf8'), /pr: \$\{\{ github\.event\.pull_request\.number \}\}/);
  assert.doesNotMatch(fs.readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8'), /^\s+pr:/m);
});

test('gates-lock.js: --pr sem número válido sai com 2', () => {
  for (const pr of ['', '0', 'x', '5;ls']) {
    const r = spawnSync(process.execPath, [path.join(root, 'scripts/gates-lock.js'), 'check', '--pr', pr], { cwd: dir, encoding: 'utf8', env: { ...process.env, GATES_LOCK_DIGEST: TREE } });
    assert.equal(r.status, 2, pr);
  }
});

// os casos da revalidação 14: a aprovação A@50 valia de novo no PR 50 reaberto com a main em C
test('correção 15, guard: head aprovado, PR aberto e em dia com a main passa', async () => {
  const r = await check('perimeter-guard.yml', OTHER, OK);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /= GATES_LOCK_APPROVED \(/);
  assert.deepEqual(calls, [`/repos/o/r/pulls/${PR}`, `/repos/o/r/compare/main...${HEAD}`]);
});

test('correção 15, guard: push novo no mesmo PR é recusado, com o mesmo digest', async () => {
  // aprovado o head anterior; o de agora tem a mesma árvore protegida
  const before = await check('perimeter-guard.yml', OTHER, `${TREE}@${PR}@${'b'.repeat(40)}`);
  assert.equal(before.status, 1, before.stdout + before.stderr);
  assert.match(before.stdout, /aprova o head b{40} do PR #54, e o head atual é/);
  assert.ok(before.stdout.includes(`--body ${OK}`), before.stdout);
  // aprovado o head do evento, mas o PR já andou (re-run de um guard antigo)
  const moved = await check('perimeter-guard.yml', OTHER, OK, { head: 'b'.repeat(40) });
  assert.equal(moved.status, 1, moved.stdout + moved.stderr);
  assert.match(moved.stdout, /e o head atual é b{40}/);
});

test('correção 15, guard: PR reaberto com o mesmo head e a main avançada é recusado', async () => {
  const r = await check('perimeter-guard.yml', OTHER, OK, { behind: 2 });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /PR #54 está 2 commit\(s\) atrás da main: rebase, e aprovação nova do head novo/);
});

test('correção 15, guard: PR fechado é recusado', async () => {
  const r = await check('perimeter-guard.yml', OTHER, OK, { state: 'closed' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /PR #54 não está aberto \(closed\)/);
});

test('correção 15, guard: API fora do ar ou resposta incompleta reprova; sem APPROVED a API não é chamada', async () => {
  const down = await check('perimeter-guard.yml', OTHER, OK, null);
  assert.equal(down.status, 1, down.stdout + down.stderr);
  const odd = await check('perimeter-guard.yml', OTHER, OK, { behind: null });
  assert.equal(odd.status, 1, odd.stdout + odd.stderr);
  assert.equal((await check('perimeter-guard.yml', TREE, '', null)).status, 0);
  assert.equal((await check('perimeter-guard.yml', TREE, OK, null)).status, 0);
  assert.deepEqual(calls, []);
});

// o caso da revalidação 13: APPROVED esquecida depois do merge e um PR que reverte identity.js
test('correção 14: APPROVED antiga não aprova outro PR que volta identity.js à árvore aprovada', () => {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'revert-'));
  test.after(() => fs.rmSync(r, { recursive: true, force: true }));
  const gr = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: r, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  gr('init', '-q');
  const commit = (text) => {
    fs.mkdirSync(path.join(r, 'scripts/lib'), { recursive: true });
    fs.writeFileSync(path.join(r, 'scripts/lib/identity.js'), text);
    gr('add', '-A');
    gr('commit', '-qm', 'x');
    fs.writeFileSync(path.join(r, per.LOCK_FILE), per.lockText(per.computeLock('HEAD', r)));
    gr('add', '-A');
    gr('commit', '-qm', 'lock');
    return per.computeLock('HEAD', r).digest;
  };
  const old = commit('// versão antiga\n');      // aprovada no PR 54 e esquecida em APPROVED
  const main = commit('// versão corrigida\n');  // a main de agora
  assert.equal(commit('// versão antiga\n'), old); // outro PR reverte: mesmo digest de antes
  const run = (pr) => per.check({ commit: 'HEAD', cwd: r, lockRaw: per.readLockAt('HEAD', r), expected: main, approved: `${old}@54@${'a'.repeat(40)}`, pr, head: gr('rev-parse', 'HEAD') });
  assert.equal(run(60).ok, false);
  assert.match(run(60).errors.join('\n'), /só no PR #54, e este é o PR #60: recusada/);
});

test('correção 13: o G7 (gates.yml) recebe as duas variáveis e nenhum workflow grava variável', () => {
  const gates = fs.readFileSync(path.join(root, '.github/workflows/gates.yml'), 'utf8');
  for (const v of VARS) assert.ok(gates.includes(`${v}: \${{ vars.${v} }}`), v);
  for (const f of fs.readdirSync(path.join(root, '.github/workflows'))) {
    assert.doesNotMatch(fs.readFileSync(path.join(root, '.github/workflows', f), 'utf8'), /gh variable (set|delete)|actions\/variables/, f);
  }
});
