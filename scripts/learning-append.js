#!/usr/bin/env node
'use strict';

/**
 * Grava resultados de gates e desfechos de deploy no branch learning-data.
 *
 *   node scripts/learning-append.js gates [--dir gates-report] [--source-commit sha] [--deploy-commit sha] [--dry-run]
 *   node scripts/learning-append.js deploy --status success|failure|rollback \
 *        --commit <sha> [--source-commit sha] [--deploy-commit sha] [--value 0.02] [--message "..."]
 *        [--deployment-id N] [--image ref] [--started-at iso] [--aborted-at iso] [--restored-at iso] [--out deploy.json] [--dry-run]
 *        --out grava o mesmo registro no artefato do run (gates-report-deploy): é a FONTE
 *        do DORA (lib/dora-source.js); o learning-data é cache (correção 13)
 *
 * source_commit = código (main); deploy_commit = commit de promoção em env/sandbox.
 *
 * Variáveis: LEARNING_BRANCH (padrão learning-data), LEARNING_REMOTE (origin).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { gateRecord, deployRecord, reconcile, toJsonl, groupByFile, publishWithRetry } = require('./lib/learning');
const { runContext } = require('./lib/context');

const BRANCH = process.env.LEARNING_BRANCH || 'learning-data';
const REMOTE = process.env.LEARNING_REMOTE || 'origin';

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2);
      const next = argv[i + 1];
      args[key] = next === undefined || next.startsWith('--') ? true : argv[++i];
    } else args._.push(argv[i]);
  }
  return args;
}

/** valor de flag: `--x ""` ou `--x` sem valor viram undefined */
function str(v) {
  return typeof v === 'string' && v !== '' ? v : undefined;
}

function git(cwd, args, { allowFail = false } = {}) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0 && !allowFail) {
    throw new Error(`git ${args.join(' ')} falhou: ${(r.stderr || '').trim()}`);
  }
  return r;
}

const README = `# learning-data

Branch append-only com os resultados de cada gate e o desfecho de cada deploy,
uma linha JSON por evento. Schema: docs/learning-data.md no branch main.
Não edite à mão: escrito por scripts/learning-append.js.
`;

async function publish(records) {
  const root = git(process.cwd(), ['rev-parse', '--show-toplevel']).stdout.trim();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'learning-'));
  const tmpBranch = `learning-tmp-${process.pid}-${Date.now()}`;
  git(root, ['worktree', 'add', '--quiet', '--detach', dir]);
  const ident = ['-c', 'user.name=esteira-bot', '-c', 'user.email=esteira-bot@users.noreply.github.com'];
  const groups = groupByFile(records);
  try {
    const ops = {
      sync: () => {
        const f = git(dir, ['fetch', '--quiet', REMOTE, `+refs/heads/${BRANCH}:refs/remotes/${REMOTE}/${BRANCH}`], { allowFail: true });
        if (f.status === 0) {
          git(dir, ['checkout', '--quiet', '-B', tmpBranch, `${REMOTE}/${BRANCH}`]);
          git(dir, ['reset', '--quiet', '--hard', `${REMOTE}/${BRANCH}`]);
        } else {
          // primeiro uso: cria o branch órfão
          git(dir, ['checkout', '--quiet', '--orphan', tmpBranch]);
          git(dir, ['rm', '-r', '-f', '--quiet', '.'], { allowFail: true });
          git(dir, ['clean', '-fdxq']);
          fs.writeFileSync(path.join(dir, 'README.md'), README);
        }
      },
      append: (g) => {
        for (const [file, recs] of Object.entries(g)) {
          const full = path.join(dir, file);
          fs.mkdirSync(path.dirname(full), { recursive: true });
          fs.appendFileSync(full, toJsonl(recs));
        }
      },
      commit: (msg) => {
        git(dir, ['add', '-A']);
        git(dir, [...ident, 'commit', '--quiet', '-m', msg]);
      },
      push: () => git(dir, ['push', '--quiet', REMOTE, `HEAD:refs/heads/${BRANCH}`], { allowFail: true }).status === 0,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    };
    const first = records[0];
    const message = `learning: ${records.length} evento(s) ${first.kind} commit ${String(first.commit).slice(0, 12)} run ${first.run_id}#${first.run_attempt}`;
    const attempt = await publishWithRetry(ops, groups, { message });
    console.log(`learning-data: ${records.length} linha(s) publicada(s) em ${BRANCH} (tentativa ${attempt})`);
  } finally {
    git(root, ['worktree', 'remove', '--force', dir], { allowFail: true });
    git(root, ['branch', '-D', tmpBranch], { allowFail: true });
  }
}

/** max_error_rate do G9 (policy/data/g9.json); null se ilegível (aí nada é recalculado, com aviso). */
function loadMaxErrorRate() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'policy', 'data', 'g9.json'), 'utf8')).g9.max_error_rate;
  } catch (err) {
    console.log(`::warning title=learning-data::sem max_error_rate do G9 (${err.message}); status não recalculado`);
    return null;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const [command] = args._;
  let records;
  if (command === 'gates') {
    const dir = args.dir || 'gates-report';
    records = fs
      .readdirSync(dir)
      .filter((f) => /^[GW]\d+\.json$/.test(f))
      .sort()
      .map((f) =>
        gateRecord(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')), new Date(), {
          sourceCommit: str(args['source-commit']),
          deployCommit: str(args['deploy-commit']),
        }),
      );
  } else if (command === 'deploy') {
    const ctx = runContext();
    records = [
      deployRecord({
        status: args.status,
        commit: args.commit || ctx.commit,
        sourceCommit: str(args['source-commit']),
        deployCommit: str(args['deploy-commit']),
        startedAt: str(args['started-at']),
        abortedAt: str(args['aborted-at']),
        restoredAt: str(args['restored-at']),
        pr: args.pr || ctx.pr,
        value: args.value,
        message: args.message,
        deploymentId: args['deployment-id'],
        image: args.image,
        repository: ctx.repository,
        workflow: ctx.workflow,
        runId: ctx.runId,
        runAttempt: ctx.runAttempt,
        logUrl: args['log-url'] || ctx.runUrl,
      }),
    ];
  } else {
    console.error('uso: learning-append.js gates|deploy ...');
    return 2;
  }
  if (records.length === 0) {
    console.log('nada a gravar');
    return 0;
  }
  // status recalculado a partir de measured_value e do limite do G9 antes de gravar
  const maxErrorRate = loadMaxErrorRate();
  records = records.map((r) => reconcile(r, { maxErrorRate }));
  for (const r of records.filter((x) => x.status === 'inconsistent')) {
    console.log(`::warning title=learning-data::${r.kind} ${r.gate} gravado como inconsistent: ${r.inconsistency}`);
  }
  // antes de publicar: a fonte existe mesmo se o push no learning-data falhar
  if (command === 'deploy' && str(args.out)) {
    fs.mkdirSync(path.dirname(args.out), { recursive: true });
    fs.writeFileSync(args.out, JSON.stringify(records[0], null, 2) + '\n');
  }
  if (args['dry-run']) {
    process.stdout.write(toJsonl(records));
    return 0;
  }
  await publish(records);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err.message);
    process.exit(1);
  },
);
