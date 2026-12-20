'use strict';

// events/scripts/deploy.sh (o que o events-deploy.yml roda) com wrangler e curl falsos:
// D1 existe, D1 não existe, secret faltando, subdomínio workers.dev ausente; e nenhum
// valor de secret aparece na saída nem nos argumentos passados ao wrangler/curl.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '../..');
const script = path.join(root, 'events/scripts/deploy.sh');

const SECRETS = {
  CLOUDFLARE_API_TOKEN: 'cf-token-SEGREDO-aaa111',
  CLOUDFLARE_ACCOUNT_ID: 'acct-SEGREDO-bbb222',
  EVENTS_TOKEN: 'events-SEGREDO-ccc333',
  DASHBOARD_PASSWORD: 'senha $(nao-expande) SEGREDO-ddd444',
};
const DB_ID = '11111111-2222-3333-4444-555555555555';
const GOOD_URL = 'https://esteira-events.conta.workers.dev'; // name do wrangler.toml + subdomínio do SUB_OK

// wrangler falso: registra argv (uma linha por chamada) e o stdin de `secret put` em arquivos
// separados; `d1 list --json` lê o estado de d1.json; `d1 create` grava nele.
const FAKE_WRANGLER = `#!/usr/bin/env node
const fs = require('fs'); const path = require('path');
const dir = process.env.FAKE_DIR; const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'wrangler-argv.log'), JSON.stringify(args) + '\\n');
const dbFile = path.join(dir, 'd1.json');
const dbs = () => JSON.parse(fs.readFileSync(dbFile, 'utf8'));
const cmd = args.slice(0, 2).join(' ');
if (cmd === 'd1 list') { console.log(JSON.stringify(dbs(), null, 2)); }
else if (cmd === 'd1 create') { fs.writeFileSync(dbFile, JSON.stringify([...dbs(), { uuid: '${DB_ID}', name: args[2] }])); console.log('✅ Successfully created DB'); }
else if (cmd === 'd1 migrations') { console.log('migrations applied'); }
else if (cmd === 'secret put') { const v = fs.readFileSync(0, 'utf8'); fs.writeFileSync(path.join(dir, 'secret-' + args[2]), v); console.log('✨ Success! Uploaded secret ' + args[2]); }
else if (args[0] === 'deploy') { console.log('Deployed esteira-events\\n  https://esteira-events.conta.workers.dev'); }
else { console.error('comando inesperado: ' + args.join(' ')); process.exit(9); }
`;

// curl falso: guarda argv e stdin (config com o header) e responde FAKE_SUBDOMAIN_RESPONSE.
const FAKE_CURL = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$FAKE_DIR/curl-argv.log"
cat > "$FAKE_DIR/curl-stdin"
printf '%s' "$FAKE_SUBDOMAIN_RESPONSE"
`;

const SUB_OK = JSON.stringify({ success: true, errors: [], result: { subdomain: 'conta' } });
const SUB_MISSING = JSON.stringify({ success: false, errors: [{ code: 10007, message: 'workers.api.error.not_found' }], result: null });
const SUB_AUTH = JSON.stringify({ success: false, errors: [{ code: 10000, message: 'Authentication error' }], result: null });

function setup({ dbs = [], env = {}, subdomain = SUB_OK, urlFile = `# comentário\n${GOOD_URL}\n` } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'events-deploy-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'wrangler'), FAKE_WRANGLER, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'curl'), FAKE_CURL, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'd1.json'), JSON.stringify(dbs));
  fs.copyFileSync(path.join(root, 'events/wrangler.toml'), path.join(dir, 'wrangler.toml'));
  fs.writeFileSync(path.join(dir, 'events-url.txt'), urlFile);
  const summary = path.join(dir, 'summary.md');
  const res = spawnSync('bash', [script], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: dir,
      FAKE_DIR: dir,
      FAKE_SUBDOMAIN_RESPONSE: subdomain,
      WRANGLER: path.join(bin, 'wrangler'),
      EVENTS_URL_FILE: path.join(dir, 'events-url.txt'),
      GITHUB_ACTIONS: 'true',
      GITHUB_STEP_SUMMARY: summary,
      ...SECRETS,
      ...env,
    },
  });
  const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : '');
  return {
    status: res.status,
    out: res.stdout + res.stderr,
    calls: read('wrangler-argv.log').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)),
    curlArgv: read('curl-argv.log'),
    curlStdin: read('curl-stdin'),
    secret: (n) => read(`secret-${n}`),
    toml: read('wrangler.toml'),
    summary: read('summary.md'),
  };
}

// O log não pode ter nenhum valor; as linhas ::add-mask:: são a exceção (o runner as consome
// e não as mostra), então saem antes da conferência.
function assertNoSecretInLog(r) {
  const visible = r.out.split('\n').filter((l) => !l.startsWith('::add-mask::')).join('\n') + r.summary;
  for (const [name, value] of Object.entries(SECRETS)) {
    if (name === 'CLOUDFLARE_ACCOUNT_ID') continue; // vai na URL da API; o Actions mascara como secret
    assert.ok(!visible.includes(value), `${name} apareceu no log`);
    assert.ok(!JSON.stringify(r.calls).includes(value), `${name} foi para o argv do wrangler`);
    assert.ok(!r.curlArgv.includes(value), `${name} foi para o argv do curl`);
  }
}

test('deploy.sh: D1 já existe → não cria, fixa o id, grava secrets por stdin e publica', () => {
  const r = setup({ dbs: [{ uuid: DB_ID, name: 'esteira-events' }, { uuid: '99999999-9999-9999-9999-999999999999', name: 'outro' }] });
  assert.equal(r.status, 0, r.out);
  const cmds = r.calls.map((c) => c.slice(0, 2).join(' '));
  assert.deepEqual(cmds, ['d1 list', 'd1 migrations', 'secret put', 'secret put', 'deploy']);
  assert.match(r.toml, new RegExp(`^database_id = "${DB_ID}"$`, 'm'));
  assert.equal(r.secret('EVENTS_TOKEN'), SECRETS.EVENTS_TOKEN);
  assert.equal(r.secret('DASHBOARD_PASSWORD'), SECRETS.DASHBOARD_PASSWORD);
  assert.match(r.curlArgv, /\/accounts\/acct-SEGREDO-bbb222\/workers\/subdomain/);
  assert.match(r.curlStdin, /Authorization: Bearer cf-token-SEGREDO-aaa111/);
  assert.match(r.out, /D1 "esteira-events" já existe/);
  assert.match(r.summary, /URL: https:\/\/esteira-events\.conta\.workers\.dev/);
  assertNoSecretInLog(r);
});

test('deploy.sh: D1 não existe → cria uma vez e usa o id novo', () => {
  const r = setup({ dbs: [] });
  assert.equal(r.status, 0, r.out);
  const cmds = r.calls.map((c) => c.slice(0, 2).join(' '));
  assert.deepEqual(cmds, ['d1 list', 'd1 create', 'd1 list', 'd1 migrations', 'secret put', 'secret put', 'deploy']);
  assert.deepEqual(r.calls[1], ['d1', 'create', 'esteira-events']);
  assert.match(r.toml, new RegExp(`^database_id = "${DB_ID}"$`, 'm'));
  assert.match(r.out, /não existe: criando/);
  assertNoSecretInLog(r);
});

for (const name of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'EVENTS_TOKEN', 'DASHBOARD_PASSWORD']) {
  test(`deploy.sh: sem ${name} → falha antes de chamar a Cloudflare, citando o nome`, () => {
    const r = setup({ env: { [name]: '' } });
    assert.equal(r.status, 1);
    assert.match(r.out, new RegExp(`::error title=events-deploy::faltam secrets do repositório: ${name}\\.`));
    assert.match(r.summary, /events-deploy falhou/);
    assert.equal(r.calls.length, 0);
    assert.equal(r.curlArgv, '');
    assertNoSecretInLog(r);
  });
}

test('deploy.sh: vários secrets faltando → lista todos', () => {
  const r = setup({ env: { EVENTS_TOKEN: '', DASHBOARD_PASSWORD: '' } });
  assert.equal(r.status, 1);
  assert.match(r.out, /faltam secrets do repositório: EVENTS_TOKEN DASHBOARD_PASSWORD\./);
});

test('deploy.sh: subdomínio workers.dev ausente → falha clara sem tocar no D1 nem no Worker', () => {
  const r = setup({ subdomain: SUB_MISSING, dbs: [{ uuid: DB_ID, name: 'esteira-events' }] });
  assert.equal(r.status, 1);
  assert.match(r.out, /a conta não tem subdomínio workers\.dev/);
  assert.equal(r.calls.length, 0);
  assertNoSecretInLog(r);
});

test('deploy.sh: token recusado ao ler o subdomínio → falha citando as permissões', () => {
  const r = setup({ subdomain: SUB_AUTH });
  assert.equal(r.status, 1);
  assert.match(r.out, /token da Cloudflare foi recusado.*códigos 10000/);
  assert.equal(r.calls.length, 0);
  assertNoSecretInLog(r);
});

test('deploy.sh: mascara os 4 valores no Actions e não usa set -x', () => {
  const r = setup({ dbs: [{ uuid: DB_ID, name: 'esteira-events' }] });
  for (const value of Object.values(SECRETS)) assert.ok(r.out.includes(`::add-mask::${value}`));
  assert.doesNotMatch(fs.readFileSync(script, 'utf8'), /^\s*set -[a-z]*x/m);
});

test('deploy.sh: URL do arquivo coincide com a API → segue e diz que confere', () => {
  const r = setup({ dbs: [{ uuid: DB_ID, name: 'esteira-events' }] });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /URL da base confere com o arquivo: https:\/\/esteira-events\.conta\.workers\.dev/);
  assert.doesNotMatch(r.out + r.summary, /gh variable set/);
});

test('deploy.sh: URL do arquivo diverge da API → ::error:: antes de tocar no D1 e no Worker', () => {
  const r = setup({ urlFile: 'https://esteira-events.outra-conta.workers.dev\n' });
  assert.equal(r.status, 1);
  assert.match(r.out, /::error title=events-deploy::events\/config\/events-url\.txt diz https:\/\/esteira-events\.outra-conta\.workers\.dev, mas este deploy publica em https:\/\/esteira-events\.conta\.workers\.dev/);
  assert.equal(r.calls.length, 0);
  assertNoSecretInLog(r);
});

test('deploy.sh: arquivo ainda placeholder → ::error:: dizendo a linha exata a commitar', () => {
  const r = setup({ urlFile: fs.readFileSync(path.join(root, 'events/config/events-url.txt'), 'utf8') });
  assert.equal(r.status, 1);
  assert.match(r.out, /::error title=events-deploy::events\/config\/events-url\.txt ainda é placeholder\. Troque a última linha por https:\/\/esteira-events\.conta\.workers\.dev e commite/);
  assert.equal(r.calls.length, 0);
});

test('deploy.sh: URL inválida no arquivo → ::error:: com a URL esperada', () => {
  const r = setup({ urlFile: 'http://esteira-events.conta.workers.dev\n' });
  assert.equal(r.status, 1);
  assert.match(r.out, /URL inválida\. Use https:\/\/esteira-events\.conta\.workers\.dev/);
  assert.equal(r.calls.length, 0);
});
