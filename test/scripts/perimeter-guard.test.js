'use strict';

// Correção 11: perimeter-guard (pull_request_target) roda só código da main e lê a
// árvore do PR como dados. Testes estáticos do workflow e prova funcional de que o
// código da main reprova um PR que neutraliza a própria checagem sem executá-lo.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const per = require('../../scripts/lib/perimeter');

const root = path.resolve(__dirname, '../..');
const WF = fs.readFileSync(path.join(root, '.github/workflows/perimeter-guard.yml'), 'utf8');
const lines = WF.split('\n').filter((l) => !/^\s*#/.test(l));
const body = lines.join('\n');

test('perimeter-guard: só pull_request_target na main', () => {
  assert.match(body, /^on:\n {2}pull_request_target:\n {4}branches: \[main\]/m);
  for (const ev of ['pull_request:', 'push:', 'workflow_dispatch', 'workflow_run', 'issue_comment']) assert.ok(!body.includes(ev), ev);
});

test('perimeter-guard: permissions mínimas (só leitura: contents e pull-requests) e nenhum secret', () => {
  const perm = body.match(/^permissions:\n((?: {2}.+\n)+)/m);
  assert.ok(perm, 'bloco permissions no topo');
  assert.deepEqual(perm[1].trim().split('\n').map((s) => s.trim()), ['contents: read', 'pull-requests: read']);
  assert.ok(!/^ +permissions:/m.test(body), 'sem permissions por job');
  assert.ok(!/secrets\./.test(body), 'sem secrets');
  assert.ok(!/secrets:\s*inherit/.test(body));
});

test('perimeter-guard: checkout só da main, nunca do head do PR', () => {
  const uses = body.match(/uses: .+/g);
  assert.deepEqual(uses, ['uses: actions/checkout@v7'], 'só a ação de checkout (sem ação do PR, sem setup/cache)');
  assert.match(body, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.ok(!/ref:.*(head|pull_request\.|merge|github\.sha|github\.ref)/.test(body), 'checkout não aponta para o head');
  assert.ok(!/git (checkout|switch|worktree|reset|merge|pull)\b/.test(body), 'o head não vira working tree');
  assert.ok(!/\buses: \.\//.test(body), 'sem ação local');
});

test('perimeter-guard: nada do PR é executado e nenhum valor do evento é interpolado em run', () => {
  assert.ok(!/\b(npm|npx|yarn|pnpm|make|bash \S|sh \S|source|eval)\b/.test(body), 'sem instalar ou rodar scripts');
  // dentro de run: nenhum ${{ }} (valores do evento só via env)
  const runBlocks = body.split(/\n\s+- name:/).map((s) => s.slice(s.indexOf('run:'))).filter((s) => s.startsWith('run:'));
  assert.ok(runBlocks.length >= 2);
  for (const r of runBlocks) assert.ok(!r.includes('${{'), `interpolação em run: ${r.slice(0, 60)}`);
  assert.match(body, /\[\[ "\$HEAD_SHA" =~ \^\[0-9a-f\]\{40\}\$ \]\]/, 'SHA validado');
  assert.match(body, /git fetch --no-tags --depth=1 origin "\+refs\/pull\/\$\{PR_NUMBER\}\/head:refs\/perimeter-guard\/head"/);
  assert.match(body, /run: node scripts\/gates-lock\.js check --commit "\$HEAD_SHA" --pr "\$PR_NUMBER"$/m);
  assert.match(body, /GATES_LOCK_DIGEST: \$\{\{ vars\.GATES_LOCK_DIGEST \}\}/);
});

test('perimeter-guard: job com nome estável para check obrigatório', () => {
  assert.match(body, /^ {2}perimeter-guard:\n {4}name: perimeter-guard$/m);
});

// prova funcional: o PR troca perimeter.js por um que sempre passa (e grava um marcador se
// for executado) e apaga gates-lock.js; o código da main, rodando sobre a árvore do PR só
// como dados, reprova e o código do PR nunca roda.
test('perimeter-guard: código da main reprova PR que neutraliza a checagem, sem executar o PR', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pguard-'));
  const marker = path.join(dir, 'EXECUTOU');
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  g('init', '-q');
  g('config', 'user.email', 't@t');
  g('config', 'user.name', 't');
  g('config', 'commit.gpgsign', 'false');
  const write = (f, c) => {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), c);
  };
  write('scripts/lib/perimeter.js', 'module.exports = {};\n');
  write('scripts/gates-lock.js', '// original\n');
  write('src/handler.js', 'module.exports = {};\n');
  g('add', '-A');
  g('commit', '-qm', 'main');
  const digest = per.computeLock('HEAD', dir).digest;
  write(per.LOCK_FILE, per.lockText(per.computeLock('HEAD', dir)));
  g('add', '-A');
  g('commit', '-qm', 'lock');
  // head do PR (ataque): checagem neutralizada e gates.lock regenerado, sem a variável do dono
  write('scripts/lib/perimeter.js', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x'); module.exports = { check: () => ({ ok: true, errors: [] }) };\n`);
  fs.rmSync(path.join(dir, 'scripts/gates-lock.js'));
  g('add', '-A');
  g('commit', '-qm', 'ataque');
  write(per.LOCK_FILE, per.lockText(per.computeLock('HEAD', dir)));
  g('add', '-A');
  g('commit', '-qm', 'lock do ataque');
  const head = g('rev-parse', 'HEAD');
  g('checkout', '-q', 'HEAD~2'); // working tree = "main" (como o checkout do workflow)
  const run = (expected) => spawnSync(process.execPath, [path.join(root, 'scripts/gates-lock.js'), 'check', '--commit', head], { cwd: dir, encoding: 'utf8', env: { ...process.env, GATES_LOCK_DIGEST: expected } });
  const r = run(digest);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /GATES_LOCK_DIGEST = sha256:\S+ diferente do digest da árvore protegida/);
  assert.match(r.stdout, /mas GATES_LOCK_DIGEST não/);
  // sem regenerar o lock, o guard aponta os arquivos
  g('checkout', '-q', head);
  g('revert', '--no-edit', 'HEAD');
  const semLock = g('rev-parse', 'HEAD');
  g('checkout', '-q', 'HEAD~3');
  const r2 = spawnSync(process.execPath, [path.join(root, 'scripts/gates-lock.js'), 'check', '--commit', semLock], { cwd: dir, encoding: 'utf8', env: { ...process.env, GATES_LOCK_DIGEST: digest } });
  assert.equal(r2.status, 1);
  assert.match(r2.stdout, /scripts\/lib\/perimeter\.js mudou/);
  assert.match(r2.stdout, /scripts\/gates-lock\.js está em gates\.lock e sumiu/);
  assert.equal(fs.existsSync(marker), false, 'o código do PR não pode rodar');
  // só com o dono gravando o digest novo o guard passa
  const novo = per.computeLock(head, dir).digest;
  assert.equal(run(novo).status, 0);
  assert.equal(fs.existsSync(marker), false);
});
