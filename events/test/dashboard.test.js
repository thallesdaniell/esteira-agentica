import { describe, expect, it } from 'vitest';
import { call, login } from './helpers.js';
import { APP_JS, DASHBOARD_HTML, LOGIN_HTML, TOKENS as T } from '../src/dashboard.js';
import { OUTFIT_SHA256 } from '../src/fonts/outfit.js';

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

describe('dashboard: visual e acessibilidade', () => {
  it('texto com contraste AA (4,5:1) nos fundos onde aparece', () => {
    const pares = [
      ['texto sobre o cartão', T.meiaNoite, T.menta],
      ['texto sobre o fundo', T.meiaNoite, T.fundo],
      ['texto suave sobre o cartão', T.textoSuave, T.menta],
      ['texto suave sobre o branco', T.textoSuave, T.superficie],
      ['menta sobre o cartão DORA', T.menta, T.meiaNoite],
      ['suave sobre o cartão DORA', T.palcoSuave, T.meiaNoite],
      ['coral (incidente) sobre o cartão DORA', T.coral, T.meiaNoite],
      ['chip Sucesso', T.okTexto, T.superficie],
      ['chip Reprovado', T.erro, T.erroFundo],
      ['chip Aviso', T.aviso, T.avisoFundo],
      ['chip Rollback', T.menta, T.meiaNoite],
      ['botão Entrar', T.meiaNoite, T.coral],
    ];
    for (const [nome, fg, bg] of pares) expect(contrast(fg, bg), nome).toBeGreaterThanOrEqual(4.5);
  });

  it('marcas e ícones com 3:1 (aviso é a exceção documentada: legenda, dica e tabela)', () => {
    expect(contrast(T.serieOk, T.menta)).toBeGreaterThanOrEqual(3);
    expect(contrast(T.serieFalha, T.menta)).toBeGreaterThanOrEqual(3);
    expect(contrast(T.okIcone, T.superficie)).toBeGreaterThanOrEqual(3);
    expect(contrast(T.coral, T.meiaNoite)).toBeGreaterThanOrEqual(3);
    expect(DASHBOARD_HTML).toContain('Ver números em tabela');
  });

  it('estados distinguíveis sem cor: cada um tem palavra e ícone', () => {
    for (const w of ["'Aprovado'", "'Reprovado'", "'Rollback'", "'Aviso'", "'Sucesso'", "'Falha'"]) expect(APP_JS).toContain(w);
    for (const k of ['ok:', 'falha:', 'rollback:', 'aviso:']) expect(APP_JS).toContain(k);
  });

  it('mantém filtro 7/30/90, linha do tempo, hora da atualização e Recomendações da IA', () => {
    for (const d of ['7', '30', '90']) expect(DASHBOARD_HTML).toContain(`data-days="${d}"`);
    for (const s of ['Linha do tempo', 'id="atualizado"', 'Recomendações da IA', 'Últimas reprovações', 'Pular para o conteúdo', 'role="status"']) expect(DASHBOARD_HTML).toContain(s);
    expect(APP_JS).toContain('Atualizado às ');
    // motivo completo: nada de cortar o texto do motivo
    expect(DASHBOARD_HTML).not.toContain('line-clamp');
    expect(DASHBOARD_HTML).not.toMatch(/\.motivo\{[^}]*overflow:hidden/);
  });

  it('fonte Outfit servida pelo Worker, sem CDN de fontes', async () => {
    const res = await call('/fonts/outfit-latin.woff2');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('font/woff2');
    const buf = new Uint8Array(await res.arrayBuffer());
    expect(String.fromCharCode(...buf.slice(0, 4))).toBe('wOF2');
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
    expect(hash).toBe(OUTFIT_SHA256);
    for (const page of [DASHBOARD_HTML, LOGIN_HTML]) {
      expect(page).toContain('/fonts/outfit-latin.woff2');
      expect(page).not.toContain('fonts.googleapis.com');
    }
  });

  it('CSP libera a fonte só de self', async () => {
    const cookie = await login();
    const csp = (await call('/', { headers: { cookie } })).headers.get('content-security-policy');
    expect(csp).toContain("font-src 'self'");
    expect(csp).toContain("default-src 'none'");
  });
});
