/**
 * Worker da base de eventos da esteira.
 *
 *   POST /events                 um evento ou lote (até 500), Bearer EVENTS_TOKEN
 *   POST /hooks/argo-rollouts    webhook do Argo Rollouts notifications, Bearer EVENTS_TOKEN
 *   GET  /                       dashboard (login)
 *   GET  /login, POST /login, POST /logout
 *   GET  /api/dora|deploys|deploys/:id|deploys/:id/deliveries|gates|ai|meta   (?days=7|30|90)
 *   GET  /healthz
 *   GET  /fonts/geist-latin.woff2, /fonts/geist-mono-latin.woff2   fontes Geist (públicas, OFL)
 */
import schema from '../schema/event.v1.json';
import { createValidator } from './lib/validate.js';
import { fromArgoNotification } from './lib/events.js';
import { insertEvents } from './store.js';
import { aiApi, deliveriesApi, deployTimelineApi, deploysApi, doraApi, gatesApi, metaApi, periodDays } from './api.js';
import { canRead, createSession, hasWriteToken, loginBlocked, loginClient, recordLoginFailure, safeEqual, sessionCookie } from './auth.js';
import { APP_JS, APP_JS_VERSION, DASHBOARD_HTML, LOGIN_HTML } from './dashboard.js';
import { geistWoff2 } from './fonts/geist.js';
import { geistMonoWoff2 } from './fonts/geist-mono.js';

// (só o default export: o runtime trata todo export nomeado como handler)
const MAX_BATCH = 500;
const FONTS = { '/fonts/geist-latin.woff2': geistWoff2, '/fonts/geist-mono-latin.woff2': geistMonoWoff2 };
const MAX_BODY_BYTES = 1024 * 1024;
const validate = createValidator(schema);

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
};
const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS, ...headers },
  });
}

function html(body, status = 200, headers = {}) {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': CSP, ...SECURITY_HEADERS, ...headers },
  });
}

async function readJson(request) {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > MAX_BODY_BYTES) return { error: json({ error: 'corpo grande demais', max_bytes: MAX_BODY_BYTES }, 413) };
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return { error: json({ error: 'corpo grande demais', max_bytes: MAX_BODY_BYTES }, 413) };
  try {
    return { body: JSON.parse(text) };
  } catch {
    return { error: json({ error: 'JSON inválido', field: '(corpo)' }, 400) };
  }
}

async function postEvents(request, env) {
  if (!(await hasWriteToken(request, env))) return json({ error: 'não autorizado' }, 401, { 'www-authenticate': 'Bearer' });
  const { body, error } = await readJson(request);
  if (error) return error;
  const events = Array.isArray(body) ? body : [body];
  if (events.length === 0) return json({ error: 'lote vazio', field: '(corpo)' }, 400);
  if (events.length > MAX_BATCH) return json({ error: `lote com mais de ${MAX_BATCH} eventos`, field: '(corpo)' }, 413);
  for (let i = 0; i < events.length; i++) {
    const r = validate(events[i]);
    if (!r.ok) {
      // lote atômico: nada é gravado se um evento for inválido
      return json({ error: 'evento inválido', index: Array.isArray(body) ? i : undefined, id: events[i] && events[i].id, field: r.field, message: r.message }, 400);
    }
  }
  return ingestResponse(await insertEvents(env.DB, events, { channel: 'api' }), events.length);
}

/**
 * 202: tudo gravado ou duplicata idêntica (idempotente). 409: algum id já
 * existia com OUTRO corpo; os demais eventos do lote foram gravados e a cópia
 * recusada ficou registrada em event_repeats (nada é sobrescrito).
 */
function ingestResponse(r, accepted, extra = {}) {
  const body = { accepted, written: r.written, ignored: r.duplicates.length, ...extra };
  if (r.conflicts.length === 0) return json(body, 202);
  return json(
    {
      error: 'id já gravado com outro conteúdo (a base é append-only; informação nova vai num evento novo)',
      ...body,
      conflicts: r.conflicts,
    },
    409,
  );
}

async function argoHook(request, env) {
  if (!(await hasWriteToken(request, env))) return json({ error: 'não autorizado' }, 401, { 'www-authenticate': 'Bearer' });
  const { body, error } = await readJson(request);
  if (error) return error;
  const events = await fromArgoNotification(body);
  for (const e of events) {
    const r = validate(e);
    if (!r.ok) return json({ error: 'notificação gerou evento inválido', field: r.field, message: r.message }, 400);
  }
  return ingestResponse(await insertEvents(env.DB, events, { channel: 'argo-hook' }), events.length, { trigger: body && body.trigger });
}

async function login(request, env) {
  if ((env.AUTH_MODE || 'password') !== 'password') return json({ error: 'login por senha desativado (AUTH_MODE=access)' }, 404);
  const client = loginClient(request);
  const limit = await loginBlocked(env.DB, client);
  if (limit.blocked) {
    const min = Math.ceil(limit.retryAfter / 60);
    return html(LOGIN_HTML.replace('<!--erro-->', `<p class="erro" role="alert">Muitas tentativas. Tente de novo em ${min} min.</p>`), 429, { 'retry-after': String(limit.retryAfter) });
  }
  const form = await request.formData().catch(() => null);
  const password = form ? form.get('password') : null;
  if (!env.DASHBOARD_PASSWORD || !(await safeEqual(String(password || ''), env.DASHBOARD_PASSWORD))) {
    await recordLoginFailure(env.DB, client);
    return html(LOGIN_HTML.replace('<!--erro-->', '<p class="erro" role="alert">Senha incorreta.</p>'), 401);
  }
  return new Response(null, { status: 303, headers: { location: '/', 'set-cookie': sessionCookie(await createSession(env)), ...SECURITY_HEADERS } });
}

async function api(request, env, url) {
  if (!(await canRead(request, env))) return json({ error: 'não autorizado' }, 401);
  const days = periodDays(url);
  const path = url.pathname.replace(/\/+$/, '');
  if (path === '/api/dora') return json(await doraApi(env.DB, days));
  if (path === '/api/deploys') return json(await deploysApi(env.DB, days));
  if (path.startsWith('/api/deploys/') && path.endsWith('/deliveries')) {
    const id = decodeURIComponent(path.slice('/api/deploys/'.length, -'/deliveries'.length));
    const d = await deliveriesApi(env.DB, id);
    return d ? json(d) : json({ error: 'deploy não encontrado' }, 404);
  }
  if (path.startsWith('/api/deploys/')) {
    const t = await deployTimelineApi(env.DB, decodeURIComponent(path.slice('/api/deploys/'.length)));
    return t ? json(t) : json({ error: 'deploy não encontrado' }, 404);
  }
  if (path === '/api/gates') return json(await gatesApi(env.DB, days));
  if (path === '/api/ai') return json(await aiApi(env.DB, days));
  if (path === '/api/meta') return json(await metaApi(env.DB));
  return json({ error: 'não encontrado' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method;
    try {
      if (pathname === '/healthz') return json({ status: 'ok' });
      if (pathname === '/events' && method === 'POST') return await postEvents(request, env);
      if (pathname === '/hooks/argo-rollouts' && method === 'POST') return await argoHook(request, env);
      const font = method === 'GET' && FONTS[pathname];
      if (font) return new Response(font(), { headers: { 'content-type': 'font/woff2', 'cache-control': 'public, max-age=31536000, immutable', ...SECURITY_HEADERS } });
      if (pathname === '/login' && method === 'GET') return html(LOGIN_HTML);
      if (pathname === '/login' && method === 'POST') return await login(request, env);
      if (pathname === '/logout' && method === 'POST') {
        return new Response(null, { status: 303, headers: { location: '/login', 'set-cookie': sessionCookie('', 0), ...SECURITY_HEADERS } });
      }
      if (pathname.startsWith('/api/') && method === 'GET') return await api(request, env, url);
      if ((pathname === '/' || pathname === '/app.js') && method === 'GET') {
        if (!(await canRead(request, env))) {
          return pathname === '/' ? new Response(null, { status: 303, headers: { location: '/login', ...SECURITY_HEADERS } }) : json({ error: 'não autorizado' }, 401);
        }
        if (pathname === '/app.js') {
          // A página pede /app.js?v=<hash do conteúdo>: com o hash certo, cache privado imutável
          // (cada deploy muda o hash); sem ele, revalida sempre.
          const cache = url.searchParams.get('v') === APP_JS_VERSION ? 'private, max-age=31536000, immutable' : 'no-cache';
          return new Response(APP_JS, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': cache, ...SECURITY_HEADERS } });
        }
        return html(DASHBOARD_HTML.replace('__AUTH_MODE__', env.AUTH_MODE || 'password'));
      }
      if (['/events', '/hooks/argo-rollouts', '/login', '/logout'].includes(pathname)) return json({ error: 'método não permitido' }, 405);
      return json({ error: 'não encontrado' }, 404);
    } catch (err) {
      console.error(err && err.stack ? err.stack : err);
      return json({ error: 'erro interno' }, 500);
    }
  },
};

