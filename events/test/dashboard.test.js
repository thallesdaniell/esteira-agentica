import { describe, expect, it } from 'vitest';
import { call, login } from './helpers.js';
import { APP_JS, APP_JS_VERSION, DASHBOARD_HTML, LOGIN_HTML, TOKENS } from '../src/dashboard.js';
import { GEOLOGICA_SHA256 } from '../src/fonts/geologica.js';

// WCAG 2.1: luminância relativa e razão de contraste
function lum(hex) {
  const c = hex.replace('#', '').match(/../g).map((x) => parseInt(x, 16) / 255);
  const [r, g, b] = c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

const T = {
  fundo: TOKENS['cor-fundo'],
  superficie: TOKENS['cor-superficie'],
  superficie2: TOKENS['cor-superficie-2'],
  texto: TOKENS['cor-texto'],
  texto2: TOKENS['cor-texto-2'],
  texto3: TOKENS['cor-texto-3'],
  acento: TOKENS['cor-acento'],
  ok: TOKENS['cor-ok'],
  aviso: TOKENS['cor-aviso'],
  falha: TOKENS['cor-falha'],
  simulado: TOKENS['cor-simulado'],
  claro: TOKENS['cor-claro'],
  sobreClaro: TOKENS['cor-sobre-claro'],
};
// CSS da página sem as declarações de fonte e sem o bloco de tokens (:root)
function componentes(html) {
  const css = html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>'));
  return css.replace(/@font-face\{[^}]*\}/g, '').replace(/:root\{[^}]*\}/, '');
}

describe('dashboard: visual e acessibilidade', () => {
  it('texto com contraste AA (4,5:1) em cada fundo onde aparece', () => {
    const pares = [];
    for (const [nf, bg] of [['fundo', T.fundo], ['cartão', T.superficie], ['linha destacada', T.superficie2]]) {
      for (const [nt, fg] of [['texto', T.texto], ['texto 2', T.texto2], ['texto 3', T.texto3], ['acento', T.acento], ['vermelho', T.falha]]) pares.push([`${nt} sobre ${nf}`, fg, bg]);
    }
    pares.push(['botão ativo do filtro e Entrar', T.sobreClaro, T.claro], ['Entrar com o mouse em cima', T.sobreClaro, T.texto2], ['pular para o conteúdo', T.sobreClaro, T.claro]);
    for (const [nome, fg, bg] of pares) expect(contrast(fg, bg), nome).toBeGreaterThanOrEqual(4.5);
  });

  it('marcas de status (anel, barras, ícones, pontos) com 3:1 sobre o fundo e os cartões', () => {
    for (const [nome, cor] of [['ok', T.ok], ['aviso', T.aviso], ['falha', T.falha], ['simulado', T.simulado], ['acento (hoje)', T.acento], ['sem desfecho', T.texto3]]) {
      for (const bg of [T.fundo, T.superficie, T.superficie2]) expect(contrast(cor, bg), nome + ' sobre ' + bg).toBeGreaterThanOrEqual(3);
    }
    expect(DASHBOARD_HTML).toContain('Ver números em tabela');
    expect(DASHBOARD_HTML).toContain('<caption>Deploys por dia nos últimos 14 dias</caption>');
  });

  it('tokens: cor, fonte, raio, espaçamento e sombra só no bloco :root; componentes sem valor solto', () => {
    for (const html of [DASHBOARD_HTML, LOGIN_HTML]) {
      const css = componentes(html);
      expect(css, 'cor solta').not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
      expect(css, 'fonte solta').not.toMatch(/font-family:(?!var\()/);
      expect(css, 'raio solto').not.toMatch(/border-radius:(?!var\(|50%|inherit)/);
      expect(css, 'sombra solta').not.toMatch(/box-shadow:(?!var\()/);
      expect(css, 'espaçamento solto').not.toMatch(/(?:margin|padding|gap)(?:-[a-z]+)?:[^;}]*\b(?!0\b)\d+(?:\.\d+)?(?:px|rem|em)/);
      expect(css, 'tamanho de fonte solto').not.toMatch(/font-size:(?!var\(|inherit|100%)/);
    }
    // o SVG do logo também pinta por classe, sem cor fixa
    expect(DASHBOARD_HTML.slice(DASHBOARD_HTML.indexOf('<body'))).not.toMatch(/(?:fill|stroke)="#/);
  });

  it('estados distinguíveis sem cor: cada um tem palavra e ícone', () => {
    for (const w of ["'Aprovado'", "'Reprovado'", "'Rollback'", "'Aviso'", "'Sucesso'", "'Falha'"]) expect(APP_JS).toContain(w);
    for (const k of ['ok:', 'falha:', 'rollback:', 'aviso:']) expect(APP_JS).toContain(k);
  });

  it('estrutura do brief: manchete, DORA com anel, barras de 14 dias, último incidente, reprovações, saúde dos gates, antigas, deploys e IA', () => {
    for (const d of ['7', '30', '90']) expect(DASHBOARD_HTML).toContain(`data-days="${d}"`);
    for (const s of ['class="manchete"', 'id="fatos"', 'Linha do tempo', 'Último incidente', 'Deploys por dia', 'Reprovações recentes', 'Saúde dos gates', 'Reprovações antigas', 'id="atualizado"', 'Recomendações da IA', 'Pular para o conteúdo', 'role="status"']) expect(DASHBOARD_HTML).toContain(s);
    // cada cartão diz de onde vem o dado
    const cartoes = DASHBOARD_HTML.split('<section class="cartao').slice(1).map((s) => s.slice(0, s.indexOf('</section>')));
    for (const c of cartoes) expect(c, c.slice(0, 80)).toMatch(/<p class="origem(?: fonte)?">[^<]+<\/p>/);
    // ordem do celular (uma coluna, ordem do DOM)
    const ordem = [...DASHBOARD_HTML.matchAll(/<section class="cartao [^"]*\bc-([a-z]+)\b/g)].map((m) => m[1]);
    expect(ordem).toEqual(['dora', 'tl', 'barras', 'falhas', 'gates', 'antigas', 'dias', 'dur', 'exec', 'deploys', 'ia']);
    expect(APP_JS).toContain('Atualizado às ');
    // a grade de saúde tem os 13 gates do catálogo (G1 a G10, W1 a W3)
    expect(APP_JS).toContain("var GATES = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9', 'G10', 'W1', 'W2', 'W3'];");
    // motivo completo: nada de cortar o texto do motivo
    expect(DASHBOARD_HTML).not.toContain('line-clamp');
    expect(DASHBOARD_HTML).not.toMatch(/\.motivo\{[^}]*overflow:hidden/);
  });

  it('os cinco gráficos: título, área e fonte do dado, na ordem da página, cada um desenhado com texto alternativo', () => {
    const graficos = [
      ['erro', 'Taxa de erro por deploy', '/api/deploys'],
      ['etapas', 'Tempo de cada etapa do incidente', '/api/deploys'],
      ['dias', 'Reprovações por dia e gate', '/api/gates'],
      ['dur', 'Duração dos deploys', '/api/deploys'],
      ['exec', 'Execuções por gate', '/api/gates'],
    ];
    const blocos = DASHBOARD_HTML.split(/<(?:section|div) class="(?=[^"]*\bgraf\b)/).slice(1);
    expect(blocos).toHaveLength(graficos.length);
    graficos.forEach(([id, titulo, api], i) => {
      const b = blocos[i].slice(0, blocos[i].indexOf('</section>'));
      expect(b, id).toMatch(new RegExp(`<h[23][^>]*>${titulo}</h[23]>`));
      expect(b, id).toContain(`<div class="area" id="g-${id}"></div>`);
      expect(b, id).toContain(`<p class="origem fonte">Fonte: ${api}`);
      expect(APP_JS, id).toContain(`desenhar('${id}', function`);
      expect(APP_JS, id).toContain(`tela('g-${id}', `);
    });
    expect(APP_JS).toContain("role: 'img', 'aria-label': rotulo");
  });

  it('marco 2: seções recolhíveis com o título fora do botão; DORA sempre aberto; no celular fecham Deploys e IA', () => {
    const secoes = [...DASHBOARD_HTML.matchAll(/<section class="cartao [^"]*" aria-labelledby="h-([a-z]+)"(?: id="sec-tl" tabindex="-1")? data-celular="(aberto|fechado)">/g)].map((m) => [m[1], m[2]]);
    expect(secoes).toEqual([['tl', 'aberto'], ['falhas', 'aberto'], ['gates', 'aberto'], ['antigas', 'aberto'], ['deploys', 'fechado'], ['ia', 'fechado']]);
    // o h2 fica fora do summary: h2 > button[aria-expanded] que controla o painel
    expect(DASHBOARD_HTML).not.toContain('<summary><h2');
    for (const [id] of secoes) expect(DASHBOARD_HTML).toContain(`<h2 id="h-${id}"><button type="button" class="abre" aria-expanded="true" aria-controls="p-${id}">`);
    const dora = DASHBOARD_HTML.slice(DASHBOARD_HTML.indexOf('c-dora'), DASHBOARD_HTML.indexOf('c-tl'));
    expect(dora).not.toContain('<details');
    expect(dora).not.toContain('class="abre"');
    expect(APP_JS).toContain("matchMedia('(max-width:599px)')");
    for (const w of ["'Simulado'", "'Amostra pequena'", 'simulado:', 'amostra:']) expect(APP_JS).toContain(w);
    expect(APP_JS).toContain('reprovações antigas');
    expect(APP_JS).toContain('sem motivo registrado (histórico anterior à base)');
    // a ordem da linha do tempo vem da API (causal), o cliente não reordena por time
    expect(APP_JS).not.toMatch(/timeline\.slice\(\)\.sort/);
  });

  it('aviso de incidente: role=alert só quando o incidente muda, ícone com tamanho fixo', () => {
    expect(APP_JS).toContain('var novo = key !== incAnterior; incAnterior = key;');
    expect(APP_JS).toContain('if (!novo && box.firstChild) return;');
    expect(DASHBOARD_HTML).toMatch(/\.alerta svg\{width:var\(--icone\);height:var\(--icone\);flex:none/);
    expect(TOKENS.icone).toBe('16px');
    for (const sel of ['.chip svg', '.marco svg']) expect(DASHBOARD_HTML).toContain(sel + '{width:var(--icone);height:var(--icone)');
  });

  it('chip Simulado: contorno tracejado laranja, texto com contraste AA', () => {
    expect(DASHBOARD_HTML).toContain('.chip.simulado{background:transparent;color:var(--cor-texto);border:1px dashed var(--cor-simulado)}');
    expect(contrast(T.texto, T.superficie)).toBeGreaterThanOrEqual(4.5);
  });

  it('sem Chart.js nem CDN: anel e barras em SVG próprio', () => {
    for (const page of [DASHBOARD_HTML, APP_JS]) {
      expect(page).not.toMatch(/chart\.js|chart\.umd|jsdelivr|new window\.Chart/i);
    }
    expect(APP_JS).toContain("class: 'anel'");
    expect(APP_JS).toContain("class: 'barras'");
  });

  it('fonte Geologica servida pelo Worker, sem CDN de fontes', async () => {
    for (const [rota, sha] of [['/fonts/geologica-latin.woff2', GEOLOGICA_SHA256]]) {
      const res = await call(rota);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('font/woff2');
      expect(res.headers.get('cache-control')).toContain('immutable');
      const buf = new Uint8Array(await res.arrayBuffer());
      expect(String.fromCharCode(...buf.slice(0, 4))).toBe('wOF2');
      const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
      expect(hash).toBe(sha);
    }
    for (const page of [DASHBOARD_HTML, LOGIN_HTML]) {
      expect(page).toContain('/fonts/geologica-latin.woff2');
      expect(page).not.toContain('Geist');
      expect(page).not.toContain('fonts.googleapis.com');
      expect(page).not.toContain('Outfit');
    }
    expect((await call('/fonts/outfit-latin.woff2')).status).toBe(404);
  });

  it('CSP: script e fonte só de self', async () => {
    const cookie = await login();
    const csp = (await call('/', { headers: { cookie } })).headers.get('content-security-policy');
    expect(csp).toContain("font-src 'self'");
    expect(csp).toContain("script-src 'self';");
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain('jsdelivr');
  });

  it('app.js versionado: com o hash certo, cache privado imutável; sem ele, revalida', async () => {
    const cookie = await login();
    expect(APP_JS_VERSION).toMatch(/^[0-9a-f]{8}$/);
    const page = await (await call('/', { headers: { cookie } })).text();
    expect(page).toContain(`<script src="/app.js?v=${APP_JS_VERSION}"></script>`);
    const ok = await call(`/app.js?v=${APP_JS_VERSION}`, { headers: { cookie } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect((await call('/app.js?v=velho', { headers: { cookie } })).headers.get('cache-control')).toBe('no-cache');
    expect((await call('/app.js', { headers: { cookie } })).headers.get('cache-control')).toBe('no-cache');
    // a página em si continua sem cache (traz a versão atual do app.js)
    expect((await call('/', { headers: { cookie } })).headers.get('cache-control')).toBe('no-store');
    expect((await call(`/app.js?v=${APP_JS_VERSION}`)).status).toBe(401);
  });
});
