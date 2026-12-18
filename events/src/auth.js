/**
 * Autenticação do Worker.
 *
 *  - Escrita (POST /events, POST /hooks/argo-rollouts): Bearer EVENTS_TOKEN.
 *  - Leitura (dashboard "/" e GET /api/*), conforme AUTH_MODE:
 *      password (padrão): login com DASHBOARD_PASSWORD -> cookie de sessão
 *        assinado (HMAC-SHA256), HttpOnly, Secure, SameSite=Strict.
 *      access: Cloudflare Access na frente; o Worker confere o JWT
 *        (Cf-Access-Jwt-Assertion) contra as chaves do time (ACCESS_TEAM_DOMAIN)
 *        e o audience (ACCESS_AUD).
 *    Nos dois modos a API de leitura também aceita Bearer EVENTS_TOKEN (dora.js no CI).
 */

export const COOKIE = 'esteira_session';
export const SESSION_TTL_S = 7 * 24 * 3600;

const enc = new TextEncoder();

function b64url(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(str) {
  const s = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(s);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', enc.encode(`esteira-session|${secret}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

/** Comparação em tempo constante (compara os HMACs das duas strings). */
export async function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const key = await crypto.subtle.importKey('raw', crypto.getRandomValues(new Uint8Array(32)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const [x, y] = await Promise.all([crypto.subtle.sign('HMAC', key, enc.encode(a)), crypto.subtle.sign('HMAC', key, enc.encode(b))]);
  const ua = new Uint8Array(x);
  const ub = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < ua.length; i++) diff |= ua[i] ^ ub[i];
  return diff === 0;
}

export function bearer(request) {
  const h = request.headers.get('authorization') || '';
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  return m ? m[1].trim() : null;
}

export async function hasWriteToken(request, env) {
  const t = bearer(request);
  return Boolean(env.EVENTS_TOKEN) && Boolean(t) && (await safeEqual(t, env.EVENTS_TOKEN));
}

function sessionSecret(env) {
  return env.SESSION_SECRET || env.DASHBOARD_PASSWORD || '';
}

export async function createSession(env, now = Date.now()) {
  const exp = Math.floor(now / 1000) + SESSION_TTL_S;
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(sessionSecret(env)), enc.encode(String(exp)));
  return `${exp}.${b64url(sig)}`;
}

export async function verifySession(value, env, now = Date.now()) {
  if (!value || !sessionSecret(env)) return false;
  const [exp, sig] = value.split('.');
  if (!/^\d+$/.test(exp || '') || !sig || Number(exp) * 1000 < now) return false;
  try {
    return await crypto.subtle.verify('HMAC', await hmacKey(sessionSecret(env)), fromB64url(sig), enc.encode(exp));
  } catch {
    return false;
  }
}

export function readCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

export function sessionCookie(value, maxAge = SESSION_TTL_S) {
  return `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}

// ---------------------------------------------------------------- Access (JWT)

let jwksCache = { url: null, at: 0, keys: [] };

async function accessKeys(env, fetchImpl) {
  const url = `https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`;
  if (jwksCache.url === url && Date.now() - jwksCache.at < 3600 * 1000) return jwksCache.keys;
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`certs do Access: HTTP ${res.status}`);
  const body = await res.json();
  jwksCache = { url, at: Date.now(), keys: body.keys || [] };
  return jwksCache.keys;
}

export function resetAccessCache() {
  jwksCache = { url: null, at: 0, keys: [] };
}

/** Confere o JWT do Cloudflare Access (RS256, aud, exp, iss). */
export async function verifyAccessJwt(token, env, { fetchImpl = fetch, now = Date.now() } = {}) {
  if (!token || !env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  let header;
  let payload;
  try {
    header = JSON.parse(new TextDecoder().decode(fromB64url(parts[0])));
    payload = JSON.parse(new TextDecoder().decode(fromB64url(parts[1])));
  } catch {
    return false;
  }
  if (header.alg !== 'RS256') return false;
  const jwk = (await accessKeys(env, fetchImpl)).find((k) => k.kid === header.kid);
  if (!jwk) return false;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, fromB64url(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
  if (!ok) return false;
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(env.ACCESS_AUD)) return false;
  if (typeof payload.exp !== 'number' || payload.exp * 1000 < now) return false;
  if (payload.iss && payload.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) return false;
  return true;
}

/** Pode ler o dashboard e a API? */
export async function canRead(request, env, opts = {}) {
  if (await hasWriteToken(request, env)) return true;
  if ((env.AUTH_MODE || 'password') === 'access') {
    return verifyAccessJwt(request.headers.get('cf-access-jwt-assertion'), env, opts);
  }
  return verifySession(readCookie(request, COOKIE), env);
}

// ------------------------------------------------ limite de tentativas de login

/** Falhas permitidas por janela: por cliente (IP) e no total (contra tentativa distribuída). */
export const LOGIN_WINDOW_S = 15 * 60;
export const LOGIN_MAX_PER_CLIENT = 5;
export const LOGIN_MAX_GLOBAL = 50;

export function loginClient(request) {
  return (request.headers.get('cf-connecting-ip') || 'desconhecido').slice(0, 64);
}

/**
 * Bloqueado quando o IP já errou LOGIN_MAX_PER_CLIENT vezes (ou todos juntos
 * LOGIN_MAX_GLOBAL vezes) nos últimos 15 min. Enquanto bloqueado nem a senha
 * certa é conferida. Devolve { blocked, retryAfter (s) }.
 */
export async function loginBlocked(db, client, now = Date.now()) {
  const since = new Date(now - LOGIN_WINDOW_S * 1000).toISOString();
  const row = await db
    .prepare(
      `SELECT SUM(client = ?1) AS mine, COUNT(*) AS total,
              MIN(CASE WHEN client = ?1 THEN at END) AS first_mine, MIN(at) AS first_any
       FROM login_failures WHERE at >= ?2`,
    )
    .bind(client, since)
    .first();
  const mine = Number((row && row.mine) || 0);
  const total = Number((row && row.total) || 0);
  if (mine < LOGIN_MAX_PER_CLIENT && total < LOGIN_MAX_GLOBAL) return { blocked: false, retryAfter: 0 };
  const first = mine >= LOGIN_MAX_PER_CLIENT ? row.first_mine : row.first_any;
  const retryAfter = Math.max(1, Math.ceil((Date.parse(first) + LOGIN_WINDOW_S * 1000 - now) / 1000));
  return { blocked: true, retryAfter };
}

export async function recordLoginFailure(db, client, now = Date.now()) {
  const old = new Date(now - 24 * 3600 * 1000).toISOString();
  await db.batch([
    db.prepare('INSERT INTO login_failures (client, at) VALUES (?1, ?2)').bind(client, new Date(now).toISOString()),
    db.prepare('DELETE FROM login_failures WHERE at < ?1').bind(old),
  ]);
}
