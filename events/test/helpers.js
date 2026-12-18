import { exports } from 'cloudflare:workers';
import { env } from 'cloudflare:workers';
import * as ev from '../src/lib/events.js';

export const TOKEN = 'token-de-teste';
export const PASSWORD = 'senha-de-teste';
export const SHA = 'a'.repeat(40);
export const DEPLOY_SHA = 'b'.repeat(40);

export function call(path, init = {}) {
  return exports.default.fetch(new Request(`https://events.test${path}`, init));
}

export function post(path, body, token = TOKEN) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  return call(path, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
}

export async function login() {
  const res = await call('/login', { method: 'POST', body: new URLSearchParams({ password: PASSWORD }), redirect: 'manual' });
  const cookie = res.headers.get('set-cookie');
  return cookie.split(';')[0];
}

export async function rows(where = '1=1', ...binds) {
  const { results } = await env.DB.prepare(`SELECT id, type, channel, body_hash, time, event FROM events WHERE ${where}`).bind(...binds).all();
  return results;
}

export async function repeats(eventId) {
  const { results } = await env.DB.prepare('SELECT outcome, channel, event FROM event_repeats WHERE event_id = ?1 ORDER BY seq').bind(eventId).all();
  return results;
}

export function ctx(over = {}) {
  return { repository: 'dono/esteira', workflow: 'release', runId: 1000, runAttempt: 1, ...over };
}

export async function gateEvent(over = {}, ctxOver = {}) {
  return ev.gateFinished({
    ctx: ctx(ctxOver),
    time: '2026-12-18T10:00:00Z',
    subject: SHA,
    data: { gate: 'G1', status: 'pass', reason: '58/58 testes passando', measured: 58, threshold: 'todos os testes passando', error_signature: null, duration_s: 4.2, stage: 'release', evidence_url: 'https://github.com/dono/esteira/actions/runs/1000', ...over },
  });
}

export function deployCtx(runId = 2000, over = {}) {
  return ctx({ runId, deployId: ev.deployId(runId, DEPLOY_SHA), ...over });
}
