/**
 * Dashboard (uma tela) e página de login. Estático: os dados vêm de GET /api/...
 * Chart.js fixado em versão e com SRI (o CSP só libera 'self' e cdn.jsdelivr.net).
 *
 * Visual: o bento do sorteador (thallesdaniell/sorteador), aprovado pelo fundador.
 * Paleta 60/30/10: menta nos cartões, azul meia-noite no texto e no cartão DORA,
 * coral só na marca, no botão Entrar e no aviso de incidente aberto. Outfit
 * (geométrica, OFL) nos títulos e números, servida pelo próprio Worker.
 *
 * Estados nunca só por cor: cada um tem ícone e palavra (Aprovado, Reprovado,
 * Rollback, Aviso). No gráfico de gates o aprovado é neutro (contexto) e o
 * reprovado é o único acento; validador de paleta do skill dataviz: daltonismo
 * ΔE 11,9, visão normal ΔE 23,8, contraste >= 3:1 sobre a menta; o âmbar de
 * "Aviso" fica abaixo de 3:1 sobre a menta e por isso o gráfico tem legenda,
 * dica ao passar o mouse e tabela. Contrastes do texto conferidos em
 * test/dashboard.test.js.
 *
 * Marco 2: DORA só com deploys reais (os simulados, falha injetada, à parte com
 * o chip "Simulado": contorno tracejado + ícone de frasco + palavra, fora da
 * paleta de status); "amostra pequena" no lugar do nível quando a regra
 * SMALL_SAMPLE (lib/dora.js) vale; seções em <details> (no celular abertas só a
 * linha do tempo do último deploy e as reprovações com motivo; no desktop,
 * todas); reprovações antigas sem motivo numa linha recolhível; linha do tempo
 * na ordem causal que a API devolve (hora do fato, não da gravação).
 */

export const CHART_JS = {
  src: 'https://cdn.jsdelivr.net/npm/chart.js@4.6.2/dist/chart.umd.min.js',
  integrity: 'sha384-wFIO1nJgUOP2XDesMi2Xqyej8+jLnzOfBrJbdvz7Pp+UI88xOiL08fKFupi2KqR0',
};

/** Tokens de cor. Pares de contraste conferidos no teste (WCAG 2.1, AA). */
export const TOKENS = {
  menta: '#cfe8e1', // 60%: cartões
  meiaNoite: '#002742', // 30%: texto, cartão DORA
  coral: '#fd6e6e', // 10%: marca, Entrar, incidente aberto
  fundo: '#eef6f3',
  superficie: '#ffffff',
  textoSuave: '#3d5b6c',
  palcoSuave: '#8fb3b4',
  borda: '#4a6878',
  okTexto: '#14543a',
  okIcone: '#1d7a52',
  erro: '#b42318',
  erroFundo: '#fdecea',
  aviso: '#7a4a00',
  avisoFundo: '#fff4d6',
  // marcas do gráfico de gates (status, não categorias)
  serieOk: '#5f8790', // neutro: contexto (3,04:1 sobre a menta)
  serieFalha: '#c62f3a',
  serieAviso: '#e3a21a',
};

const T = TOKENS;

const FONT_FACE = `@font-face{font-family:"Outfit";font-style:normal;font-weight:700 900;font-display:swap;src:url("/fonts/outfit-latin.woff2") format("woff2");unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD}`;

const BASE = `${FONT_FACE}
:root{
--menta:${T.menta};--meia-noite:${T.meiaNoite};--coral:${T.coral};--fundo:${T.fundo};--superficie:${T.superficie};
--texto:var(--meia-noite);--texto-suave:${T.textoSuave};--palco-suave:${T.palcoSuave};--borda:${T.borda};--trilho:#e6f3ee;
--ok-texto:${T.okTexto};--ok-icone:${T.okIcone};--erro:${T.erro};--erro-fundo:${T.erroFundo};--aviso:${T.aviso};--aviso-fundo:${T.avisoFundo};
--serie-ok:${T.serieOk};--serie-falha:${T.serieFalha};--serie-aviso:${T.serieAviso};--grade:rgba(0,39,66,.14);--interno:rgba(255,255,255,.55);
--fonte:system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
--fonte-titulo:"Outfit","Avenir Next",Avenir,"Century Gothic",var(--fonte);
--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
--t12:.75rem;--t14:.875rem;--t16:1rem;--t18:1.125rem;--t21:1.3125rem;--t24:1.5rem;--t36:2.25rem;--t48:3rem;
--e1:.25rem;--e2:.5rem;--e3:.75rem;--e4:1rem;--e5:1.5rem;--e6:2rem;
--raio-1:12px;--raio-2:18px;--raio-3:28px;--alvo:44px;--vao:.75rem;
font-family:var(--fonte);font-size:100%;line-height:1.5;color:var(--texto);background:var(--fundo);color-scheme:light;-webkit-text-size-adjust:100%}
*{box-sizing:border-box}
body{margin:0;background:var(--fundo);color:var(--texto)}
h1,h2,h3{font-family:var(--fonte-titulo);font-weight:800;letter-spacing:-.02em;line-height:1.1;margin:0}
a{color:var(--meia-noite);text-underline-offset:3px;text-decoration-thickness:1.5px}
:focus-visible{outline:3px solid var(--meia-noite);outline-offset:2px}
button{font:inherit;touch-action:manipulation}
.marca{display:flex;align-items:center;gap:var(--e3)}
.logo{flex:none;width:2.5rem;height:2.5rem}
.logo .bola{fill:var(--coral)}
`;

const STYLE = `${BASE}
.pular{position:absolute;left:-999px;top:var(--e2);background:var(--meia-noite);color:var(--menta);padding:var(--e2) var(--e4);border-radius:var(--raio-1);z-index:5}
.pular:focus{left:var(--e2)}
.pagina{max-width:80rem;margin:0 auto;padding:max(var(--e3),env(safe-area-inset-top)) max(var(--e3),env(safe-area-inset-right)) var(--e6) max(var(--e3),env(safe-area-inset-left));display:grid;gap:var(--vao)}
.cartao{min-width:0;background:var(--menta);border-radius:var(--raio-3);padding:var(--e5) var(--e4)}
.cartao>h2{font-size:var(--t24);margin-bottom:var(--e3)}
.sub{margin:var(--e1) 0 0;color:var(--texto-suave);font-size:var(--t14)}
.suave{color:var(--texto-suave)}
.topo{display:grid;gap:var(--e4);align-items:center}
.topo h1{font-size:var(--t36);letter-spacing:-.03em;line-height:1.05}
.controles{display:flex;flex-wrap:wrap;align-items:center;gap:var(--e3) var(--e4)}
.periodo{display:grid;grid-template-columns:repeat(3,1fr);gap:var(--e1);padding:var(--e1);background:var(--trilho);border-radius:var(--raio-2);margin:0;border:0;min-width:0}
.periodo legend{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.periodo button{border:0;border-radius:14px;background:transparent;color:var(--texto-suave);font-weight:600;padding:var(--e2) var(--e4);min-height:var(--alvo);cursor:pointer;white-space:nowrap}
.periodo button:hover{background:var(--superficie);color:var(--texto)}
.periodo button[aria-pressed=true]{background:var(--meia-noite);color:var(--menta)}
.atualizado{margin:0;font-size:var(--t14);color:var(--texto-suave)}
.atualizado strong{color:var(--texto);font-family:var(--fonte-titulo);font-weight:800;font-size:var(--t18);font-variant-numeric:tabular-nums}
.atualizado .linha2{display:block}
.sair{border:0;background:none;color:var(--texto-suave);text-decoration:underline;text-underline-offset:3px;cursor:pointer;padding:var(--e2);min-height:var(--alvo)}
.bento{display:grid;gap:var(--vao);grid-template-columns:minmax(0,1fr)}
/* DORA: o cartão escuro, o único "palco" da tela */
.palco{background:var(--meia-noite);color:var(--menta)}
.palco :focus-visible{outline-color:var(--menta)}
.palco .sub{color:var(--palco-suave)}
.dora-cab{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:var(--e2) var(--e4);margin-bottom:var(--e4)}
.dora-cab h2{font-size:var(--t24)}
.kpis{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--e5) var(--e4);margin:0}
.kpi{min-width:0;margin:0}
.kpi dt{font-size:var(--t14);font-weight:600;color:var(--palco-suave)}
.kpi dd{margin:0}
.kpi .valor{display:flex;align-items:baseline;flex-wrap:wrap;gap:0 var(--e2);margin:var(--e1) 0 var(--e2)}
.kpi .num{font-family:var(--fonte-titulo);font-weight:800;font-size:var(--t48);line-height:1;letter-spacing:-.03em;color:var(--menta)}
.kpi .un{font-size:var(--t16);font-weight:600;color:var(--menta)}
.kpi .det{font-size:var(--t14);color:var(--palco-suave);margin-top:var(--e2)}
.nivel{display:flex;align-items:center;gap:var(--e2);font-size:var(--t14);font-weight:700}
.nivel .barras{display:inline-grid;grid-template-columns:repeat(4,8px);gap:4px}
.nivel .barras i{display:block;height:8px;border-radius:2px;background:rgba(207,232,225,.22)}
.nivel .barras i.on{background:var(--menta)}
.alerta{display:flex;gap:var(--e2);align-items:center;margin:var(--e5) 0 0;padding:var(--e3) var(--e4);border-radius:var(--raio-1);background:rgba(253,110,110,.1);color:var(--coral);font-weight:600;box-shadow:inset 0 0 0 1px rgba(253,110,110,.35)}
.alerta svg{width:16px;height:16px;flex:none}
.nota{margin:var(--e5) 0 0;color:var(--palco-suave);font-size:var(--t14)}
/* Chips de estado: ícone + palavra, nunca só cor */
.chip{display:inline-flex;align-items:center;gap:var(--e1);padding:2px 8px 2px 6px;border-radius:999px;font-size:var(--t14);font-weight:700;line-height:1.4;white-space:nowrap;vertical-align:middle}
.chip svg{width:16px;height:16px;flex:none}
.chip.ok{background:var(--superficie);color:var(--ok-texto)}
.chip.ok svg{color:var(--ok-icone)}
.chip.falha{background:var(--erro-fundo);color:var(--erro)}
.chip.rollback{background:var(--meia-noite);color:var(--menta)}
.chip.rollback svg{color:var(--menta)}
.chip.aviso{background:var(--aviso-fundo);color:var(--aviso)}
.chip.neutro{background:var(--interno);color:var(--texto-suave)}
/* Deploys */
.tabela{width:100%;border-collapse:collapse;font-size:var(--t14)}
.tabela th{text-align:left;font-weight:600;color:var(--texto-suave);padding:0 var(--e2) var(--e2);border-bottom:2px solid var(--borda)}
.tabela td{padding:0 var(--e2);border-bottom:1px solid var(--grade);vertical-align:middle;font-variant-numeric:tabular-nums}
.tabela td.n,.tabela th.n{text-align:right}
.deploys tbody tr{cursor:pointer}
.deploys tbody tr:hover{background:rgba(255,255,255,.45)}
.deploys tbody tr[aria-current=true]{background:var(--superficie);box-shadow:inset 3px 0 0 var(--meia-noite)}
.sel{border:0;background:none;padding:0;min-height:var(--alvo);color:var(--texto);font-weight:700;cursor:pointer;text-align:left;text-decoration:underline;text-decoration-color:var(--grade);text-underline-offset:4px;font-variant-numeric:tabular-nums}
.sel:hover{text-decoration-color:currentColor}
.versao{font-family:var(--mono);font-size:var(--t14);overflow-wrap:anywhere}
.dica{margin:var(--e3) 0 0;font-size:var(--t14);color:var(--texto-suave)}
.vazio{color:var(--texto-suave);margin:0;padding:var(--e2) 0}
/* Linha do tempo */
.tl-cab{display:flex;flex-wrap:wrap;gap:var(--e2);align-items:center;margin-bottom:var(--e4)}
.tl-cab .versao{font-weight:600}
.linha{list-style:none;margin:0;padding:0;position:relative}
.linha li{display:grid;grid-template-columns:4.75rem 1.5rem minmax(0,1fr);gap:0 var(--e2);position:relative;padding-bottom:var(--e4)}
.linha li::before{content:"";position:absolute;left:calc(4.75rem + var(--e2) + .75rem - 1px);top:1.5rem;bottom:0;width:2px;background:var(--grade)}
.linha li:last-child::before{display:none}
.linha time{font-variant-numeric:tabular-nums;font-size:var(--t14);font-weight:700;text-align:right;line-height:1.5rem}
.linha time small{display:block;font-weight:400;color:var(--texto-suave);font-size:var(--t12);line-height:1.2}
.marco{width:1.5rem;height:1.5rem;border-radius:50%;display:grid;place-items:center;background:var(--superficie);color:var(--texto-suave);box-shadow:0 0 0 2px var(--menta)}
.marco svg{width:16px;height:16px}
.marco.ok{color:var(--ok-icone)}.marco.falha{background:var(--erro-fundo);color:var(--erro)}.marco.rollback{background:var(--meia-noite);color:var(--menta)}.marco.aviso{background:var(--aviso-fundo);color:var(--aviso)}
.ev{min-width:0;overflow-wrap:anywhere}
.ev .tit{font-weight:700}
.ev .chip{margin-left:var(--e1)}
.ev p{margin:var(--e1) 0 0;font-size:var(--t14)}
.ev code,.falha-item code{font-family:var(--mono);font-size:var(--t12);background:var(--interno);padding:1px 4px;border-radius:4px}
/* Gates */
.legenda{display:flex;flex-wrap:wrap;gap:var(--e2) var(--e4);list-style:none;margin:0 0 var(--e3);padding:0;font-size:var(--t14);font-weight:600}
.legenda li{display:flex;align-items:center;gap:var(--e2)}
.legenda .am{width:14px;height:14px;border-radius:4px;flex:none}
.grafico{position:relative;width:100%}
details.numeros{margin-top:var(--e3);font-size:var(--t14)}
details.numeros summary{cursor:pointer;font-weight:600;min-height:var(--alvo);display:flex;align-items:center}
details.numeros .tabela{margin-top:var(--e2)}
/* Reprovações */
.falhas{list-style:none;margin:0;padding:0;display:grid;gap:var(--e2)}
.falha-item{background:var(--interno);border-radius:var(--raio-2);padding:var(--e4)}
.falha-cab{display:flex;flex-wrap:wrap;align-items:center;gap:var(--e1) var(--e3)}
.falha-cab .gate{font-family:var(--fonte-titulo);font-weight:800;font-size:var(--t18)}
.falha-cab time{margin-left:auto;font-size:var(--t14);color:var(--texto-suave);font-variant-numeric:tabular-nums}
.mais{border:2px solid var(--meia-noite);background:transparent;color:var(--meia-noite);font-weight:700;border-radius:999px;padding:var(--e2) var(--e5);min-height:var(--alvo);cursor:pointer}
.mais:hover{background:var(--meia-noite);color:var(--menta)}
.motivo{margin:var(--e2) 0;overflow-wrap:anywhere}
.falha-meta{display:flex;flex-wrap:wrap;gap:var(--e1) var(--e4);font-size:var(--t14);color:var(--texto-suave);margin:0}
.falha-meta a{font-weight:600}
/* IA */
.ia-vazio{display:grid;gap:var(--e1)}
.ia-vazio strong{font-family:var(--fonte-titulo);font-size:var(--t21);font-weight:800}
.ia-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(10rem,1fr));gap:var(--e4);margin:0}
.ia-kpis dt{font-size:var(--t14);color:var(--texto-suave);font-weight:600}
.ia-kpis dd{margin:0;font-family:var(--fonte-titulo);font-weight:800;font-size:var(--t36);line-height:1.1}
.ia-kpis dd small{display:block;font-family:var(--fonte);font-weight:400;font-size:var(--t14);color:var(--texto-suave)}
/* Seções recolhíveis (details/summary): o DORA fica sempre aberto, fora delas */
details.secao>summary{display:flex;align-items:center;gap:var(--e3);list-style:none;cursor:pointer;min-height:var(--alvo);border-radius:var(--raio-1);margin:calc(-1 * var(--e1)) 0 var(--e3)}
details.secao>summary::-webkit-details-marker{display:none}
details.secao>summary h2{font-size:var(--t24)}
details.secao:not([open])>summary{margin-bottom:calc(-1 * var(--e1))}
.resumo{margin-left:auto;font-size:var(--t14);font-weight:600;color:var(--texto-suave);text-align:right;font-variant-numeric:tabular-nums}
.seta{width:20px;height:20px;flex:none;color:var(--meia-noite)}
details[open]>summary>.seta{transform:rotate(180deg)}
/* Simulado: falha injetada de propósito; não é estado de status, por isso contorno tracejado */
.chip.simulado{background:transparent;color:var(--meia-noite);border:1.5px dashed var(--meia-noite);padding:1px 8px 1px 6px}
.palco .chip.simulado{color:var(--menta);border-color:var(--menta)}
.nivel.amostra{color:var(--palco-suave);font-weight:600}
.nivel.amostra svg{width:16px;height:16px;flex:none}
.sim-det{display:flex;flex-wrap:wrap;align-items:center;gap:var(--e1) var(--e2);margin-top:var(--e2);font-size:var(--t14);color:var(--palco-suave)}
.amostra-nota{margin:0 0 var(--e4);font-size:var(--t14);color:var(--palco-suave);max-width:60ch}
.amostra-nota strong{color:var(--menta)}
/* Reprovações antigas, sem motivo (histórico anterior à base): uma linha recolhível */
.antigas{margin-top:var(--e2);background:var(--interno);border-radius:var(--raio-2);padding:0 var(--e4)}
.antigas summary{cursor:pointer;min-height:var(--alvo);display:flex;align-items:center;gap:var(--e2);font-size:var(--t14);font-weight:600;color:var(--texto-suave);list-style:none;padding:var(--e1) 0}
.antigas summary::-webkit-details-marker{display:none}
.antigas summary svg{width:16px;height:16px;flex:none}
.antigas summary .seta{width:20px;height:20px;margin-left:auto}
.antigas ul{list-style:none;margin:0 0 var(--e3);padding:0;font-size:var(--t14)}
.antigas li{display:flex;flex-wrap:wrap;align-items:baseline;gap:var(--e1) var(--e3);padding:var(--e2) 0;border-top:1px solid var(--grade)}
.antigas li .gate{font-weight:800;font-family:var(--fonte-titulo)}
.antigas li time{color:var(--texto-suave);font-variant-numeric:tabular-nums}
.linha time .grav{display:block;font-weight:400;color:var(--texto-suave);font-size:var(--t12);line-height:1.2}
.oculto{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
/* Celular: a tabela de deploys vira linhas empilhadas */
@media (max-width:599px){
.topo h1{font-size:1.875rem}
.kpi .num{font-size:var(--t36)}
.deploys table,.deploys tbody{display:block;width:100%}
.deploys thead{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.deploys tbody tr{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:0 var(--e3);padding:var(--e2) var(--e3);border-bottom:1px solid var(--grade)}
.deploys tbody td{border:0;padding:0}
.deploys td.c-res{grid-column:2;grid-row:1;align-self:center}
.deploys td.c-ver{grid-column:1/-1}
.deploys td.c-dur,.deploys td.c-err{grid-row:3;font-size:var(--t14);color:var(--texto-suave)}
.deploys td.c-dur{grid-column:1;text-align:left}
.deploys td.c-err{grid-column:2;text-align:right}
.deploys td.c-dur::before{content:"Duração "}
.deploys td.c-err::before{content:"Erro máximo "}
.deploys td.vazio{grid-column:1/-1}
.linha li{grid-template-columns:3.75rem 1.5rem minmax(0,1fr)}
.linha li::before{left:calc(3.75rem + var(--e2) + .75rem - 1px)}
}
@media (min-width:600px){
.cartao{padding:var(--e5)}
.kpis{grid-template-columns:repeat(4,minmax(0,1fr))}
.topo{grid-template-columns:minmax(0,1fr) auto}
.controles{justify-content:flex-end}
.atualizado{text-align:right}
}
/* Bento no desktop: DORA largo; deploys ao lado da linha do tempo; gates ao lado das reprovações */
@media (min-width:1024px){
.pagina{padding:var(--e5)}
.bento{grid-template-columns:repeat(12,minmax(0,1fr))}
.c-dora,.c-ia{grid-column:span 12}
.c-deploys{grid-column:span 7}
.c-tl{grid-column:span 5}
.c-gates{grid-column:span 5}
.c-falhas{grid-column:span 7}
.kpi .num{font-size:3.75rem}
}
@media (prefers-reduced-motion:no-preference){.periodo button,.deploys tbody tr{transition:background-color 120ms ease,color 120ms ease}.seta{transition:transform 160ms ease}}
@media (forced-colors:active){.chip,.marco,.periodo button[aria-pressed=true]{border:1px solid CanvasText}.chip.simulado{border-style:dashed}}
`;

const LOGO = `<svg class="logo" viewBox="0 0 40 40" aria-hidden="true" focusable="false"><path d="M6 20h28" stroke="${T.meiaNoite}" stroke-width="3" stroke-linecap="round"/><circle cx="7" cy="20" r="5" fill="${T.meiaNoite}"/><circle cx="20" cy="20" r="5" fill="${T.meiaNoite}"/><circle class="bola" cx="33" cy="20" r="6"/></svg>`;

export const LOGIN_HTML = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Esteira: entrar</title><style>${BASE}
main{min-height:100vh;display:grid;place-items:center;padding:var(--e3)}
form{width:100%;max-width:24rem;background:var(--menta);border-radius:var(--raio-3);padding:var(--e6) var(--e5);display:grid;gap:var(--e3)}
h1{font-size:var(--t36);letter-spacing:-.03em}
p{margin:0;color:var(--texto-suave)}
label{font-weight:700;margin-top:var(--e2)}
input{font:inherit;font-size:var(--t18);padding:var(--e2) var(--e3);min-height:48px;border:2px solid var(--borda);border-radius:var(--raio-1);background:var(--superficie);color:var(--texto)}
input:focus{outline:3px solid var(--meia-noite);outline-offset:1px;border-color:var(--meia-noite)}
.entrar{margin-top:var(--e2);font-family:var(--fonte-titulo);font-weight:800;font-size:var(--t21);min-height:56px;border:0;border-radius:999px;background:var(--coral);color:var(--meia-noite);cursor:pointer;box-shadow:0 4px 0 #c94a4f}
.entrar:hover{background:#f45c5c}.entrar:active{transform:translateY(3px);box-shadow:0 1px 0 #c94a4f}
.erro{margin:0;padding:var(--e2) var(--e3);border-radius:var(--raio-1);background:var(--erro-fundo);color:var(--erro);font-weight:600}
</style></head>
<body><main><form method="post" action="/login"><div class="marca">${LOGO}<h1>Esteira agêntica</h1></div><p>Painel privado da esteira. Entre com a senha do dono.</p><!--erro-->
<label for="password">Senha</label><input id="password" name="password" type="password" autocomplete="current-password" required autofocus><button class="entrar" type="submit">Entrar</button></form></main></body></html>`;

export const DASHBOARD_HTML = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Esteira: deploys e gates</title>
<link rel="preload" href="/fonts/outfit-latin.woff2" as="font" type="font/woff2" crossorigin>
<style>${STYLE}</style></head>
<body data-auth="__AUTH_MODE__">
<a class="pular" href="#conteudo">Pular para o conteúdo</a>
<div class="pagina">
<header class="cartao topo">
<div><div class="marca">${LOGO}<h1>Esteira agêntica</h1></div><p class="sub">Deploys, gates e DORA do sandbox</p></div>
<div class="controles">
<p class="atualizado" id="atualizado" role="status" aria-live="polite">Carregando…</p>
<fieldset class="periodo" id="periodo"><legend>Período</legend><button type="button" data-days="7" aria-pressed="false">7 dias</button><button type="button" data-days="30" aria-pressed="true">30 dias</button><button type="button" data-days="90" aria-pressed="false">90 dias</button></fieldset>
<form method="post" action="/logout" id="sair"><button class="sair" type="submit">Sair</button></form>
</div>
</header>
<main id="conteudo" class="bento" tabindex="-1">
<section class="cartao palco c-dora" aria-labelledby="h-dora"><div class="dora-cab"><h2 id="h-dora">DORA</h2><p class="sub" id="dora-janela"></p></div><p class="amostra-nota" id="dora-amostra" hidden></p><dl class="kpis" id="dora"></dl><div id="dora-alerta"></div><p class="nota" id="dora-nota"></p></section>
<section class="cartao c-deploys deploys" aria-labelledby="h-deploys"><details class="secao" open data-celular="fechado"><summary><h2 id="h-deploys">Deploys</h2><span class="resumo" id="r-deploys"></span><svg class="seta" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></summary><table class="tabela"><caption class="oculto">Deploys do período, do mais recente ao mais antigo. Escolha um para ver a linha do tempo.</caption><thead><tr><th scope="col">Início</th><th scope="col">Versão</th><th scope="col">Resultado</th><th scope="col" class="n">Duração</th><th scope="col" class="n">Erro máx.</th></tr></thead><tbody id="deploys"></tbody></table>
<p class="dica">Escolha um deploy para ver a linha do tempo.</p></details></section>
<section class="cartao c-tl" aria-labelledby="h-tl" id="sec-tl" tabindex="-1"><details class="secao" open data-celular="aberto"><summary><h2 id="h-tl">Linha do tempo</h2><span class="resumo" id="r-tl"></span><svg class="seta" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></summary><div class="tl-cab" id="tl-head"></div><ol class="linha" id="tl"><li><span></span><span></span><p class="vazio">Escolha um deploy na lista.</p></li></ol></details></section>
<section class="cartao c-gates" aria-labelledby="h-gates"><details class="secao" open data-celular="fechado"><summary><h2 id="h-gates">Gates</h2><span class="resumo" id="r-gates"></span><svg class="seta" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></summary><ul class="legenda" id="gates-legenda" aria-hidden="true"></ul>
<div class="grafico" id="gates-box"><canvas id="gates-chart" role="img" aria-label="Aprovações e reprovações por gate"></canvas></div>
<details class="numeros"><summary>Ver números em tabela</summary><table class="tabela"><thead><tr><th scope="col">Gate</th><th scope="col" class="n">Aprovado</th><th scope="col" class="n">Reprovado</th><th scope="col" class="n">Aviso</th><th scope="col" class="n">Aprovação</th></tr></thead><tbody id="gates-tabela"></tbody></table></details></details></section>
<section class="cartao c-falhas" aria-labelledby="h-falhas"><details class="secao" open data-celular="aberto"><summary><h2 id="h-falhas">Reprovações</h2><span class="resumo" id="r-falhas"></span><svg class="seta" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></summary><ol class="falhas" id="falhas"></ol><div id="falhas-antigas"></div></details></section>
<section class="cartao c-ia" aria-labelledby="h-ia"><details class="secao" open data-celular="fechado"><summary><h2 id="h-ia">Recomendações da IA</h2><span class="resumo" id="r-ia"></span><svg class="seta" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></summary><div id="ia"></div></details></section>
</main>
</div>
<script src="${CHART_JS.src}" integrity="${CHART_JS.integrity}" crossorigin="anonymous"></script>
<script src="/app.js"></script></body></html>`;

export const APP_JS = `'use strict';
(function () {
  var days = 30, chart = null, selected = null, deploysCache = [];
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, attrs, children) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { if (k === 'text') e.textContent = attrs[k]; else e.setAttribute(k, attrs[k]); });
    (children || []).forEach(function (c) { if (c !== null && c !== undefined && c !== '') e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  var NS = 'http://www.w3.org/2000/svg';
  var PATHS = {
    ok: 'M3 8.5l3.2 3.2L13 4.8',
    falha: 'M4 4l8 8M12 4l-8 8',
    rollback: 'M3.5 4v3.5H7M3.8 7.2A5 5 0 1 1 3.4 10',
    aviso: 'M8 3v6.2M8 12.2v.3',
    neutro: 'M4 8h8',
    andamento: 'M8 4.5V8l2.5 1.5M14 8A6 6 0 1 1 2 8a6 6 0 0 1 12 0',
    simulado: 'M6 2.5h4M6.8 2.5v4L3.4 12.4c-.4.7.1 1.6.9 1.6h7.4c.8 0 1.3-.9.9-1.6L9.2 6.5v-4M5 10h6',
    amostra: 'M4.5 2.5h7M4.5 13.5h7M5.5 2.5v2.2L8 8l-2.5 3.3v2.2M10.5 2.5v2.2L8 8l2.5 3.3v2.2'
  };
  function icon(kind) {
    var s = document.createElementNS(NS, 'svg'); s.setAttribute('viewBox', '0 0 16 16'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false');
    var p = document.createElementNS(NS, 'path'); p.setAttribute('d', PATHS[kind] || PATHS.neutro); p.setAttribute('fill', 'none'); p.setAttribute('stroke', 'currentColor');
    p.setAttribute('stroke-width', '2'); p.setAttribute('stroke-linecap', 'round'); p.setAttribute('stroke-linejoin', 'round'); s.appendChild(p); return s;
  }
  // Estado -> [classe, palavra]. A palavra sempre aparece: cor e ícone só reforçam.
  function deployState(result, rollback) {
    if (rollback) return ['rollback', 'Rollback'];
    return ({ success: ['ok', 'Sucesso'], failure: ['falha', 'Falha'], aborted: ['falha', 'Abortado'], in_progress: ['andamento', 'Em andamento'] })[result] || ['neutro', 'Sem desfecho'];
  }
  function gateState(status) {
    return ({ pass: ['ok', 'Aprovado'], fail: ['falha', 'Reprovado'], warn: ['aviso', 'Aviso'], skip: ['neutro', 'Pulado'] })[status] || ['neutro', String(status || 'sem estado')];
  }
  function analysisState(s) {
    s = String(s || '').toLowerCase();
    if (s === 'successful' || s === 'success' || s === 'pass') return ['ok', 'Aprovado'];
    if (s === 'failed' || s === 'error' || s === 'fail') return ['falha', 'Reprovado'];
    if (s === 'inconclusive') return ['aviso', 'Inconclusivo'];
    return ['neutro', s || 'sem análise'];
  }
  function chip(st) { var k = st[0] === 'andamento' ? 'neutro' : st[0]; return el('span', { class: 'chip ' + k }, [icon(st[0]), st[1]]); }
  // Falha injetada de propósito (cenário incident, FAULT_RATE): fora do DORA, sempre com a palavra
  function simChip() { return el('span', { class: 'chip simulado', title: 'Falha injetada de propósito para testar o rollback; fora das métricas DORA' }, [icon('simulado'), 'Simulado']); }
  function marco(st) { return el('span', { class: 'marco ' + st[0] }, [icon(st[0])]); }

  function n(v, d) { return Number(v).toLocaleString('pt-BR', { maximumFractionDigits: d === undefined ? 1 : d }); }
  function two(x) { return (x < 10 ? '0' : '') + x; }
  function dia(d) { return two(d.getDate()) + '/' + two(d.getMonth() + 1); }
  function hora(d, seg) { return two(d.getHours()) + ':' + two(d.getMinutes()) + (seg ? ':' + two(d.getSeconds()) : ''); }
  function fmtTime(iso) { if (!iso) return '–'; var d = new Date(iso); return dia(d) + ' ' + hora(d); }
  // Duração com unidade separada: [número, unidade]
  function durParts(s) {
    if (s === null || s === undefined) return null;
    if (s < 90) return [n(Math.round(s), 0), 's'];
    if (s < 5400) return [n(s / 60, 1), 'min'];
    if (s < 172800) return [n(s / 3600, 1), 'h'];
    return [n(s / 86400, 1), 'dias'];
  }
  function fmtDur(s) { var p = durParts(s); return p ? p[0] + ' ' + p[1] : '–'; }
  function pct(r) { return r === null || r === undefined ? '–' : n(r * 100, 1) + '\u00a0%'; }
  function short(sha) { return sha ? String(sha).slice(0, 7) : '–'; }
  function safeUrl(u) { try { var x = new URL(u); return x.protocol === 'https:' ? x.href : null; } catch (e) { return null; } }
  function get(path) {
    return fetch(path + (path.indexOf('?') < 0 ? '?' : '&') + 'days=' + days, { credentials: 'same-origin' }).then(function (r) {
      if (r.status === 401) { location.href = '/login'; throw new Error('401'); }
      if (!r.ok) throw new Error('HTTP ' + r.status + ' em ' + path);
      return r.json();
    });
  }

  // ---- DORA
  var NIVEIS = { baixa: 1, 'média': 2, alta: 3, elite: 4 };
  function nivel(cls) {
    var lv = NIVEIS[cls] || 0, bars = el('span', { class: 'barras', 'aria-hidden': 'true' });
    for (var i = 1; i <= 4; i++) bars.appendChild(el('i', i <= lv ? { class: 'on' } : {}));
    var nome = lv ? cls.charAt(0).toUpperCase() + cls.slice(1) : 'Sem dados';
    return el('span', { class: 'nivel' }, [bars, el('span', {}, [nome, lv ? el('span', { class: 'oculto', text: ', nível ' + lv + ' de 4' }) : null])]);
  }
  // Com amostra pequena, o nível dá lugar ao aviso (o rótulo completo fica no topo do cartão)
  function amostra(label) {
    return el('span', { class: 'nivel amostra' }, [icon('amostra'), el('span', {}, ['Amostra pequena', el('span', { class: 'oculto', text: ': ' + label + ', sem classificação' })])]);
  }
  function kpi(label, parts, cls, det, sample, sim) {
    var valor = parts ? el('span', { class: 'valor' }, [el('span', { class: 'num', text: parts[0] }), el('span', { class: 'un', text: parts[1] })])
      : el('span', { class: 'valor' }, [el('span', { class: 'num', text: '–' }), el('span', { class: 'un', text: 'sem dados' })]);
    var nv = sample && sample.small && cls !== 'sem dados' ? amostra(sample.label) : nivel(cls);
    return el('div', { class: 'kpi' }, [el('dt', { text: label }), el('dd', {}, [valor, nv, det ? el('div', { class: 'det', text: det }) : null, sim ? el('div', { class: 'sim-det' }, [simChip(), sim]) : null])]);
  }
  function plural(k, um, varios) { return k + ' ' + (k === 1 ? um : varios); }
  function renderDora(d) {
    var m = d.metrics, t = d.totals, f = m.deployment_frequency, l = m.lead_time_for_changes, c = m.change_failure_rate, r = m.time_to_restore;
    var sm = d.simulated || { deployments: 0, rollback: 0, time_to_restore: {} }, sample = d.sample || null;
    var freq = f.per_day === null ? null : f.per_day >= 1 ? [n(f.per_day, 1), 'deploys por dia'] : [n(f.per_week, 1), 'deploys por semana'];
    var rest = r.median_minutes === null ? null : durParts(r.median_minutes * 60);
    var simRb = sm.rollback ? plural(sm.rollback, 'rollback de teste', 'rollbacks de teste') : null;
    var simRest = sm.time_to_restore && sm.time_to_restore.median_minutes !== null && sm.time_to_restore.median_minutes !== undefined ? fmtDur(sm.time_to_restore.median_minutes * 60) : null;
    $('dora').replaceChildren(
      kpi('Frequência de deploy', freq, f.class, freq ? plural(t.success, 'deploy real com sucesso', 'deploys reais com sucesso') + ' em ' + plural(Math.max(1, Math.floor(f.observed_days)), 'dia observado', 'dias observados') : '', sample),
      kpi('Lead time (mediana)', l.median_hours === null ? null : durParts(l.median_hours * 3600), l.class, plural(l.samples, 'amostra', 'amostras'), sample),
      kpi('Taxa de falha real', c.percent === null ? null : [n(c.percent, 1), '%'], c.class, plural(t.failure, 'falha', 'falhas') + ' em ' + plural(t.deployments, 'deploy real', 'deploys reais'), sample, simRb ? simRb + ', fora da taxa' : null),
      kpi('Restauração real (mediana)', rest, r.class, r.samples ? plural(r.samples, 'amostra', 'amostras') : 'sem falhas reais para restaurar', sample, simRest ? 'mediana ' + simRest + ' em ' + simRb : null)
    );
    $('dora-janela').textContent = 'Últimos ' + d.window_days + ' dias, só deploys reais';
    var an = $('dora-amostra');
    if (sample && sample.small) {
      an.replaceChildren(el('strong', { text: sample.label.charAt(0).toUpperCase() + sample.label.slice(1) }), '. A classificação Elite, Alta, Média ou Baixa aparece a partir de ' + sample.min_days + ' dias observados e ' + sample.min_real_deploys + ' deploys reais.');
      an.hidden = false;
    } else { an.hidden = true; an.replaceChildren(); }
    var inc = t.open_incident;
    $('dora-alerta').replaceChildren(inc ? el('p', { class: 'alerta', role: 'alert' }, [icon('aviso'), 'Incidente aberto desde ' + fmtTime(inc.since) + ' (deploy ' + inc.deployment_id + ').']) : '');
    $('dora-nota').textContent = (inc ? '' : 'Nenhum incidente real aberto.') + (sm.deployments ? ' ' + plural(sm.deployments, 'deploy simulado', 'deploys simulados') + ' (falha injetada para testar o rollback) ficam fora das métricas.' : '');
  }

  // ---- Deploys
  function renderDeploys(r) {
    deploysCache = r.deploys;
    var tb = $('deploys');
    $('r-deploys').textContent = r.deploys.length ? plural(r.deploys.length, 'deploy', 'deploys') : '';
    if (!r.deploys.length) { tb.replaceChildren(el('tr', {}, [el('td', { colspan: '5', class: 'vazio', text: 'Nenhum deploy neste período. Escolha 90 dias para ver mais.' })])); showTimeline(null); return; }
    tb.replaceChildren.apply(tb, r.deploys.map(function (d) {
      var st = deployState(d.result, d.rollback);
      var b = el('button', { type: 'button', class: 'sel', 'aria-controls': 'sec-tl', 'aria-label': 'Ver linha do tempo do deploy de ' + fmtTime(d.started_at) + ', ' + st[1] + (d.simulated ? ', simulado' : '') }, [fmtTime(d.started_at)]);
      var tr = el('tr', { 'data-id': d.deployid }, [
        el('td', { class: 'c-ini' }, [b]),
        el('td', { class: 'c-ver' }, [el('span', { class: 'versao', text: d.version || d.deployid }), d.simulated ? ' ' : null, d.simulated ? simChip() : null]),
        el('td', { class: 'c-res' }, [chip(st)]),
        el('td', { class: 'n c-dur', text: fmtDur(d.duration_s) }),
        el('td', { class: 'n c-err', text: pct(d.max_error_rate) })]);
      b.addEventListener('click', function (e) { e.stopPropagation(); openTimeline(d.deployid, true); });
      tr.addEventListener('click', function () { openTimeline(d.deployid, true); });
      return tr;
    }));
    var want = selected && r.deploys.some(function (d) { return d.deployid === selected; }) ? selected : r.deploys[0].deployid;
    openTimeline(want, false);
  }

  function line(e) {
    var d = e.data || {}, st, tit, body = [];
    switch (e.type) {
      case 'gates.pass':
        st = ['ok', 'Aprovado']; tit = [plural(e.gates.length, 'gate aprovado', 'gates aprovados'), el('span', { class: 'suave', text: ' (' + e.stage + ')' }), chip(st)];
        body.push(el('p', { text: e.gates.map(function (x) { return x.data.gate; }).join(', ') + (e.end !== e.time ? ', até ' + hora(new Date(e.end), true) : '') + '.' }));
        var ev0 = safeUrl(e.gates[0].data.evidence_url); if (ev0) body.push(el('p', {}, [el('a', { href: ev0, rel: 'noopener', target: '_blank', text: 'Abrir evidência do run' })]));
        break;
      case 'pipeline.gate.finished':
        st = gateState(d.status); tit = [d.gate + ' ' + (d.name ? d.name : ''), el('span', { class: 'suave', text: ' (' + d.stage + ')' }), chip(st)];
        if (d.reason) body.push(el('p', { text: d.reason }));
        var u = d.evidence_url && safeUrl(d.evidence_url); if (u) body.push(el('p', {}, [el('a', { href: u, rel: 'noopener', target: '_blank', text: 'Abrir evidência do ' + d.gate })]));
        break;
      case 'deploy.started':
        st = ['neutro']; tit = ['Deploy iniciado'];
        body.push(el('p', {}, [(d.version || '') + ' com código ', el('code', { text: short(d.source_commit) }), ', promoção ', el('code', { text: short(d.deploy_commit) })]));
        break;
      case 'deploy.canary.step':
        var m = e.measured || {}; st = analysisState(d.analysis_status); tit = ['Canary ' + d.weight + ' %', chip(st)];
        body.push(el('p', { text: 'Taxa de erro ' + pct(m.error_rate) + ' (limite ' + pct(d.threshold) + '), /healthz ' + (m.healthz || '–') }));
        break;
      case 'deploy.canary.measured':
        st = ['neutro']; tit = ['Medição do canary ' + d.weight + ' %'];
        body.push(el('p', { text: 'Taxa de erro ' + pct(d.error_rate) + ', /healthz ' + (d.healthz || '–') }));
        break;
      case 'deploy.rollback':
        var o = e.outcome || {}; st = ['rollback', 'Rollback']; tit = ['Rollback automático', chip(st)];
        body.push(el('p', { text: 'Disparo: ' + (d.trigger || '–') + '. Taxa de erro ' + pct(o.error_rate) + ', acima do limite de ' + pct(d.threshold) + '.' }));
        body.push(el('p', {}, ['Versão ', el('code', { text: d.from_version || '–' }), ' voltou para ', /\\s/.test(d.to_version || '') ? (d.to_version) : el('code', { text: d.to_version || '–' }), o.restored_at ? '. Restaurado às ' + hora(new Date(o.restored_at), true) + '.' : '.']));
        if (e.simulated) body.push(el('p', { class: 'suave', text: 'Rollback de teste: a falha foi injetada de propósito (FAULT_RATE). Fica fora do DORA.' }));
        break;
      case 'deploy.finished':
        st = deployState(d.result, false); tit = ['Deploy finalizado', chip(st)];
        var extra = [];
        if (d.lead_time_s !== null && d.lead_time_s !== undefined) extra.push('lead time ' + fmtDur(d.lead_time_s));
        if (d.restored_at) extra.push('restaurado às ' + hora(new Date(d.restored_at), true));
        if (extra.length) body.push(el('p', { text: extra.join(', ').replace(/^./, function (c) { return c.toUpperCase(); }) + '.' }));
        break;
      default: st = ['neutro']; tit = [e.type];
    }
    // hora do FATO (a API já ordena por ela); se a gravação foi bem depois, mostra as duas
    var at = e.at || e.time, t = new Date(at), gr = new Date(e.time);
    var late = Math.abs(gr - t) >= 2000;
    return el('li', {}, [
      el('time', { datetime: at }, [hora(t, true), el('small', { text: dia(t) + (e.runattempt > 1 ? ', tentativa ' + e.runattempt : '') }), late ? el('span', { class: 'grav', text: 'gravado ' + hora(gr, true) }) : null]),
      marco(st),
      el('div', { class: 'ev' }, [el('div', { class: 'tit' }, tit)].concat(body))]);
  }
  // Gates aprovados em sequência no mesmo estágio viram uma linha só: o que reprova continua um por um.
  function group(list) {
    var out = [];
    list.forEach(function (e) {
      var last = out[out.length - 1], d = e.data || {};
      var pass = e.type === 'pipeline.gate.finished' && d.status === 'pass';
      if (pass && last && last.type === 'gates.pass' && last.stage === d.stage) { last.gates.push(e); last.end = e.time; return; }
      if (pass) { out.push({ type: 'gates.pass', time: e.time, at: e.at, end: e.time, stage: d.stage, gates: [e], runattempt: e.runattempt }); return; }
      out.push(e);
    });
    return out.map(function (x) { return x.type === 'gates.pass' && x.gates.length === 1 ? x.gates[0] : x; });
  }
  function showTimeline(t) {
    if (!t) { $('r-tl').textContent = ''; $('tl-head').replaceChildren(); $('tl').replaceChildren(el('li', {}, [el('span'), el('span'), el('p', { class: 'vazio', text: 'Nenhum deploy neste período.' })])); return; }
    var d = t.deploy;
    $('tl-head').replaceChildren(chip(deployState(d.result, d.rollback)), d.simulated ? simChip() : '', el('span', { class: 'versao', text: d.version || d.deployid }), el('span', { class: 'suave', text: 'código ' }), el('code', { class: 'versao', text: short(d.source_commit) }));
    $('r-tl').textContent = fmtTime(d.started_at || d.finished_at);
    // ordem causal vem da API (momento do fato; empate: reprovação, rollback, fim): não reordenar aqui
    var items = group(t.timeline.slice());
    $('tl').replaceChildren.apply($('tl'), items.length ? items.map(line) : [el('li', {}, [el('span'), el('span'), el('p', { class: 'vazio', text: 'Sem eventos para este deploy.' })])]);
  }
  function secao(id) { return document.querySelector('#' + id + ' details.secao') || {}; }
  function setHash() { try { history.replaceState(null, '', '#days=' + days + (selected ? '&deploy=' + encodeURIComponent(selected) : '')); } catch (e) {} }
  function openTimeline(id, byUser) {
    selected = id;
    document.querySelectorAll('#deploys tr').forEach(function (x) { if (x.getAttribute('data-id') === id) x.setAttribute('aria-current', 'true'); else x.removeAttribute('aria-current'); });
    if (byUser) setHash();
    fetch('/api/deploys/' + encodeURIComponent(id), { credentials: 'same-origin' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(function (t) {
      if (selected !== id) return;
      showTimeline(t);
      if (byUser) secao('sec-tl').open = true;
      if (byUser && window.matchMedia('(max-width:1023px)').matches) { $('sec-tl').focus({ preventScroll: true }); $('sec-tl').scrollIntoView({ block: 'start' }); }
    }).catch(function (e) { $('tl').replaceChildren(el('li', {}, [el('span'), el('span'), el('p', { class: 'vazio', text: 'Não foi possível carregar a linha do tempo (' + e.message + '). Tente de novo.' })])); });
  }

  // ---- Gates
  function cssVar(v) { return getComputedStyle(document.documentElement).getPropertyValue(v).trim(); }
  var SERIES = [['pass', 'Aprovado', '--serie-ok'], ['fail', 'Reprovado', '--serie-falha'], ['warn', 'Aviso', '--serie-aviso']];
  // Rótulo de aprovação na ponta de cada barra (um número só)
  var pontas = { id: 'pontas', afterDatasetsDraw: function (c) {
    var ctx = c.ctx, meta = c.getDatasetMeta(c.data.datasets.length - 1), g = c.$gates || [];
    ctx.save(); ctx.font = '600 13px ' + cssVar('--fonte'); ctx.fillStyle = cssVar('--meia-noite'); ctx.textBaseline = 'middle';
    meta.data.forEach(function (bar, i) {
      var x = g[i]; if (!x || x.approval_rate === null) return;
      var right = 0; c.data.datasets.forEach(function (ds, k) { var b = c.getDatasetMeta(k).data[i]; if (b && ds.data[i]) right = Math.max(right, b.x); });
      ctx.fillText(n(x.approval_rate * 100, 0) + '\u00a0%', right + 6, bar.y);
    });
    ctx.restore();
  } };
  function renderGates(g) {
    $('gates-legenda').replaceChildren.apply($('gates-legenda'), SERIES.map(function (s) { return el('li', {}, [el('span', { class: 'am', style: 'background:' + cssVar(s[2]) }), s[1]]); }).concat([el('li', { class: 'suave', text: 'número na ponta: aprovação' })]));
    $('gates-tabela').replaceChildren.apply($('gates-tabela'), g.gates.length ? g.gates.map(function (x) {
      return el('tr', {}, [el('th', { scope: 'row', text: x.gate }), el('td', { class: 'n', text: String(x.pass) }), el('td', { class: 'n', text: String(x.fail) }), el('td', { class: 'n', text: String(x.warn) }), el('td', { class: 'n', text: pct(x.approval_rate) })]);
    }) : [el('tr', {}, [el('td', { colspan: '5', class: 'vazio', text: 'Nenhum gate no período.' })])]);
    var resumo = g.gates.map(function (x) { return x.gate + ': ' + x.pass + ' aprovados, ' + x.fail + ' reprovados' + (x.warn ? ', ' + x.warn + ' avisos' : ''); }).join('; ');
    $('gates-chart').setAttribute('aria-label', g.gates.length ? 'Aprovações e reprovações por gate. ' + resumo + '.' : 'Nenhum gate no período.');
    $('r-gates').textContent = g.gates.length ? plural(g.gates.length, 'gate', 'gates') : '';
    renderFalhas(g.failures, g.failures_without_reason || { count: 0, items: [] });
    $('gates-box').style.height = Math.max(120, g.gates.length * 34 + 36) + 'px';
    if (!window.Chart) return;
    var surface = cssVar('--menta'), muted = cssVar('--texto-suave'), grid = cssVar('--grade');
    var data = { labels: g.gates.map(function (x) { return x.gate; }), datasets: SERIES.map(function (s) {
      return { label: s[1], data: g.gates.map(function (x) { return x[s[0]] || 0; }), backgroundColor: cssVar(s[2]), borderColor: surface, borderWidth: { right: 2 }, borderSkipped: false, borderRadius: 4, maxBarThickness: 22 };
    }) };
    if (chart) chart.destroy();
    chart = new window.Chart($('gates-chart'), { type: 'bar', data: data, plugins: [pontas],
      options: { indexAxis: 'y', maintainAspectRatio: false, responsive: true, animation: false, layout: { padding: { right: 44 } },
        interaction: { mode: 'index', axis: 'y', intersect: false },
        scales: { x: { stacked: true, beginAtZero: true, grid: { color: grid }, border: { display: false }, ticks: { precision: 0, color: muted } },
          y: { stacked: true, grid: { display: false }, border: { color: cssVar('--borda') }, ticks: { color: cssVar('--meia-noite'), font: { weight: '700' } } } },
        plugins: { legend: { display: false },
          tooltip: { backgroundColor: cssVar('--meia-noite'), titleColor: surface, bodyColor: surface, footerColor: cssVar('--palco-suave'), padding: 10, boxPadding: 4,
            callbacks: { footer: function (items) { var x = g.gates[items[0].dataIndex]; return x && x.approval_rate !== null ? 'Aprovação ' + pct(x.approval_rate) : ''; } } } } } });
    chart.$gates = g.gates; chart.update();
  }
  // Em destaque só as reprovações com motivo; as antigas sem motivo viram uma linha só, recolhível
  function renderFalhas(list, antigas) {
    var box = $('falhas');
    $('r-falhas').textContent = plural(list.length, 'com motivo', 'com motivo') + (antigas.count ? ', ' + antigas.count + ' antigas' : '');
    renderAntigas(antigas);
    if (!list.length) { box.replaceChildren(el('li', { class: 'vazio', text: 'Nenhuma reprovação com motivo registrado neste período.' })); return; }
    var LIM = 6, items = list.map(function (f, i) {
      var u = safeUrl(f.evidence_url);
      return el('li', i < LIM ? { class: 'falha-item' } : { class: 'falha-item', hidden: '' }, [
        el('div', { class: 'falha-cab' }, [chip(gateState('fail')), el('span', { class: 'gate', text: f.gate }), el('span', { class: 'suave', text: 'estágio ' + f.stage }), f.simulated ? simChip() : null, el('time', { datetime: f.at || f.time, text: fmtTime(f.at || f.time) })]),
        el('p', { class: 'motivo', text: f.reason }),
        el('p', { class: 'falha-meta' }, [f.pr ? el('span', { text: 'PR #' + f.pr }) : el('span', { text: 'Sem PR' }), u ? el('a', { href: u, rel: 'noopener', target: '_blank', text: 'Abrir evidência' }) : el('span', { text: 'Sem evidência' })])]);
    });
    box.replaceChildren.apply(box, items);
    if (list.length > LIM) {
      var mais = el('button', { type: 'button', class: 'mais', text: 'Mostrar todas as ' + list.length + ' reprovações com motivo' });
      mais.addEventListener('click', function () { items.forEach(function (x) { x.hidden = false; }); mais.parentNode.remove(); items[LIM].querySelector('time').setAttribute('tabindex', '-1'); items[LIM].querySelector('time').focus(); });
      box.appendChild(el('li', {}, [mais]));
    }
  }
  function renderAntigas(a) {
    var box = $('falhas-antigas');
    if (!a.count) { box.replaceChildren(); return; }
    var seta = document.createElementNS(NS, 'svg'); seta.setAttribute('class', 'seta'); seta.setAttribute('viewBox', '0 0 16 16'); seta.setAttribute('aria-hidden', 'true');
    var sp = document.createElementNS(NS, 'path'); sp.setAttribute('d', 'M4 6l4 4 4-4'); sp.setAttribute('fill', 'none'); sp.setAttribute('stroke', 'currentColor'); sp.setAttribute('stroke-width', '2'); sp.setAttribute('stroke-linecap', 'round'); seta.appendChild(sp);
    var rows = a.items.map(function (f) {
      var u = safeUrl(f.evidence_url);
      return el('li', {}, [el('span', { class: 'gate', text: f.gate }), el('span', { text: 'estágio ' + f.stage }), f.simulated ? simChip() : null, el('time', { datetime: f.at || f.time, text: fmtTime(f.at || f.time) }), f.pr ? el('span', { text: 'PR #' + f.pr }) : null, u ? el('a', { href: u, rel: 'noopener', target: '_blank', text: 'Evidência' }) : null]);
    });
    if (a.count > a.items.length) rows.push(el('li', { class: 'suave', text: 'Mais ' + (a.count - a.items.length) + ' no período.' }));
    box.replaceChildren(el('details', { class: 'antigas' }, [
      el('summary', {}, [icon('neutro'), plural(a.count, 'reprovação antiga', 'reprovações antigas') + ' sem motivo registrado (histórico anterior à base)', seta]),
      el('ul', {}, rows)]));
  }

  // ---- IA
  function renderAi(a) {
    var box = $('ia');
    $('r-ia').textContent = a.empty ? 'sem dados' : plural(a.recommendations, 'recomendação', 'recomendações');
    if (a.empty) {
      box.replaceChildren(el('div', { class: 'ia-vazio' }, [el('strong', { text: 'Sem dados até a Entrega 2.' }), el('p', { class: 'suave', style: 'margin:0', text: 'Quando a IA começar a revisar PRs e deploys, aqui aparecem as recomendações, quantas foram aceitas e quanto custaram.' })]));
      return;
    }
    function item(l, v, s) { return el('div', {}, [el('dt', { text: l }), el('dd', {}, [v, s ? el('small', { text: s }) : null])]); }
    box.replaceChildren(el('dl', { class: 'ia-kpis' }, [
      item('Recomendações', String(a.recommendations)),
      item('Aceitação', a.acceptance_rate === null ? 'sem feedback' : pct(a.acceptance_rate), plural(a.feedback, 'feedback', 'feedbacks')),
      item('Custo', 'US$ ' + n(a.cost_usd, 2), n(a.tokens_in, 0) + ' tokens de entrada, ' + n(a.tokens_out, 0) + ' de saída')]));
  }

  function load() {
    $('atualizado').setAttribute('aria-busy', 'true');
    Promise.all([get('/api/meta'), get('/api/dora'), get('/api/deploys'), get('/api/gates'), get('/api/ai')]).then(function (r) {
      var meta = r[0], now = new Date(meta.now);
      $('atualizado').replaceChildren('Atualizado às ', el('strong', {}, [el('time', { datetime: meta.now, text: hora(now, true) })]),
        el('span', { class: 'linha2', text: 'Último evento ' + fmtTime(meta.last_event_at) + ', ' + plural(meta.total_events, 'evento', 'eventos') + ' na base' + (meta.conflicts_30d ? '. Atenção: ' + plural(meta.conflicts_30d, 'conflito', 'conflitos') + ' de id em 30 dias' : '') }));
      renderDora(r[1]); renderDeploys(r[2]); renderGates(r[3]); renderAi(r[4]);
    }).catch(function (e) { if (e.message !== '401') $('atualizado').textContent = 'Erro ao carregar os dados (' + e.message + '). A página tenta de novo em 5 minutos.'; })
      .then(function () { $('atualizado').removeAttribute('aria-busy'); });
  }
  document.querySelectorAll('[data-days]').forEach(function (b) {
    b.addEventListener('click', function () {
      days = Number(b.getAttribute('data-days'));
      document.querySelectorAll('[data-days]').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
      setHash();
      load();
    });
  });
  // Celular: abertas só a linha do tempo do último deploy e as reprovações com motivo. Desktop: todas.
  var celular = window.matchMedia('(max-width:599px)');
  function aplicarSecoes() {
    document.querySelectorAll('details.secao').forEach(function (d) { d.open = !celular.matches || d.getAttribute('data-celular') === 'aberto'; });
  }
  aplicarSecoes();
  if (celular.addEventListener) celular.addEventListener('change', aplicarSecoes);
  var h = /deploy=([^&]+)/.exec(location.hash); if (h) selected = decodeURIComponent(h[1]);
  var q = /days=(7|30|90)/.exec(location.hash); if (q) { days = Number(q[1]); document.querySelectorAll('[data-days]').forEach(function (x) { x.setAttribute('aria-pressed', String(x.getAttribute('data-days') === q[1])); }); }
  if (document.body.getAttribute('data-auth') === 'access') $('sair').hidden = true;
  load();
  // D1 Free cobra linhas LIDAS: atualiza a cada 5 min e só com a aba visível
  setInterval(function () { if (document.visibilityState === 'visible') load(); }, 300000);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') load(); });
})();
`;
