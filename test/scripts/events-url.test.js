'use strict';

// URL da base de eventos versionada em events/config/events-url.txt (decisão do CTO: sem
// vars.EVENTS_URL). Cobre scripts/events-url.sh (placeholder, preenchida, inválida), o que
// um workflow emissor faz com o placeholder (pula o envio com ::warning:: e sai 0) e um
// lint estático dos 4 workflows emissores.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '../..');
const script = path.join(root, 'scripts/events-url.sh');
const PLACEHOLDER = '# comentário\nhttps://esteira-events.<subdominio>.workers.dev\n';

function run(content, args = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'events-url-'));
  const file = path.join(dir, 'events-url.txt');
  if (content !== null) fs.writeFileSync(file, content);
  const ghEnv = path.join(dir, 'github-env');
  fs.writeFileSync(ghEnv, '');
  const r = spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, EVENTS_URL_FILE: file, GITHUB_ENV: ghEnv },
  });
  return { dir, status: r.status, stdout: r.stdout, stderr: r.stderr, ghEnv: fs.readFileSync(ghEnv, 'utf8') };
}

test('o arquivo versionado tem a URL do Worker esteira-events em thallesdaniell.workers.dev', () => {
  const r = spawnSync('bash', [script], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'https://esteira-events.thallesdaniell.workers.dev\n');
  const name = fs.readFileSync(path.join(root, 'events/wrangler.toml'), 'utf8').match(/^name = "(.+)"$/m)[1];
  assert.equal(new URL(r.stdout.trim()).hostname.split('.')[0], name, 'nome do Worker = name do wrangler.toml');
});

test('events-url.sh: URL preenchida → imprime; --github-env grava EVENTS_URL sem aviso', () => {
  const content = '# comentário\n\nhttps://esteira-events.minha-conta.workers.dev/\n';
  const plain = run(content);
  assert.equal(plain.status, 0);
  assert.equal(plain.stdout, 'https://esteira-events.minha-conta.workers.dev\n');
  const gh = run(content, ['--github-env']);
  assert.equal(gh.status, 0);
  assert.equal(gh.ghEnv, 'EVENTS_URL=https://esteira-events.minha-conta.workers.dev\n');
  assert.doesNotMatch(gh.stdout, /::warning/);
});

for (const [label, content] of [
  ['placeholder', PLACEHOLDER],
  ['arquivo vazio', '# só comentário\n'],
  ['arquivo ausente', null],
]) {
  test(`events-url.sh: ${label} → sai 3; --github-env avisa, deixa EVENTS_URL vazio e sai 0`, () => {
    assert.equal(run(content).status, 3);
    const gh = run(content, ['--github-env']);
    assert.equal(gh.status, 0);
    assert.match(gh.stdout, /^::warning title=base de eventos::events\/config\/events-url\.txt ainda é placeholder; envio de eventos pulado/m);
    assert.equal(gh.ghEnv, 'EVENTS_URL=\n');
  });
}

for (const bad of ['http://esteira-events.conta.workers.dev', 'https://', 'esteira-events.conta.workers.dev', 'https://a b.workers.dev']) {
  test(`events-url.sh: inválida (${bad}) → sai 4; --github-env avisa e pula`, () => {
    assert.equal(run(`${bad}\n`).status, 4);
    const gh = run(`${bad}\n`, ['--github-env']);
    assert.equal(gh.status, 0);
    assert.match(gh.stdout, /::warning title=base de eventos::.*URL inválida/);
    assert.equal(gh.ghEnv, 'EVENTS_URL=\n');
  });
}

// O que os jobs emissores fazem em sequência: passo da URL, depois o emissor com o ambiente
// do GITHUB_ENV. Com o placeholder o emissor não tenta enviar (sem rede), avisa e sai 0.
test('workflow emissor com placeholder: pula o envio com ::warning:: e não falha', () => {
  const gh = run(PLACEHOLDER, ['--github-env']);
  const pending = path.join(gh.dir, 'pending');
  fs.mkdirSync(pending);
  const event = { specversion: '1.0', id: 'x', type: 'pipeline.run.finished' };
  fs.writeFileSync(path.join(pending, 'a.ndjson'), `${JSON.stringify(event)}\n`);
  const envFromStep = Object.fromEntries(gh.ghEnv.trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  const r = spawnSync(process.execPath, [path.join(root, 'scripts/emit-event.js'), 'resend', '--dir', pending], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, EVENTS_TOKEN: 'tok', EVENTS_RETRIES: '1', ...envFromStep },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /::warning title=eventos \(reenvio\)::.*EVENTS_URL não configurado/);
  assert.ok(fs.existsSync(path.join(pending, 'a.ndjson')), 'o NDJSON fica para reenvio');
});

// Lint estático: nenhum workflow lê vars.EVENTS_URL, e todo job que usa EVENTS_TOKEN roda o
// passo da URL antes do primeiro passo que envia/lê eventos.
const EMITTERS = ['gates', 'pr', 'release', 'e2e-cluster'];
function jobs(yaml) {
  const body = yaml.slice(yaml.indexOf('\njobs:\n') + 7);
  const out = {};
  let name = null;
  for (const line of body.split('\n')) {
    const m = line.match(/^ {2}([a-z0-9-]+):\s*$/);
    if (m) { name = m[1]; out[name] = []; } else if (name) out[name].push(line);
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.join('\n')]));
}

for (const wf of EMITTERS) {
  test(`${wf}.yml: URL vem do arquivo (sem vars.EVENTS_URL) e o passo roda antes dos emissores`, () => {
    const yaml = fs.readFileSync(path.join(root, `.github/workflows/${wf}.yml`), 'utf8');
    assert.doesNotMatch(yaml, /vars\.EVENTS_URL/);
    assert.doesNotMatch(yaml, /^\s*EVENTS_URL:/m);
    const withToken = Object.entries(jobs(yaml)).filter(([, b]) => b.includes('secrets.EVENTS_TOKEN') && b.includes('steps:'));
    assert.ok(withToken.length > 0);
    for (const [job, block] of withToken) {
      const urlStep = block.indexOf('run: bash scripts/events-url.sh --github-env');
      assert.ok(urlStep > 0, `${wf}/${job} sem o passo da URL`);
      const firstUse = block.search(/scripts\/(emit-event\.js|e2e\.sh|verify-events\.js)/);
      assert.ok(firstUse > urlStep, `${wf}/${job}: passo da URL depois do primeiro emissor`);
    }
  });
}

test('e2e-cluster.yml: a verificação da base é pulada quando EVENTS_URL está vazio', () => {
  const yaml = fs.readFileSync(path.join(root, '.github/workflows/e2e-cluster.yml'), 'utf8');
  assert.match(yaml, /if: always\(\) && inputs\.verify_events && steps\.e2e\.outputs\.deploy_id != '' && env\.EVENTS_URL != ''/);
});
