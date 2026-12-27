#!/usr/bin/env node
/**
 * Verificação das DUAS fontes do canary na base de eventos (docs/events.md).
 *
 *   EVENTS_URL=... EVENTS_TOKEN=... node scripts/verify-events.js --deploy-id <id> --scenario canary|incident [--timeout-s 180]
 *
 * Lê GET /api/deploys/<id>/deliveries (canal da 1ª cópia de cada evento e as
 * repetições) e confere:
 *   1. chegaram eventos do runner (canal api, POST /events);
 *   2. chegaram eventos do Argo Rollouts notifications (canal argo-hook);
 *   3. o mesmo fato chegou pelas duas fontes e a 2ª cópia foi ignorada como
 *      duplicata: uma deploy.canary.step (canary) ou o deploy.rollback (incident);
 *   4. nenhum conflito de id (mesmo id com outro corpo).
 * As notificações do Argo chegam de forma assíncrona: repete a leitura até
 * passar ou estourar o tempo. Sai 0 se tudo passou, 1 se algo falhou, 2 em erro de uso.
 *
 * É um passo de VERIFICAÇÃO (e2e-cluster.yml com verify_events), não um gate:
 * o release nunca roda isto.
 */
const fs = require('node:fs');

const CHANNELS = { api: 'runner (POST /events)', 'argo-hook': 'Argo Rollouts notifications (POST /hooks/argo-rollouts)' };
const TARGET = { canary: 'deploy.canary.step', incident: 'deploy.rollback' };

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  }
  return args;
}

function channelsOf(e) {
  return new Set([e.channel, ...e.repeats.filter((r) => r.outcome === 'duplicate').map((r) => r.channel)]);
}

/** Avalia o retorno de /deliveries. Devolve { ok, checks: [{ ok, text }], rows }. */
function evaluate(d, scenario) {
  const events = (d && d.events) || [];
  const all = events.flatMap((e) => [e.channel, ...e.repeats.map((r) => r.channel)]);
  const type = TARGET[scenario];
  const both = events.filter((e) => e.type === type && channelsOf(e).has('api') && channelsOf(e).has('argo-hook'));
  const checks = [
    { ok: all.includes('api'), text: `eventos do ${CHANNELS.api} chegaram` },
    { ok: all.includes('argo-hook'), text: `eventos do ${CHANNELS['argo-hook']} chegaram` },
    {
      ok: both.length > 0,
      text: `${type} chegou pelas duas fontes e a 2ª cópia foi ignorada como duplicata (${both.length} evento(s): ${both.map((e) => e.id.slice(0, 8)).join(', ') || 'nenhum'})`,
    },
    { ok: (d && d.conflicts) === 0, text: `nenhum conflito de id (mesmo id, outro conteúdo): ${d ? d.conflicts : '?'}` },
  ];
  const rows = events.map((e) => ({
    type: e.type,
    id: e.id.slice(0, 12),
    first: e.channel,
    repeats: e.repeats.map((r) => `${r.outcome}:${r.channel}`).join(' ') || '-',
  }));
  return { ok: checks.every((c) => c.ok), checks, rows };
}

function render(result, { deployId, scenario }) {
  const lines = [`### Verificação da base de eventos: deploy \`${deployId}\` (${scenario})`, '', '| tipo | id | 1ª cópia | repetições |', '|---|---|---|---|'];
  for (const r of result.rows) lines.push(`| ${r.type} | \`${r.id}\` | ${r.first} | ${r.repeats} |`);
  lines.push('');
  for (const c of result.checks) lines.push(`- ${c.ok ? '✅' : '❌'} ${c.text}`);
  lines.push('', result.ok ? '**OK: as duas fontes gravaram e a duplicata foi ignorada.**' : '**FALHOU: ver os itens com ❌ acima.**', '');
  return lines.join('\n');
}

async function fetchDeliveries(url, token, deployId, fetchImpl = fetch) {
  const res = await fetchImpl(`${url.replace(/\/+$/, '')}/api/deploys/${encodeURIComponent(deployId)}/deliveries`, {
    headers: { authorization: `Bearer ${token}`, 'user-agent': 'esteira-agentica-ci' },
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status} em /deliveries`);
  return res.json();
}

async function main(argv = process.argv.slice(2), env = process.env, { fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console } = {}) {
  const args = parseArgs(argv);
  const deployId = args['deploy-id'];
  const scenario = args.scenario;
  if (!deployId || deployId === true || !TARGET[scenario]) {
    log.error('uso: verify-events.js --deploy-id <id> --scenario canary|incident [--timeout-s 180]');
    return 2;
  }
  if (!env.EVENTS_URL || !env.EVENTS_TOKEN) {
    log.error('EVENTS_URL e EVENTS_TOKEN são obrigatórios (a verificação lê a base publicada)');
    return 2;
  }
  const deadline = Date.now() + Number(args['timeout-s'] || 180) * 1000;
  let result = evaluate(null, scenario);
  for (;;) {
    try {
      result = evaluate(await fetchDeliveries(env.EVENTS_URL, env.EVENTS_TOKEN, deployId, fetchImpl), scenario);
    } catch (err) {
      log.log(`aviso: ${err.message}`);
    }
    if (result.ok || Date.now() >= deadline) break;
    log.log(`aguardando eventos (${result.checks.filter((c) => !c.ok).length} verificação(ões) pendente(s))...`);
    await sleep(10000);
  }
  const text = render(result, { deployId, scenario });
  log.log(text);
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, text + '\n');
  if (!result.ok) log.log('::error title=verificação da base de eventos::as duas fontes não foram confirmadas (ver o resumo do job)');
  return result.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code));
}

module.exports = { main, evaluate, render, parseArgs };
