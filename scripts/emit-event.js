#!/usr/bin/env node
'use strict';

/**
 * Grava eventos da esteira na base (Worker + D1, docs/events.md).
 *
 *   emit-event.js gates [--dir gates-report] [--source-commit sha] [--deploy-commit sha] [--evidence-url url]
 *   emit-event.js run-finished --workflow pr.yml --conclusion success|failure|... [--started-at iso | --duration-s N] [--jobs k=v,...]
 *   emit-event.js deploy-started --deploy-id id --source-commit sha --deploy-commit sha [--version v] [--image ref] [--scenario s]
 *   emit-event.js canary --deploy-id id --source-commit sha --runs analysisruns.json [--since iso]
 *   emit-event.js rollback --deploy-id id --source-commit sha --from v --to v [--threshold 0.05] [--aborted-at iso]
 *   emit-event.js deploy-finished --deploy-id id --source-commit sha --result success|failure|aborted
 *                          [--lead-time-s N | --lead-time auto] [--started-at iso] [--restored-at iso]
 *                          [--error-rate N] [--rollback]   (--rollback: aponta para o deploy.rollback deste run)
 *   emit-event.js argo-context --deploy-id id --source-commit sha --deploy-commit sha [--stable-commit sha]
 *                          (imprime o "context" do Argo Rollouts notifications, com o mesmo repo/workflow/run do runner)
 *                          [--github-deployment-id N] [--error-rate x] [--version v]
 *   emit-event.js resend [--dir events-pending]
 *   emit-event.js deploy-id --run-id N --deploy-commit sha        (imprime o deployid)
 *
 * Variáveis: EVENTS_URL, EVENTS_TOKEN, EVENTS_PENDING_DIR (events-pending), EVENTS_RETRIES (4),
 * EVENTS_SIMULATED=1 (falha injetada: grava simulated=true no envelope; o e2e liga no cenário incident),
 * e as do GitHub Actions (GITHUB_REPOSITORY, GITHUB_RUN_ID, ...).
 *
 * SEMPRE sai com 0 (exceto erro de uso = 2): se a base falhar, os eventos vão
 * para NDJSON e um aviso aparece no job summary; um job posterior reenvia.
 */

const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const ev = require('./lib/events');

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

const str = (v) => (typeof v === 'string' && v !== '' && v !== '?' ? v : undefined);
const num = (v) => (str(v) !== undefined && Number.isFinite(Number(v)) ? Number(v) : null);
const iso = (v) => (str(v) && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null);

class UsageError extends Error {}
function need(args, ...keys) {
  for (const k of keys) if (!str(args[k])) throw new UsageError(`--${k} obrigatório`);
}

/** Primeiro commit do PR que levou o commit à main (mesma definição do DORA); sem PR, a data do commit. */
async function firstCommitAt(sha, env = process.env) {
  try {
    if (env.GITHUB_REPOSITORY && (env.GITHUB_TOKEN || env.GH_TOKEN)) {
      const { firstCommitOfPr } = require('./github');
      const first = await firstCommitOfPr(env.GITHUB_REPOSITORY, sha, new Map());
      if (first) return first;
    }
  } catch (err) {
    console.log(`aviso: lead time sem PR (${String(err.message).slice(0, 80)})`);
  }
  const r = spawnSync('git', ['show', '-s', '--format=%cI', sha], { encoding: 'utf8' });
  return r.status === 0 ? iso(r.stdout.trim()) : null;
}

async function build(command, args, env) {
  const ctx = ev.eventContext(env);
  const deployCtx = () => {
    need(args, 'deploy-id', 'source-commit');
    return { ...ctx, deployId: args['deploy-id'] };
  };
  switch (command) {
    case 'gates': {
      const reports = ev.readGateReports(args.dir || 'gates-report');
      return Promise.all(
        reports.map((r) =>
          ev.gateEventFromReport(r, {
            sourceCommit: str(args['source-commit']),
            deployCommit: str(args['deploy-commit']),
            evidenceUrl: str(args['evidence-url']) || str(env.EVENTS_EVIDENCE_URL),
            ctx: { workflow: ctx.workflow, ...(ctx.pr ? { pr: ctx.pr } : {}), ...(ctx.simulated ? { simulated: true } : {}) },
          }),
        ),
      );
    }
    case 'run-finished': {
      need(args, 'workflow', 'conclusion');
      const started = iso(args['started-at']);
      const duration = num(args['duration-s']) ?? (started ? Math.max(0, (Date.now() - Date.parse(started)) / 1000) : null);
      const jobs = str(args.jobs)
        ? Object.fromEntries(args.jobs.split(',').filter(Boolean).map((kv) => kv.split('=').map((x) => x.trim())).filter(([k]) => k))
        : undefined;
      return [
        await ev.shared.runFinished({
          ctx: { ...ctx, workflow: args.workflow },
          time: new Date(),
          subject: str(args.commit) || env.GATE_COMMIT || env.GITHUB_SHA,
          data: { workflow: args.workflow, conclusion: args.conclusion, duration_s: duration === null ? null : Math.round(duration), run_url: ev.runUrl(env), event: env.GITHUB_EVENT_NAME || undefined, jobs },
        }),
      ];
    }
    case 'deploy-started': {
      const c = deployCtx();
      need(args, 'deploy-commit');
      const image = str(args.image) || null;
      const digest = image && /@(sha256:[0-9a-f]{64})$/.exec(image);
      return [
        await ev.shared.deployStarted({
          ctx: c,
          time: new Date(),
          subject: args['source-commit'],
          data: {
            version: str(args.version) || `sandbox-${args['source-commit'].slice(0, 7)}`,
            image_digest: str(args['image-digest']) || (digest ? digest[1] : null),
            image,
            source_commit: args['source-commit'],
            deploy_commit: args['deploy-commit'],
            scenario: str(args.scenario),
          },
        }),
      ];
    }
    case 'canary': {
      const c = deployCtx();
      need(args, 'runs');
      const steps = ev.canaryStepsFromAnalysisRuns(JSON.parse(fs.readFileSync(args.runs, 'utf8')), { since: str(args.since) });
      // o fato (mesmo corpo que o Argo Rollouts notifications manda) + a medição do runner, que aponta para ele
      const out = await Promise.all(
        steps.map(async ({ time, ...m }) => [
          await ev.shared.canaryStep({ ctx: c, time, subject: args['source-commit'], data: m }),
          await ev.shared.canaryMeasured({ ctx: c, time, subject: args['source-commit'], data: m }),
        ]),
      );
      return out.flat();
    }
    case 'rollback': {
      const c = deployCtx();
      need(args, 'from', 'to');
      return [
        await ev.shared.rollback({
          ctx: c,
          time: iso(args['aborted-at']) || new Date(),
          subject: args['source-commit'],
          data: { trigger: 'G9', threshold: num(args.threshold) ?? ev.shared.ERROR_RATE_LIMIT, from_version: args.from, to_version: args.to },
        }),
      ];
    }
    case 'deploy-finished': {
      const c = deployCtx();
      need(args, 'result');
      const now = new Date();
      let lead = num(args['lead-time-s']);
      if (lead === null && args['lead-time'] === 'auto' && args.result === 'success') {
        const first = await firstCommitAt(args['source-commit'], env);
        if (first) lead = Math.max(0, Math.round((now.getTime() - Date.parse(first)) / 1000));
      }
      const started = iso(args['started-at']);
      const rate = num(args['error-rate']);
      return [
        await ev.shared.deployFinished({
          ctx: c,
          time: now,
          subject: args['source-commit'],
          data: {
            result: args.result,
            lead_time_s: lead,
            restored_at: iso(args['restored-at']),
            started_at: started,
            duration_s: started ? Math.max(0, Math.round((now.getTime() - Date.parse(started)) / 1000)) : null,
            error_rate: rate === null ? null : Math.min(1, Math.max(0, rate)),
            version: str(args.version),
            source_commit: args['source-commit'],
            github_deployment_id: num(args['github-deployment-id']),
            log_url: ev.runUrl(env),
            rollback_event_id: args.rollback ? await ev.shared.rollbackId(c) : undefined,
            observed_by: 'e2e',
          },
        }),
      ];
    }
    default:
      throw new UsageError(`comando desconhecido: ${command}`);
  }
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv);
  const [command] = args._;
  try {
    if (command === 'deploy-id') {
      need(args, 'run-id', 'deploy-commit');
      process.stdout.write(ev.shared.deployId(args['run-id'], args['deploy-commit']));
      return 0;
    }
    if (command === 'argo-context') {
      need(args, 'deploy-id', 'source-commit', 'deploy-commit');
      process.stdout.write(ev.argoContext(ev.eventContext(env), args));
      return 0;
    }
    if (command === 'resend') {
      const r = await ev.resendDir(args.dir || env.EVENTS_PENDING_DIR || 'events-pending', { env });
      console.log(`reenvio: ${r.sent} evento(s) de ${r.files} arquivo(s); pendentes: ${r.failed.length}`);
      return 0;
    }
    const events = await build(command, args, env);
    if (events.length === 0) {
      console.log(`eventos (${command}): nada a gravar`);
      return 0;
    }
    if (args['dry-run']) {
      process.stdout.write(ev.toNdjson(events));
      return 0;
    }
    await ev.deliver(events, { label: command, env });
    return 0;
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(`uso: ${err.message} (ver cabeçalho de scripts/emit-event.js)`);
      return 2;
    }
    // qualquer outro erro: avisa e segue (a base de eventos nunca derruba o job)
    console.log(`::warning title=eventos (${command})::falha inesperada ao montar/enviar eventos: ${err && err.message}`);
    return 0;
  }
}

if (require.main === module) {
  main().then((code) => process.exit(code));
}

module.exports = { main, parseArgs, firstCommitAt };
