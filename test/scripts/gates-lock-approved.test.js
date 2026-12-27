'use strict';

// Correção 13 (revalidação 12): GATES_LOCK_DIGEST guardava o digest de um PR aberto (49) e a
// main ficava reprovada no próprio perímetro. Agora GATES_LOCK_DIGEST é sempre o da main e
// GATES_LOCK_APPROVED é o de um PR de perímetro aprovado pelo dono. O perimeter-guard e o
// release aceitam a árvore igual a uma das duas; igual a nenhuma reprova.
// O comando rodado aqui é o que está escrito no passo de cada workflow.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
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

function check(file, digest, approved) {
  const s = step(file);
  for (const v of VARS) assert.ok(s.text.includes(`${v}: \${{ vars.${v} }}`), `${file}: ${v} no env do passo`);
  const cmd = s.run.replace('scripts/gates-lock.js', `"${path.join(root, 'scripts/gates-lock.js')}"`);
  return spawnSync('bash', ['-c', cmd], { cwd: dir, encoding: 'utf8', env: { ...process.env, HEAD_SHA: HEAD, GITHUB_SHA: HEAD, GATES_LOCK_DIGEST: digest, GATES_LOCK_APPROVED: approved } });
}

for (const [name, file] of [['perimeter-guard', 'perimeter-guard.yml'], ['release', 'release.yml']]) {
  test(`correção 13, ${name}: árvore igual só a GATES_LOCK_DIGEST passa`, () => {
    for (const approved of ['', OTHER]) {
      const r = check(file, TREE, approved);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stdout, /= gates\.lock = GATES_LOCK_DIGEST \(/);
    }
  });

  test(`correção 13, ${name}: árvore igual só a GATES_LOCK_APPROVED passa e diz qual casou`, () => {
    const r = check(file, OTHER, TREE);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /= gates\.lock = GATES_LOCK_APPROVED \(/);
  });

  test(`correção 13, ${name}: árvore igual às duas passa`, () => {
    const r = check(file, TREE, TREE);
    assert.equal(r.status, 0, r.stdout + r.stderr);
  });

  test(`correção 13, ${name}: árvore diferente das duas reprova`, () => {
    for (const approved of ['', OTHER]) {
      const r = check(file, OTHER, approved);
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stdout, /GATES_LOCK_DIGEST = sha256:0+ diferente do digest da árvore protegida/);
      if (approved) assert.match(r.stdout, /GATES_LOCK_APPROVED = sha256:0+ também/);
    }
  });

  test(`correção 13, ${name}: GATES_LOCK_DIGEST vazia reprova mesmo com GATES_LOCK_APPROVED igual`, () => {
    const r = check(file, '', TREE);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /GATES_LOCK_DIGEST não configurada/);
  });
}

test('correção 13: o G7 (gates.yml) recebe as duas variáveis e nenhum workflow grava variável', () => {
  const gates = fs.readFileSync(path.join(root, '.github/workflows/gates.yml'), 'utf8');
  for (const v of VARS) assert.ok(gates.includes(`${v}: \${{ vars.${v} }}`), v);
  for (const f of fs.readdirSync(path.join(root, '.github/workflows'))) {
    assert.doesNotMatch(fs.readFileSync(path.join(root, '.github/workflows', f), 'utf8'), /gh variable (set|delete)|actions\/variables/, f);
  }
});
