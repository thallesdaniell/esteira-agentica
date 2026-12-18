/**
 * Worker da base de eventos da esteira.
 *
 *   POST /events                 um evento ou lote (até 500), Bearer EVENTS_TOKEN
 *   POST /hooks/argo-rollouts    webhook do Argo Rollouts notifications, Bearer EVENTS_TOKEN
 *   GET  /                       dashboard (login)
 *   GET  /login, POST /login, POST /logout
 *   GET  /api/dora|deploys|deploys/:id|gates|ai|meta   (?days=7|30|90)
 *   GET  /healthz
 */
import schema from '../schema/event.v1.json';
import { createValidator } from './lib/validate.js';
import { fromArgoNotification } from './lib/events.js';
import { insertEvents } from './store.js';
import { aiApi, deployTimelineApi, deploysApi, doraApi, gatesApi, metaApi, periodDays } from './api.js';
import { canRead, createSession, hasWriteToken, safeEqual, sessionCookie } from './auth.js';
import { APP_JS, DASHBOARD_HTML, LOGIN_HTML } from './dashboard.js';

// (só o default export: o runtime trata todo export nomeado como handler)
const MAX_BATCH = 500;
const MAX_BODY_BYTES = 1024 * 1024;
const validate = createValidator(schema);

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
};
const CSP =
  "default-src 'none'; script-src 'self' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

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
  const { written } = await insertEvents(env.DB, events);
  return json({ accepted: events.length, written, ignored: events.length - written }, 202);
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
  const { written } = await insertEvents(env.DB, events);
  return json({ accepted: events.length, written, ignored: events.length - written, trigger: body && body.trigger }, 202);
}

async function login(request, env) {
  if ((env.AUTH_MODE || 'password') !== 'password') return json({ error: 'login por senha desativado (AUTH_MODE=access)' }, 404);
  const form = await request.formData().catch(() => null);
  const password = form ? form.get('password') : null;
  if (!env.DASHBOARD_PASSWORD || !(await safeEqual(String(password || ''), env.DASHBOARD_PASSWORD))) {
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
          return new Response(APP_JS, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS } });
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

