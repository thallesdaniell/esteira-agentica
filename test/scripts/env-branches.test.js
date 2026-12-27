'use strict';

// Correção 12 (replay de promoção antiga): env/sandbox, learning-data, dora e incident/* só
// andam para a frente (rulesets em .github/rulesets/, sem bypass). Então:
//  - nenhum workflow ou script pode empurrar com force nem apagar um desses branches;
//  - o promote acha a última promoção assinada em QUALQUER topo fast-forward que alguém consiga
//    empurrar (não dá mais para limpar o branch com force push).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function sources() {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
      const f = `${d}/${e.name}`;
      if (e.isDirectory()) walk(f);
      else if (/\.(ya?ml|sh|js)$/.test(e.name)) out.push(f);
    }
  };
  walk('.github/workflows');
  walk('scripts');
  return out;
}

/** linhas que executam git push (shell `git ... push` ou array ['push', ...]), sem comentários */
function pushes() {
  return sources().flatMap((f) =>
    read(f)
      .split('\n')
      .map((l, i) => ({ at: `${f}:${i + 1}`, line: l.trim() }))
      .filter(({ line }) => !/^(#|\/\/|\*)/.test(line) && (/\bgit\b.*\spush\s/.test(line) || /\[\s*'push'/.test(line))),
  );
}

test('nenhum push usa force, refspec com + ou mirror', () => {
  const all = pushes();
  // promote, dora, learning, incident e unsigned: se cair, a varredura deixou de enxergar algum
  assert.ok(all.length >= 5, `só ${all.length} pushes encontrados`);
  for (const { at, line } of all) {
    assert.doesNotMatch(line, /--force|\s-f\b|'-f'|--mirror|--prune|["'\s]\+(HEAD|refs|\$)/, `${at}: ${line}`);
  }
});

test('só o branch descartável do unsigned é apagado; nada mexe em refs pela API', () => {
  const deletes = pushes().filter(({ line }) => /--delete|\s-d\b|["'\s]:refs\//.test(line));
  assert.strictEqual(deletes.length, 1, JSON.stringify(deletes));
  assert.match(deletes[0].line, /--delete "refs\/heads\/\$UNSIGNED_BRANCH"/);
  assert.match(read('scripts/e2e.sh'), /^ +UNSIGNED_BRANCH="e2e-unsigned\//m);
  for (const f of sources()) assert.doesNotMatch(read(f), /\/git\/refs/, f);
});

test('só o promote escreve em env/sandbox', () => {
  const env = pushes().filter(({ line }) => /ENV_BRANCH|env\/sandbox/.test(line));
  assert.deepStrictEqual(env.map(({ at }) => at.split(':')[0]), ['scripts/promote.sh']);
});

test('rulesets: ativos, sem bypass, um por branch; creation em todos menos incident/*', () => {
  const dir = path.join(ROOT, '.github/rulesets');
  const all = fs.readdirSync(dir).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  assert.deepStrictEqual(all.flatMap((r) => r.conditions.ref_name.include).sort(), [
    'refs/heads/dora',
    'refs/heads/env/sandbox',
    'refs/heads/incident/*',
    'refs/heads/learning-data',
  ]);
  for (const r of all) {
    assert.strictEqual(r.target, 'branch');
    assert.strictEqual(r.enforcement, 'active');
    assert.deepStrictEqual(r.bypass_actors, []);
    assert.deepStrictEqual(r.conditions.ref_name.exclude, []);
    // sem creation, renomear o branch e recriar o nome na promoção antiga refaz o replay.
    // incident/* fica de fora: o e2e cria um branch por run e nada lê esses branches
    const incident = r.conditions.ref_name.include[0] === 'refs/heads/incident/*';
    assert.deepStrictEqual(r.rules.map((x) => x.type).sort(), [...(incident ? [] : ['creation']), 'deletion', 'non_fast_forward'], r.name);
  }
});

test('last_signed do promote acha a promoção mais recente em qualquer topo fast-forward', (t) => {
  const fn = read('scripts/promote.sh').match(/^last_signed\(\) \{[\s\S]*?^\}/m);
  assert.ok(fn, 'last_signed não encontrada em promote.sh');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-'));
  // caminho curto: o socket do gpg-agent tem limite de tamanho
  const home = fs.mkdtempSync('/tmp/g-');
  fs.chmodSync(home, 0o700);
  const env = { ...process.env, GNUPGHOME: home, GIT_CONFIG_GLOBAL: '/dev/null' };
  t.after(() => {
    spawnSync('gpgconf', ['--kill', 'gpg-agent'], { env });
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const id = ['-c', 'gpg.format=openpgp', '-c', 'gpg.program=gpg', '-c', 'user.name=t', '-c', 'user.email=t@t'];
  const git = (args, extra = {}) =>
    execFileSync('git', [...id, ...args], { cwd: dir, env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  execFileSync('gpg', ['--batch', '--quiet', '--passphrase', '', '--quick-gen-key', 't <t@t>', 'ed25519', 'sign', '1d'], { env, stdio: 'ignore' });
  git(['init', '-q']);
  const tree = git(['write-tree']);
  const commit = (parents, { signed = false, date } = {}) =>
    git(
      ['commit-tree', ...(signed ? ['-St@t'] : ['--no-gpg-sign']), ...parents.flatMap((p) => ['-p', p]), '-m', 'x', tree],
      date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {},
    );
  const last = (ref) =>
    execFileSync('bash', ['-c', `G=(git -c gpg.format=openpgp -c gpg.program=gpg)\n${fn[0]}\nlast_signed "$1"`, '_', ref], { cwd: dir, env }).toString().trim();

  const t1 = commit([], { signed: true });
  const t4 = commit([commit([t1], { signed: true })], { signed: true });
  assert.strictEqual(last(t4), t4);

  // merge sem assinatura com a promoção antiga como primeiro pai: é fast-forward de T4
  const old = commit([t4], { date: '2001-01-01T00:00:00Z' });
  assert.strictEqual(last(commit([t1, old])), t4, 'merge com T1 no primeiro pai');

  // mais de 50 commits sem assinatura em cima de T4
  let tip = t4;
  for (let i = 0; i < 55; i++) tip = commit([tip]);
  assert.strictEqual(last(tip), t4, '55 commits sem assinatura');
});
