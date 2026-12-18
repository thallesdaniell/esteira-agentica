import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { call, login, PASSWORD, TOKEN } from './helpers.js';
import { LOGIN_MAX_GLOBAL, LOGIN_MAX_PER_CLIENT, LOGIN_WINDOW_S, loginBlocked } from '../src/auth.js';
import { COOKIE, createSession, resetAccessCache, verifyAccessJwt, verifySession, canRead } from '../src/auth.js';

describe('dashboard: login por senha (AUTH_MODE=password)', () => {
  it('sem sessão: / redireciona para /login e a API responde 401', async () => {
    const res = await call('/', { redirect: 'manual' });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/login');
    for (const p of ['/api/dora', '/api/deploys', '/api/gates', '/api/ai', '/api/meta', '/api/deploys/x', '/app.js']) {
      expect((await call(p)).status, p).toBe(401);
    }
  });

  it('página de login é servida com CSP', async () => {
    const res = await call('/login');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(await res.text()).toContain('name="password"');
  });

  it('senha errada: 401 e nenhum cookie', async () => {
    const res = await call('/login', { method: 'POST', body: new URLSearchParams({ password: 'errada' }), redirect: 'manual' });
    expect(res.status).toBe(401);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await res.text()).toContain('Senha incorreta');
  });

  it('senha certa: cookie HttpOnly/Secure/SameSite=Strict libera dashboard e API', async () => {
    const res = await call('/login', { method: 'POST', body: new URLSearchParams({ password: PASSWORD }), redirect: 'manual' });
    expect(res.status).toBe(303);
    const setCookie = res.headers.get('set-cookie');
    expect(setCookie).toMatch(new RegExp(`^${COOKIE}=`));
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Strict');
    const cookie = setCookie.split(';')[0];
    const page = await call('/', { headers: { cookie } });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('Recomendações da IA');
    expect((await call('/app.js', { headers: { cookie } })).status).toBe(200);
    expect((await call('/api/meta', { headers: { cookie } })).status).toBe(200);
  });

  it('API de leitura aceita Bearer EVENTS_TOKEN (dora.js no CI)', async () => {
    expect((await call('/api/dora', { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(200);
    expect((await call('/api/dora', { headers: { authorization: 'Bearer outro' } })).status).toBe(401);
  });

  it('cookie adulterado, expirado ou de outra senha não vale', async () => {
    const env = { DASHBOARD_PASSWORD: PASSWORD };
    const good = await createSession(env);
    expect(await verifySession(good, env)).toBe(true);
    const [exp, sig] = good.split('.');
    // troca o 1º caractere da assinatura (o último pode mexer só nos bits de padding)
    expect(await verifySession(`${exp}.${sig[0] === 'A' ? 'B' : 'A'}${sig.slice(1)}`, env)).toBe(false);
    expect(await verifySession(`9999999999.${good.split('.')[1]}`, env)).toBe(false);
    expect(await verifySession(good, { DASHBOARD_PASSWORD: 'outra' })).toBe(false);
    const old = await createSession(env, Date.now() - 8 * 24 * 3600 * 1000);
    expect(await verifySession(old, env)).toBe(false);
    expect(await verifySession('lixo', env)).toBe(false);
    expect(await verifySession(good, {})).toBe(false);
    const res = await call('/api/meta', { headers: { cookie: `${COOKIE}=${old}` } });
    expect(res.status).toBe(401);
  });

  it('logout apaga o cookie', async () => {
    const cookie = await login();
    expect(cookie).toContain(COOKIE);
    const res = await call('/logout', { method: 'POST', headers: { cookie }, redirect: 'manual' });
    expect(res.status).toBe(303);
    expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
  });
});

// ------------------------------------------------------------------ Access
function b64url(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const encJson = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));

async function accessFixture() {
  const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', kp.publicKey)), kid: 'k1' };
  const env = { AUTH_MODE: 'access', ACCESS_TEAM_DOMAIN: 'dono.cloudflareaccess.com', ACCESS_AUD: 'aud-123' };
  const sign = async (payload, header = { alg: 'RS256', kid: 'k1' }) => {
    const data = `${encJson(header)}.${encJson(payload)}`;
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', kp.privateKey, new TextEncoder().encode(data));
    return `${data}.${b64url(sig)}`;
  };
  let fetches = 0;
  const fetchImpl = async (url) => {
    fetches++;
    expect(url).toBe('https://dono.cloudflareaccess.com/cdn-cgi/access/certs');
    return new Response(JSON.stringify({ keys: [jwk] }));
  };
  return { env, sign, fetchImpl, fetches: () => fetches };
}

describe('login por senha: limite de tentativas', () => {
  const tryLogin = (password, ip) =>
    call('/login', { method: 'POST', body: new URLSearchParams({ password }), headers: { 'cf-connecting-ip': ip }, redirect: 'manual' });

  it(`${LOGIN_MAX_PER_CLIENT} erros do mesmo IP bloqueiam o IP por 15 min (nem a senha certa passa); outro IP entra`, async () => {
    try {
      for (let i = 0; i < LOGIN_MAX_PER_CLIENT; i++) expect((await tryLogin('errada', '203.0.113.9')).status).toBe(401);
      const blocked = await tryLogin(PASSWORD, '203.0.113.9');
      expect(blocked.status).toBe(429);
      const retry = Number(blocked.headers.get('retry-after'));
      expect(retry).toBeGreaterThan(0);
      expect(retry).toBeLessThanOrEqual(LOGIN_WINDOW_S);
      expect(blocked.headers.get('set-cookie')).toBeNull();
      expect(await blocked.text()).toContain('Muitas tentativas');
      expect((await tryLogin(PASSWORD, '198.51.100.7')).status).toBe(303);
    } finally {
      await env.DB.prepare('DELETE FROM login_failures').run();
    }
  });

  it('acerto não conta como falha; falhas antigas (fora da janela) não bloqueiam e são limpas depois de 1 dia', async () => {
    try {
      const now = Date.now();
      const old = new Date(now - (LOGIN_WINDOW_S + 60) * 1000).toISOString();
      const ancient = new Date(now - 2 * 86400 * 1000).toISOString();
      for (let i = 0; i < LOGIN_MAX_PER_CLIENT; i++) await env.DB.prepare('INSERT INTO login_failures (client, at) VALUES (?1, ?2)').bind('192.0.2.1', old).run();
      await env.DB.prepare('INSERT INTO login_failures (client, at) VALUES (?1, ?2)').bind('192.0.2.2', ancient).run();
      expect((await loginBlocked(env.DB, '192.0.2.1', now)).blocked).toBe(false);
      expect((await tryLogin('errada', '192.0.2.1')).status).toBe(401);
      expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM login_failures WHERE client = '192.0.2.2'").first()).n).toBe(0);
      expect((await tryLogin(PASSWORD, '192.0.2.1')).status).toBe(303);
    } finally {
      await env.DB.prepare('DELETE FROM login_failures').run();
    }
  });

  it(`limite global: ${LOGIN_MAX_GLOBAL} erros de IPs diferentes bloqueiam todo login`, async () => {
    try {
      const at = new Date().toISOString();
      await env.DB.batch(Array.from({ length: LOGIN_MAX_GLOBAL }, (_, i) => env.DB.prepare('INSERT INTO login_failures (client, at) VALUES (?1, ?2)').bind(`10.0.0.${i}`, at)));
      const res = await tryLogin(PASSWORD, '198.51.100.99');
      expect(res.status).toBe(429);
    } finally {
      await env.DB.prepare('DELETE FROM login_failures').run();
    }
  });
});

describe('dashboard: Cloudflare Access (AUTH_MODE=access)', () => {
  it('aceita JWT válido do time e do audience certos', async () => {
    resetAccessCache();
    const f = await accessFixture();
    const exp = Math.floor(Date.now() / 1000) + 600;
    const good = await f.sign({ aud: ['aud-123'], exp, iss: 'https://dono.cloudflareaccess.com', email: 'dono@example.com' });
    expect(await verifyAccessJwt(good, f.env, { fetchImpl: f.fetchImpl })).toBe(true);
    const req = new Request('https://x/api/dora', { headers: { 'cf-access-jwt-assertion': good } });
    expect(await canRead(req, f.env, { fetchImpl: f.fetchImpl })).toBe(true);
    expect(f.fetches()).toBe(1); // chaves em cache
  });

  it('recusa audience errado, expirado, alg diferente, kid desconhecido, emissor errado e lixo', async () => {
    resetAccessCache();
    const f = await accessFixture();
    const exp = Math.floor(Date.now() / 1000) + 600;
    const o = { fetchImpl: f.fetchImpl };
    expect(await verifyAccessJwt(await f.sign({ aud: 'outro', exp }), f.env, o)).toBe(false);
    expect(await verifyAccessJwt(await f.sign({ aud: 'aud-123', exp: 1 }), f.env, o)).toBe(false);
    expect(await verifyAccessJwt(await f.sign({ aud: 'aud-123', exp }, { alg: 'HS256', kid: 'k1' }), f.env, o)).toBe(false);
    expect(await verifyAccessJwt(await f.sign({ aud: 'aud-123', exp }, { alg: 'RS256', kid: 'k2' }), f.env, o)).toBe(false);
    expect(await verifyAccessJwt(await f.sign({ aud: 'aud-123', exp, iss: 'https://outro' }), f.env, o)).toBe(false);
    const good = await f.sign({ aud: 'aud-123', exp });
    const tampered = good.split('.').slice(0, 2).join('.') + '.' + good.split('.')[2].split('').reverse().join('');
    expect(await verifyAccessJwt(tampered, f.env, o)).toBe(false);
    expect(await verifyAccessJwt('a.b', f.env, o)).toBe(false);
    expect(await verifyAccessJwt('###.###.###', f.env, o)).toBe(false);
    expect(await verifyAccessJwt(null, f.env, o)).toBe(false);
    expect(await verifyAccessJwt(good, { AUTH_MODE: 'access' }, o)).toBe(false);
    const sem = new Request('https://x/api/dora');
    expect(await canRead(sem, f.env, o)).toBe(false);
  });
});
