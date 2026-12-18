#!/usr/bin/env node
'use strict';

/**
 * Executor dos gates determinísticos.
 *
 *   node scripts/gate.js run G1 G2 ...  [--stage pr|release|local] [--image ref]
 *   node scripts/gate.js run-all --stage pr|release|image|local [--image ref]
 *   node scripts/gate.js summary [--title "..."]   # job summary + gates-report/summary.md
 *   node scripts/gate.js comment                    # comentário único no PR (atualizado a cada run)
 *   node scripts/gate.js statuses                   # um commit status por gate (aparece no PR)
 *   node scripts/gate.js check [--gates G8]         # sai com 1 se algum gate bloqueante falhou
 *
 * Nenhum gate derruba o comando `run`: todos rodam, todos geram evidência,
 * e só o `check` decide se o job fica vermelho.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { GATES, STAGE_GATES, REPORT_DIR } = require('./gates-catalog');
const { combineSteps, buildReport, blockingFailures, renderMarkdown, sortReports } = require('./lib/report');
const { runContext } = require('./lib/context');
const { gh, currentJobUrl } = require('./github');

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) args[key] = true;
      else args[key] = argv[++i];
    } else args._.push(a);
  }
  return args;
}

function exec(cmd) {
  const res = spawnSync(cmd[0], cmd.slice(1), { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  return {
    code: res.status === null ? -1 : res.status,
    stdout: res.stdout || '',
    stderr: (res.stderr || '') + (res.error ? `\n${res.error.message}` : ''),
  };
}

function toolVersion(gate) {
  if (!gate.versionCmd) return null;
  const r = exec(gate.versionCmd);
  if (r.code !== 0) return null;
  return (r.stdout || r.stderr).trim().split('\n')[0].slice(0, 120);
}

function runGate(id, ctx) {
  const gate = GATES[id];
  if (!gate) throw new Error(`gate desconhecido: ${id}`);
  fs.mkdirSync(REPORT_DIR, { recursive: true });
  const logFile = path.join(REPORT_DIR, `${id}.log`);
  const log = [];
  const startedAt = new Date().toISOString();
  const results = [];

  if (gate.needsImage && !ctx.image) {
    results.push({ status: 'error', value: null, display: 'imagem não informada', errors: ['--image ausente'] });
  } else {
    for (const step of gate.steps) {
      if (step.fn) {
        const r = step.fn(ctx);
        log.push(`# ${step.label || 'função interna'}\n${JSON.stringify(r, null, 2)}`);
        results.push({ label: step.label, ...r });
        continue;
      }
      const cmd = typeof step.cmd === 'function' ? step.cmd(ctx) : step.cmd;
      const r = exec(cmd);
      log.push(`$ ${cmd.join(' ')}\n# exit code: ${r.code}\n--- stdout ---\n${r.stdout}\n--- stderr ---\n${r.stderr}`);
      let parsed;
      try {
        parsed = step.parse(r);
      } catch (err) {
        parsed = { status: 'error', value: null, errors: [`parser: ${err.message}`] };
      }
      if (parsed.status === 'error' && r.stderr.trim()) {
        parsed.errors = [...(parsed.errors || []), ...r.stderr.trim().split('\n').slice(-5)];
      }
      results.push({ label: step.label, ...parsed });
    }
  }

  const finishedAt = new Date().toISOString();
  fs.writeFileSync(logFile, log.join('\n\n'));
  const report = buildReport({
    id,
    gate,
    result: combineSteps(results),
    ctx,
    startedAt,
    finishedAt,
    toolVersion: toolVersion(gate),
    logFile,
  });
  fs.writeFileSync(path.join(REPORT_DIR, `${id}.json`), JSON.stringify(report, null, 2) + '\n');
  const icon = { pass: 'ok  ', warn: 'WARN', fail: 'FAIL', error: 'ERRO', skip: 'skip' }[report.status];
  console.log(`[${icon}] ${id} ${gate.name}: ${report.measured.display}`);
  return report;
}

function loadReports() {
  if (!fs.existsSync(REPORT_DIR)) return [];
  return fs
    .readdirSync(REPORT_DIR)
    .filter((f) => /^[GW]\d+\.json$/.test(f))
    .map((f) => JSON.parse(fs.readFileSync(path.join(REPORT_DIR, f), 'utf8')));
}

const STATE = { pass: 'success', warn: 'success', skip: 'success', fail: 'failure', error: 'error' };

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const [command, ...ids] = args._;
  const ctx = runContext(process.env, {
    ...(args.stage ? { stage: args.stage } : {}),
    ...(args.image ? { image: args.image } : {}),
  });

  switch (command) {
    case 'run':
    case 'run-all': {
      const list = command === 'run-all' ? STAGE_GATES[ctx.stage || 'local'] : ids;
      if (!list || list.length === 0) throw new Error('nenhum gate selecionado');
      if (process.env.GITHUB_ACTIONS && !process.env.GATE_LOG_URL) ctx.logUrl = await currentJobUrl();
      for (const id of list) runGate(id, ctx);
      return 0;
    }
    case 'summary': {
      const md = renderMarkdown(loadReports(), { title: args.title, runUrl: ctx.runUrl });
      fs.mkdirSync(REPORT_DIR, { recursive: true });
      fs.writeFileSync(path.join(REPORT_DIR, 'summary.md'), md);
      if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
      else console.log(md);
      return 0;
    }
    case 'comment': {
      if (!ctx.pr || !ctx.repository) {
        console.log('sem PR no contexto; comentário ignorado');
        return 0;
      }
      const marker = `<!-- gates-report:${args.marker || 'pr'} -->`;
      const body = `${marker}\n${renderMarkdown(loadReports(), { title: args.title, runUrl: ctx.runUrl })}\n\n<sub>commit ${ctx.commit} · tentativa ${ctx.runAttempt}</sub>`;
      const comments = await gh('GET', `/repos/${ctx.repository}/issues/${ctx.pr}/comments?per_page=100`);
      const existing = comments.find((c) => c.body && c.body.startsWith(marker));
      if (existing) await gh('PATCH', `/repos/${ctx.repository}/issues/comments/${existing.id}`, { body });
      else await gh('POST', `/repos/${ctx.repository}/issues/${ctx.pr}/comments`, { body });
      console.log(`comentário ${existing ? 'atualizado' : 'criado'} no PR #${ctx.pr}`);
      return 0;
    }
    case 'statuses': {
      if (!ctx.repository || !ctx.commit) return 0;
      for (const r of sortReports(loadReports())) {
        await gh('POST', `/repos/${ctx.repository}/statuses/${ctx.commit}`, {
          state: STATE[r.status],
          context: `gate/${r.gate} ${r.name}`,
          description: `${r.blocking ? '' : '[aviso] '}${r.measured.display}`.slice(0, 140),
          target_url: r.log_url || ctx.runUrl,
        });
      }
      console.log('commit statuses publicados');
      return 0;
    }
    case 'check': {
      const only = args.gates ? String(args.gates).split(',') : null;
      const reports = loadReports().filter((r) => !only || only.includes(r.gate));
      if (only && reports.length < only.length) {
        console.error(`faltam relatórios de gates: esperados ${only.join(',')}`);
        return 1;
      }
      const blocked = blockingFailures(reports);
      for (const r of reports.filter((x) => x.status === 'warn')) console.log(`::warning title=${r.gate} ${r.name}::${r.measured.display}`);
      if (blocked.length) {
        for (const r of blocked) console.log(`::error title=${r.gate} ${r.name}::${r.status}: ${r.measured.display} (critério: ${r.criterion})`);
        console.error(`BLOQUEADO por ${blocked.map((r) => r.gate).join(', ')}`);
        return 1;
      }
      console.log(`liberado: ${reports.length} gate(s) avaliados, nenhum bloqueante falhou`);
      return 0;
    }
    default:
      console.error('uso: gate.js run|run-all|summary|comment|statuses|check');
      return 2;
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err.stack || err.message);
    process.exit(1);
  },
);
