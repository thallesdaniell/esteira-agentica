/**
 * Dashboard (uma tela) e página de login. Estático: os dados vêm de GET /api/...
 * Sem bibliotecas de gráfico: anel e barras são SVG desenhado aqui; o CSP só
 * libera 'self'.
 *
 * Visual: tema Vantage da skill Hallmark
 * (github.com/Nutlope/hallmark, MIT). Fundo azul-preto, tinta aço clara,
 * molduras só nos cantos, Geologica em tudo (números tabulares, sem mono) e um único
 * sinal lima para o que está medido, selecionado ou ativo. Status: aço para aprovado e
 * sucesso, amarelo para aviso, vermelho só para falha e rollback, laranja só para o que é
 * simulado. Geologica (OFL) servida pelo próprio Worker.
 *
 * Tudo o que é cor, fonte, raio, espaçamento e sombra mora num bloco só de
 * variáveis CSS (TOKENS abaixo vira :root): os componentes não têm valor solto,
 * então a base visual troca mudando só os tokens. Contrastes conferidos em
 * test/dashboard.test.js.
 *
 * Estados nunca só por cor: cada um tem ícone e palavra (Aprovado, Reprovado,
 * Rollback, Aviso, Simulado).
 *
 * Marco 2: DORA só com deploys reais (os simulados, falha injetada, à parte com
 * o chip "Simulado": contorno tracejado + ícone de frasco + palavra); "amostra
 * pequena" no lugar do nível quando a regra SMALL_SAMPLE (lib/dora.js) vale;
 * linha do tempo na ordem causal que a API devolve (hora do fato, não da
 * gravação); reprovações antigas sem motivo agrupadas numa linha recolhível.
 * Seções recolhíveis com o título fora do botão de abrir (h2 > button), no
 * celular abertas DORA, último incidente, reprovações e saúde dos gates.
 */

/** Tokens: nome do token CSS -> valor. Pares de contraste conferidos no teste (WCAG 2.1, AA). */
export const TOKENS = {
  // cor: Vantage steel, convertida de oklch para hex (o teste de contraste lê hex)
  'cor-fundo': '#04090c',
  'cor-superficie': '#04090c',
  'cor-superficie-2': '#111a1f',
  'cor-texto': '#ebeff2',
  'cor-texto-2': '#bdc6ca',
  'cor-texto-3': '#89949a',
  'cor-linha': '#30393f',
  'cor-linha-suave': '#20282c',
  'cor-trilho': '#3b5062',
  'cor-acento': '#bcf053',
  'cor-ok': '#a2c4d6',
  'cor-aviso': '#f5c761',
  'cor-falha': '#f47c70',
  'cor-simulado': '#f19a4b',
  'cor-claro': '#bcf053',
  'cor-sobre-claro': '#0f1703',
  'cor-claro-hover': '#ccfc76',
  // fonte
  fonte: '"Geologica",system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif',
  // o tema não usa mono: valores e hashes em Geologica com algarismos tabulares
  'fonte-mono': '"Geologica",system-ui,sans-serif',
  'corte-titulo': '"SHRP" 100',
  'corte-texto': '"SHRP" 0',
  'peso-leve': '300',
  'peso-normal': '400',
  'peso-medio': '400',
  'peso-forte': '400',
  t11: '.75rem',
  t12: '.75rem',
  t13: '.8125rem',
  t14: '.875rem',
  t15: '.9375rem',
  t16: '1rem',
  t20: '1.25rem',
  t32: '2rem',
  t44: '2.75rem',
  't-manchete': 'clamp(1.875rem,1.1rem + 2.6vw,3.25rem)',
  // espaçamento (grade de 4 px; e05 só para ajuste fino dentro de controles)
  e05: '2px',
  e1: '4px',
  e2: '8px',
  e3: '12px',
  e4: '16px',
  e5: '20px',
  e6: '24px',
  e8: '32px',
  e12: '48px',
  vao: '24px',
  // raio
  'raio-cartao': '4px',
  'raio-interno': '4px',
  'raio-pequeno': '2px',
  'raio-pilula': '999px',
  // sombra (tema escuro: profundidade vem dos tons e das linhas)
  'sombra-cartao': 'none',
  'sombra-selecao': 'inset 2px 0 0 var(--cor-acento)',
  // letra
  'letra-titulo': '-.035em',
  'letra-numero': '-.035em',
  // medidas
  alvo: '44px',
  'alvo-compacto': '36px',
  'alvo-grande': '48px',
  logo: '32px',
  'coluna-hora': '4.5rem',
  'coluna-hora-celular': '3.75rem',
  icone: '16px',
  canto: '10px',
  ponto: '8px',
  anel: '148px',
  'anel-traco': '2.5px',
  'largura-max': '1440px',
  'tabela-altura': '32rem',
  curva: 'cubic-bezier(.16,1,.3,1)',
};

const ROOT = Object.entries(TOKENS)
  .map(([k, v]) => `--${k}:${v};`)
  .join('');

const UNICODE_LATIN = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD';
const FONT_FACE = `@font-face{font-family:"Geologica";font-style:normal;font-weight:200 500;font-display:swap;src:url("/fonts/geologica-latin.woff2") format("woff2");unicode-range:${UNICODE_LATIN}}`;

// Vantage: a moldura é um fio desenhado só nos quatro cantos
const CANTOS = 'content:"";position:absolute;inset:0;pointer-events:none;border:1px solid var(--cor-texto-3);-webkit-mask:conic-gradient(at var(--canto) var(--canto),transparent 75%,var(--cor-texto) 0) 0 0/calc(100% - var(--canto)) calc(100% - var(--canto));mask:conic-gradient(at var(--canto) var(--canto),transparent 75%,var(--cor-texto) 0) 0 0/calc(100% - var(--canto)) calc(100% - var(--canto))';

const BASE = `/* Hallmark · shape: app screen · genre: modern-minimal · theme: Vantage (by request) · redesign: restyle
 * nav: kept · signature: deploys por dia desenhados como nuvem de pontos medidos · states: loading, empty, error, full (kept) · vantage: terrain/steel
 * axes: dark/grotesk-sans/chromatic-lime · posture: restrained · contrast: pass · v2.0.0 */
/* Hallmark · pre-emit critique: P4 H4 E4 S3 R5 V4 · weakest: S, um painel não tem a nuvem do tema; os pontos entram só onde há dado (barras e trilho do anel) */
${FONT_FACE}
:root{${ROOT}
font-family:var(--fonte);font-variation-settings:var(--corte-texto);font-size:100%;line-height:1.5;scrollbar-color:var(--cor-linha) var(--cor-fundo);color:var(--cor-texto);background:var(--cor-fundo);color-scheme:dark;-webkit-text-size-adjust:100%;-webkit-font-smoothing:antialiased}
*{box-sizing:border-box}
html{overflow-x:clip}
body{margin:0;background:var(--cor-fundo);color:var(--cor-texto);overflow-x:clip;caret-color:var(--cor-acento)}
::selection{background:color-mix(in oklab,var(--cor-acento) 22%,transparent);color:var(--cor-texto)}
h1,h2,h3{margin:0;font-weight:var(--peso-medio);text-wrap:balance;overflow-wrap:break-word;min-width:0}
a{color:var(--cor-texto);text-underline-offset:3px;text-decoration-color:var(--cor-texto-3)}
a:hover{text-decoration-color:currentColor}
:focus-visible{outline:2px solid var(--cor-acento);outline-offset:2px}
button{font:inherit;color:inherit;touch-action:manipulation}
button:active{color:var(--cor-texto-3)}
button:disabled{opacity:.55;cursor:not-allowed}
.marca{display:flex;align-items:center;gap:var(--e3);font-size:var(--t15);font-weight:var(--peso-medio)}
.logo{flex:none;width:var(--logo);height:var(--logo)}
.logo .traco{stroke:var(--cor-texto)}.logo .bola{fill:var(--cor-texto)}.logo .bola-acento{fill:var(--cor-acento)}
.oculto{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);opacity:0;white-space:nowrap}
`;

const STYLE = `${BASE}
.pular{position:absolute;left:var(--e2);top:var(--e2);transform:translateY(-200%);background:var(--cor-claro);color:var(--cor-sobre-claro);padding:var(--e2) var(--e4);border-radius:var(--raio-pilula);z-index:5}
.pular:focus{transform:none}
.pagina{max-width:var(--largura-max);margin:0 auto;padding:max(var(--e6),env(safe-area-inset-top)) max(var(--e6),env(safe-area-inset-right)) var(--e12) max(var(--e6),env(safe-area-inset-left))}
/* Cabeça: marca e filtro; depois data, manchete e números de apoio */
.barra{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--e3) var(--e4)}
.controles{display:flex;align-items:center;gap:var(--e2)}
.periodo{display:inline-flex;gap:var(--e1);padding:var(--e1);margin:0;border:1px solid var(--cor-linha);border-radius:var(--raio-pilula);min-width:0}
.periodo legend{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.periodo button{border:0;background:transparent;color:var(--cor-texto-2);font-size:var(--t13);font-weight:var(--peso-medio);padding:0 var(--e4);min-height:var(--alvo-compacto);border-radius:var(--raio-pilula);cursor:pointer;white-space:nowrap}
.periodo button:hover{color:var(--cor-texto);background:var(--cor-superficie-2)}
.periodo button:active{background:var(--cor-linha)}
.periodo button[aria-pressed=true]{background:var(--cor-claro);color:var(--cor-sobre-claro)}
.sair{border:0;background:none;color:var(--cor-texto-2);font-size:var(--t13);text-decoration:underline;text-underline-offset:3px;text-decoration-color:var(--cor-texto-3);cursor:pointer;padding:0 var(--e2);min-height:var(--alvo)}
.sair:hover{color:var(--cor-texto)}
.data{margin:var(--e8) 0 0;font-size:var(--t13);color:var(--cor-texto-2)}
.data .sep,.fatos .sep{color:var(--cor-texto-3);margin:0 var(--e2)}
.data time{font-family:var(--fonte-mono);font-variant-numeric:tabular-nums}
.manchete{font-size:var(--t-manchete);font-weight:var(--peso-leve);font-variation-settings:var(--corte-titulo);letter-spacing:var(--letra-titulo);line-height:1.08;margin:var(--e2) 0 var(--e3);max-width:28ch}
.manchete em{font-style:normal;display:inline-block}
.fatos{margin:0;font-size:var(--t15);color:var(--cor-texto-2)}
.fatos b{font-family:var(--fonte-mono);font-weight:var(--peso-normal);color:var(--cor-texto);font-variant-numeric:tabular-nums}
.alerta{display:flex;align-items:center;gap:var(--e2);margin:var(--e4) 0 0;padding:var(--e3) var(--e4);border:1px solid var(--cor-falha);border-radius:var(--raio-interno);font-size:var(--t14);max-width:60rem}
.alerta svg{width:var(--icone);height:var(--icone);flex:none;color:var(--cor-falha)}
/* Grade de cartões: 4 colunas no desktop, 2 no tablet, 1 no celular */
.grade{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:var(--vao);margin-top:var(--e6);grid-auto-flow:row dense}
.cartao{position:relative;min-width:0;display:flex;flex-direction:column;background:var(--cor-superficie);border-radius:var(--raio-cartao);padding:var(--e5);box-shadow:var(--sombra-cartao)}
.cartao::before{${CANTOS}}
.s2{grid-column:span 2}.s4{grid-column:span 4}.r2{grid-row:span 2}
.cab{display:flex;align-items:center;justify-content:space-between;gap:var(--e2);min-height:var(--e6)}
.cab h2{font-size:var(--t16);font-weight:var(--peso-medio);min-width:0}
.abre{display:inline-flex;align-items:center;gap:var(--e2);border:0;background:none;padding:0;margin:calc(-1 * var(--e2)) 0;min-height:var(--alvo);cursor:pointer;text-align:left;font-weight:inherit;border-radius:var(--raio-pequeno)}
.abre .seta{width:var(--icone);height:var(--icone);flex:none;color:var(--cor-texto-3)}
.abre[aria-expanded=false] .seta{transform:rotate(-90deg)}
.selo{display:inline-flex;align-items:center;gap:var(--e2);flex:none;min-height:var(--e6);font-size:var(--t12);font-weight:var(--peso-medio);color:var(--cor-texto-2);white-space:nowrap}
.selo:empty{display:none}
/* ponto só quando o estado pede atenção; aprovado e neutro ficam só na palavra */
.selo.aviso::before,.selo.falha::before,.selo.rollback::before,.selo.simulado::before{content:"";width:var(--ponto);height:var(--ponto);border-radius:50%;flex:none}
.selo.aviso::before{background:var(--cor-aviso)}.selo.falha::before,.selo.rollback::before{background:var(--cor-falha)}.selo.simulado::before{background:var(--cor-simulado)}
.grande{margin:var(--e3) 0 0;font-size:var(--t44);font-weight:var(--peso-leve);font-variation-settings:var(--corte-titulo);letter-spacing:var(--letra-numero);line-height:1;font-variant-numeric:tabular-nums;white-space:nowrap}
.grande small{font-variation-settings:var(--corte-texto);margin-left:var(--e2);font-size:var(--t15);font-weight:var(--peso-normal);letter-spacing:0;color:var(--cor-texto-2);white-space:normal}
.sub{margin:var(--e2) 0 0;font-size:var(--t13);color:var(--cor-texto-2)}
.painel{display:flex;flex-direction:column;flex:1;min-width:0}
.painel[hidden]{display:none}
.corpo{display:flex;flex-direction:column;gap:var(--e3);flex:1;min-width:0;margin-top:var(--e4)}
.origem{margin:var(--e4) 0 0;font-size:var(--t12);color:var(--cor-texto-3)}
.vazio{margin:0;color:var(--cor-texto-2);font-size:var(--t13)}
.suave{color:var(--cor-texto-2)}
/* DORA: anel com o número central e a lista das quatro métricas */
.split{display:flex;align-items:center;gap:var(--e6)}
.anel{position:relative;flex:none;width:var(--anel);height:var(--anel)}
.anel svg{display:block;width:100%;height:100%}
.anel .trilho{fill:none;stroke:var(--cor-texto-3);stroke-width:1.5;stroke-linecap:round;stroke-dasharray:0 4.608}
.anel .arco{fill:none;stroke:var(--cor-acento);stroke-width:var(--anel-traco);stroke-linecap:round}
.anel .centro{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center}
.anel .centro .grande{margin:0;font-size:var(--t32)}
.anel .centro span{margin-top:var(--e1);font-size:var(--t12);color:var(--cor-texto-2);max-width:80%;line-height:1.25}
.metricas{display:flex;flex-direction:column;flex:1;min-width:0;margin:0}
.metrica{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:var(--e3);padding:var(--e2) 0;border-bottom:1px solid var(--cor-linha-suave)}
.metrica:last-child{border-bottom:0}
.metrica dt{font-size:var(--t13);min-width:0}
.metrica .base{display:block;font-size:var(--t12);color:var(--cor-texto-3);margin-top:var(--e05)}
.metrica dd{margin:0;text-align:right;font-family:var(--fonte-mono);font-size:var(--t14);font-weight:var(--peso-medio);font-variant-numeric:tabular-nums;white-space:nowrap}
.metrica dd small{font-size:var(--t12);font-weight:var(--peso-normal);color:var(--cor-texto-2);margin-left:var(--e1)}
.nota{margin:0;font-size:var(--t12);color:var(--cor-texto-2)}
.nota strong{color:var(--cor-texto);font-weight:var(--peso-medio)}
/* Barras de 14 dias */
.barras{display:block;width:100%;overflow:visible}
.barras .gl{stroke:var(--cor-linha-suave)}
.barras text{fill:var(--cor-texto-3);font-family:var(--fonte-mono);font-size:var(--t11)}
.barras text.hoje{fill:var(--cor-texto)}
.barras .moldura{fill:none;stroke:var(--cor-acento);stroke-width:1}
.barras .ok{fill:url(#pontos)}.barras .medido{fill:var(--cor-ok)}.barras .falha{fill:var(--cor-falha)}.barras .simulado{fill:var(--cor-simulado)}.barras .outro{fill:var(--cor-texto-3)}
.barras .alvo-dia{fill:transparent}
.barras g.dia:hover rect:not(.alvo-dia){opacity:.82}
.legenda{display:flex;flex-wrap:wrap;gap:var(--e1) var(--e4);margin:0;padding:0;list-style:none;font-size:var(--t12);color:var(--cor-texto-2)}
.legenda li{display:inline-flex;align-items:center;gap:var(--e2)}
.legenda i{width:var(--ponto);height:var(--ponto);border-radius:50%;flex:none}
.legenda .ok{background:var(--cor-ok)}.legenda .falha{background:var(--cor-falha)}.legenda .simulado{background:var(--cor-simulado)}.legenda .outro{background:var(--cor-texto-3)}
/* Chips de estado: ícone + palavra, nunca só cor; sucesso fica sem contorno */
.chip{display:inline-flex;align-items:center;gap:var(--e1);min-height:var(--e6);padding:0 var(--e2);border:1px solid var(--cor-linha);border-radius:var(--raio-pilula);font-size:var(--t12);font-weight:var(--peso-medio);line-height:1.2;white-space:nowrap;vertical-align:middle;color:var(--cor-texto)}
.chip svg{width:var(--icone);height:var(--icone);flex:none}
.chip.ok{border-color:transparent;padding-left:0;color:var(--cor-texto-2)}
.chip.ok svg{color:var(--cor-ok)}
.chip.falha,.chip.rollback{border-color:var(--cor-falha)}
.chip.falha svg,.chip.rollback svg{color:var(--cor-falha)}
.chip.aviso svg{color:var(--cor-aviso)}
.chip.neutro{color:var(--cor-texto-2)}
.chip.neutro svg{color:var(--cor-texto-3)}
/* Simulado: falha injetada de propósito; não é estado de status, por isso contorno tracejado */
.chip.simulado{background:transparent;color:var(--cor-texto);border:1px dashed var(--cor-simulado)}
.chip.simulado svg{color:var(--cor-simulado)}
.amostra{display:inline-flex;align-items:center;gap:var(--e1)}
.amostra svg{width:var(--icone);height:var(--icone);flex:none;color:var(--cor-texto-3)}
/* Linha do tempo do incidente */
.tl-cab{display:flex;flex-wrap:wrap;align-items:center;gap:var(--e2)}
.versao{font-family:var(--fonte-mono);font-size:var(--t13);overflow-wrap:anywhere}
.linha{list-style:none;margin:0;padding:0}
.linha li{display:grid;grid-template-columns:var(--coluna-hora) var(--e6) minmax(0,1fr);gap:0 var(--e3);position:relative;padding-bottom:var(--e4)}
.linha li::before{content:"";position:absolute;left:calc(var(--coluna-hora) + var(--e3) + var(--e3) - 1px);top:var(--e6);bottom:0;width:1px;background:var(--cor-linha)}
.linha li:last-child{padding-bottom:0}
.linha li:last-child::before{display:none}
.linha time{font-family:var(--fonte-mono);font-size:var(--t13);text-align:right;line-height:var(--e6);font-variant-numeric:tabular-nums}
.linha time small,.linha time .grav{display:block;font-size:var(--t11);color:var(--cor-texto-3);line-height:1.3}
.marco{width:var(--e6);height:var(--e6);border-radius:50%;display:grid;place-items:center;background:var(--cor-fundo);color:var(--cor-texto-3);border:1px solid var(--cor-linha)}
.marco svg{width:var(--icone);height:var(--icone)}
.marco.ok{color:var(--cor-ok)}.marco.falha,.marco.rollback{color:var(--cor-falha);border-color:var(--cor-falha)}.marco.aviso{color:var(--cor-aviso)}
.ev{min-width:0;overflow-wrap:anywhere;font-size:var(--t14)}
.ev .tit{display:flex;flex-wrap:wrap;align-items:center;gap:var(--e1) var(--e2);font-weight:var(--peso-medio);line-height:var(--e6)}
.ev p{margin:var(--e1) 0 0;font-size:var(--t13);color:var(--cor-texto-2)}
code{font-family:var(--fonte-mono);font-size:var(--t12);background:var(--cor-superficie-2);padding:var(--e05) var(--e1);border-radius:var(--raio-pequeno)}
/* Reprovações recentes, com motivo */
.lista{list-style:none;margin:0;padding:0}
.lista>li{padding:var(--e3) 0;border-top:1px solid var(--cor-linha-suave)}
.lista>li:first-child{border-top:0;padding-top:0}
.falha-cab{display:flex;flex-wrap:wrap;align-items:center;gap:var(--e1) var(--e3)}
.falha-cab .gate{font-family:var(--fonte-mono);font-size:var(--t14);font-weight:var(--peso-medio)}
.falha-cab time{margin-left:auto;font-family:var(--fonte-mono);font-size:var(--t12);color:var(--cor-texto-3);font-variant-numeric:tabular-nums}
.motivo{margin:var(--e2) 0;font-size:var(--t13);overflow-wrap:anywhere}
.falha-meta{display:flex;flex-wrap:wrap;gap:var(--e1) var(--e4);margin:0;font-size:var(--t12);color:var(--cor-texto-2)}
.mais{align-self:flex-start;border:1px solid var(--cor-linha);background:transparent;border-radius:var(--raio-pilula);padding:0 var(--e4);min-height:var(--alvo);font-size:var(--t13);font-weight:var(--peso-medio);cursor:pointer}
.mais:hover{background:var(--cor-superficie-2)}.mais:active{background:var(--cor-linha)}
/* Saúde dos gates: G1 a G9 e W1 a W3, último estado de cada um no período */
.saude{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0 var(--e4);margin:0;padding:0;list-style:none}
.celula{display:flex;flex-direction:column;gap:var(--e05);min-width:0;padding:var(--e2) 0 var(--e3);border-top:1px solid var(--cor-linha-suave)}
.celula b,.celula a{font-family:var(--fonte-mono);font-size:var(--t13);font-weight:var(--peso-medio)}
.celula a{align-self:flex-start}
.celula .est{display:flex;align-items:flex-start;gap:var(--e1);font-size:var(--t12);line-height:var(--e4);color:var(--cor-texto-2);min-width:0}
.celula .est svg{width:var(--icone);height:var(--icone);flex:none}
.celula .taxa{font-family:var(--fonte-mono);font-size:var(--t11);color:var(--cor-texto-3)}
.celula.ok .est svg{color:var(--cor-ok)}.celula.aviso .est svg{color:var(--cor-aviso)}.celula.neutro .est svg{color:var(--cor-texto-3)}
.celula.falha{border-color:var(--cor-falha)}.celula.falha .est svg{color:var(--cor-falha)}
.celula .est.sim{color:var(--cor-texto-3)}.celula .est.sim svg{color:var(--cor-texto-3)}
/* Gráficos: traço fino, pontos medidos, só tokens que já existiam */
.topo{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--vao);align-items:end}
.graf h2,.graf h3{font-size:var(--t16);font-weight:var(--peso-medio)}
.graf h3{font-size:var(--t14)}
.graf .legenda{margin-top:var(--e3)}
.graf.cartao .fonte{margin-top:auto;padding-top:var(--e4)}
.graf .area{margin-top:var(--e3);min-width:0}
.c-erro{margin-top:var(--e6);min-width:0}
.c-erro .fonte{margin-top:var(--e2)}
.plano{display:block;width:100%;overflow:visible}
.plano text{fill:var(--cor-texto-3);font-family:var(--fonte-mono);font-size:var(--t12);font-variant-numeric:tabular-nums}
.plano text.forte{fill:var(--cor-texto)}
.plano .gl{stroke:var(--cor-linha-suave)}
.plano .guia{stroke:var(--cor-texto-3)}
.plano .ok{fill:var(--cor-ok)}.plano .falha{fill:var(--cor-falha)}.plano .simulado{fill:var(--cor-simulado)}.plano .outro{fill:var(--cor-texto-3)}
.plano .pts{fill:url(#pontos)}
.plano .aro{fill:none;stroke-width:1.5}
.plano .aro.falha{stroke:var(--cor-falha)}.plano .aro.simulado{stroke:var(--cor-simulado);stroke-dasharray:3 2}
.etapas{margin-top:auto;padding-top:var(--e4);border-top:1px solid var(--cor-linha-suave)}
.etapas[hidden]{display:none}
details.numeros,details.antigas{font-size:var(--t13);font-variant-numeric:tabular-nums}
.rolagem-x{overflow-x:auto;max-width:100%}
.rolagem-x .tabela td{white-space:nowrap}
.rolagem-x .tabela td:nth-child(3){white-space:normal;min-width:12rem}
details.numeros summary,details.antigas summary{display:flex;align-items:center;gap:var(--e2);min-height:var(--alvo);cursor:pointer;font-weight:var(--peso-medio);list-style:none}
details.numeros summary::-webkit-details-marker,details.antigas summary::-webkit-details-marker{display:none}
details.numeros summary .seta,details.antigas summary .seta{width:var(--icone);height:var(--icone);color:var(--cor-texto-3);transform:rotate(-90deg)}
details[open]>summary .seta{transform:none}
/* Reprovações antigas, sem motivo (histórico anterior à base): agrupadas */
.antigas ul{list-style:none;margin:0;padding:0;font-size:var(--t12)}
.antigas li{display:flex;flex-wrap:wrap;align-items:baseline;gap:var(--e1) var(--e3);padding:var(--e2) 0;border-top:1px solid var(--cor-linha-suave)}
.antigas li .gate{font-family:var(--fonte-mono);font-weight:var(--peso-medio)}
.antigas li time{font-family:var(--fonte-mono);color:var(--cor-texto-3)}
/* Tabelas */
.rolagem{max-height:var(--tabela-altura);overflow:auto;margin:0 calc(-1 * var(--e2));padding:0 var(--e2);border-radius:var(--raio-pequeno)}
.tabela{width:100%;border-collapse:collapse;font-size:var(--t13)}
.tabela th{text-align:left;font-weight:var(--peso-normal);font-size:var(--t12);color:var(--cor-texto-3);padding:0 var(--e2) var(--e2);border-bottom:1px solid var(--cor-linha)}
.rolagem .tabela thead{position:sticky;top:0;background:var(--cor-superficie);z-index:1}
.tabela td{padding:0 var(--e2);height:var(--alvo);border-bottom:1px solid var(--cor-linha-suave);vertical-align:middle}
.tabela td.n,.tabela th.n{text-align:right;font-family:var(--fonte-mono);font-variant-numeric:tabular-nums}
.tabela tbody th{text-align:left;font-family:var(--fonte-mono);font-weight:var(--peso-medio);padding:0 var(--e2);height:var(--alvo);border-bottom:1px solid var(--cor-linha-suave);color:var(--cor-texto);font-size:var(--t13)}
.deploys tbody tr{cursor:pointer}
.deploys tbody tr:hover{background:var(--cor-superficie-2)}
.deploys tbody tr[aria-current=true]{background:var(--cor-superficie-2);box-shadow:var(--sombra-selecao)}
.sel{border:0;background:none;padding:0;min-height:var(--alvo);font-family:var(--fonte-mono);font-size:var(--t13);cursor:pointer;text-align:left;text-decoration:underline;text-decoration-color:var(--cor-texto-3);text-underline-offset:4px;font-variant-numeric:tabular-nums}
.sel:hover{text-decoration-color:currentColor}
/* IA */
.kv{display:grid;grid-template-columns:repeat(auto-fit,minmax(12rem,1fr));gap:var(--e4);margin:0}
.kv dt{font-size:var(--t12);color:var(--cor-texto-2)}
.kv dd{margin:var(--e1) 0 0;font-size:var(--t32);font-weight:var(--peso-leve);letter-spacing:var(--letra-titulo);font-variant-numeric:tabular-nums}
.kv dd small{display:block;font-size:var(--t12);letter-spacing:0;font-weight:var(--peso-normal);color:var(--cor-texto-2)}
@media (min-width:1181px){.c-gates .saude{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:1180px){
.grade{grid-template-columns:repeat(2,minmax(0,1fr))}
.s4,.c-dur{grid-column:span 2}.r2{grid-row:auto}
.topo{grid-template-columns:minmax(0,1fr);gap:0}
}
@media (max-width:760px){
.pagina{padding:max(var(--e4),env(safe-area-inset-top)) max(var(--e3),env(safe-area-inset-right)) var(--e8) max(var(--e3),env(safe-area-inset-left))}
.grade{grid-template-columns:minmax(0,1fr);gap:var(--e3)}
.s2,.s4,.c-dur{grid-column:auto}
.cartao{padding:var(--e4);border-radius:var(--raio-interno)}
.data{margin-top:var(--e6)}
.split{flex-direction:column;align-items:stretch}
.split .anel{align-self:center}
.grande{font-size:var(--t32)}
.saude{grid-template-columns:repeat(2,minmax(0,1fr))}
.rolagem{max-height:none;overflow:visible}
.deploys table,.deploys tbody{display:block;width:100%}
.deploys thead{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.deploys tbody tr{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:0 var(--e3);padding:var(--e2) 0;border-bottom:1px solid var(--cor-linha-suave)}
.deploys tbody td{border:0;padding:0;height:auto}
.deploys td.c-res{grid-column:2;grid-row:1;align-self:center}
.deploys td.c-ver{grid-column:1/-1}
.deploys td.c-dur,.deploys td.c-err{grid-row:3;font-size:var(--t12);color:var(--cor-texto-2)}
.deploys td.c-dur{grid-column:1;text-align:left}
.deploys td.c-err{grid-column:2;text-align:right}
.deploys td.c-dur::before{content:"Duração "}
.deploys td.c-err::before{content:"Erro máximo "}
.deploys td.vazio{grid-column:1/-1}
.linha li{grid-template-columns:var(--coluna-hora-celular) var(--e6) minmax(0,1fr);gap:0 var(--e2)}
.linha li::before{left:calc(var(--coluna-hora-celular) + var(--e2) + var(--e3) - 1px)}
}
@media (prefers-reduced-motion:no-preference){
.periodo button,.deploys tbody tr{transition:background-color 120ms ease,color 120ms ease}
.abre .seta,summary .seta{transition:transform 160ms ease}
.entra .anel .arco{transition:stroke-dasharray 900ms var(--curva)}
.entra .barras g.dia rect.seg{transform-box:fill-box;transform-origin:50% 100%;animation:sobe 600ms var(--curva) backwards;animation-delay:calc(var(--k) * 30ms)}
@keyframes sobe{from{transform:scaleY(0)}}
}
@media (forced-colors:active){.chip,.marco,.selo,.celula,.periodo button[aria-pressed=true]{border:1px solid CanvasText}.chip.simulado{border-style:dashed}.anel .arco{stroke:Highlight}}
`;

const LOGO = `<svg class="logo" viewBox="0 0 32 32" aria-hidden="true" focusable="false"><path class="traco" d="M5 16h22" stroke-width="2" stroke-linecap="round"/><circle class="bola" cx="6" cy="16" r="4"/><circle class="bola" cx="16" cy="16" r="4"/><circle class="bola-acento" cx="26" cy="16" r="5"/></svg>`;

const SETA = `<svg class="seta" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

export const LOGIN_HTML = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Esteira: entrar</title><style>${BASE}
main{min-height:100vh;display:grid;place-items:center;padding:var(--e4)}
form::before{${CANTOS}}
form{position:relative;width:100%;max-width:24rem;background:var(--cor-superficie);border-radius:var(--raio-cartao);padding:var(--e8) var(--e6);display:grid;gap:var(--e3)}
h1{font-size:var(--t20)}
p{margin:0;color:var(--cor-texto-2);font-size:var(--t14)}
label{font-size:var(--t13);font-weight:var(--peso-medio);margin-top:var(--e2)}
input{font:inherit;font-size:var(--t16);padding:0 var(--e4);min-height:var(--alvo-grande);border:1px solid var(--cor-linha);border-radius:var(--raio-interno);background:var(--cor-superficie-2);color:var(--cor-texto)}
input:focus{outline:2px solid var(--cor-acento);outline-offset:2px}
.entrar{margin-top:var(--e2);font-size:var(--t15);font-weight:var(--peso-forte);min-height:var(--alvo-grande);border:0;border-radius:var(--raio-pilula);background:var(--cor-claro);color:var(--cor-sobre-claro);cursor:pointer}
.entrar:hover{background:var(--cor-claro-hover)}.entrar:active{color:var(--cor-sobre-claro);background:var(--cor-claro)}
.erro{margin:0;padding:var(--e2) var(--e3);border:1px solid var(--cor-falha);border-radius:var(--raio-interno);color:var(--cor-texto);font-size:var(--t14)}
</style></head>
<body><main><form method="post" action="/login"><div class="marca">${LOGO}<h1>Esteira agêntica</h1></div><p>Painel privado da esteira. Entre com a senha do dono.</p><!--erro-->
<label for="password">Senha</label><input id="password" name="password" type="password" autocomplete="current-password" required autofocus><button class="entrar" type="submit">Entrar</button></form></main></body></html>`;

export const APP_JS = `'use strict';
(function () {
  var days = 30, selected = null, escolhido = false, deploysCache = [], ultimaBarra = null, primeira = true, incAnterior = null;
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, attrs, children) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { if (k === 'text') e.textContent = attrs[k]; else e.setAttribute(k, attrs[k]); });
    (children || []).forEach(function (c) { if (c !== null && c !== undefined && c !== '') e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  var NS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs) { var e = document.createElementNS(NS, tag); Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); }); return e; }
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
    var s = svg('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' });
    s.appendChild(svg('path', { d: PATHS[kind] || PATHS.neutro, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    return s;
  }
  function seta() { var s = svg('svg', { class: 'seta', viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' }); s.appendChild(svg('path', { d: 'M4 6l4 4 4-4', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })); return s; }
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
  function selo(id, cls, text, title) { var s = $(id); s.className = 'selo ' + (cls || ''); s.textContent = text || ''; if (title) s.title = title; else s.removeAttribute('title'); }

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
  function pct(r) { return r === null || r === undefined ? '–' : n(r * 100, 1) + '\\u00a0%'; }
  function short(sha) { return sha ? String(sha).slice(0, 7) : '–'; }
  function plural(k, um, varios) { return n(k, 0) + ' ' + (k === 1 ? um : varios); }
  function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
  function safeUrl(u) { try { var x = new URL(u); return x.protocol === 'https:' ? x.href : null; } catch (e) { return null; } }
  function sep() { return el('span', { class: 'sep', 'aria-hidden': 'true', text: '/' }); }
  function juntar(partes) { var out = []; partes.forEach(function (p, i) { if (i) out.push(sep()); out.push(p); }); return out; }
  function get(path, d) {
    return fetch(path + (path.indexOf('?') < 0 ? '?' : '&') + 'days=' + (d || days), { credentials: 'same-origin' }).then(function (r) {
      if (r.status === 401) { location.href = '/login'; throw new Error('401'); }
      if (!r.ok) throw new Error('HTTP ' + r.status + ' em ' + path);
      return r.json();
    });
  }
  function falhou(x) { return x.rollback || x.result === 'failure' || x.result === 'aborted'; }

  // ---- Manchete: o estado em palavras e o número principal no acento
  function renderManchete(d, deploys) {
    var t = d.totals, m = d.metrics, inc = t.open_incident, real = t.deployments, passaram = real - t.failure;
    var estado, numero, cls = '';
    if (inc) { estado = 'Incidente aberto.'; numero = 'Desde ' + fmtTime(inc.since) + '.'; cls = 'falha'; }
    else if (!real) { estado = 'Nenhum deploy real nos últimos ' + d.window_days + ' dias.'; numero = days < 90 ? 'Escolha 90 dias para ver mais.' : ''; }
    else { estado = m.change_failure_rate.class === 'baixa' ? 'Esteira instável.' : 'Esteira saudável.'; numero = n(passaram, 0) + ' de ' + plural(real, 'deploy passou.', 'deploys passaram.'); }
    $('m-estado').textContent = estado;
    var em = $('m-numero'); em.textContent = numero; em.className = cls;
    var l = m.lead_time_for_changes, r = m.time_to_restore, ult = deploys[0];
    $('fatos').replaceChildren.apply($('fatos'), juntar([
      el('span', {}, ['Lead time ', el('b', { text: l.median_hours === null ? '–' : fmtDur(l.median_hours * 3600) })]),
      el('span', {}, r.median_minutes === null ? ['MTTR ', el('b', { text: '–' }), ' sem falha real'] : ['MTTR ', el('b', { text: fmtDur(r.median_minutes * 60) })]),
      el('span', {}, ['Último deploy ', el('b', { text: ult ? fmtTime(ult.started_at || ult.finished_at) : '–' })])
    ]));
    // role=alert só quando o incidente muda (não a cada recarga de 5 min)
    var key = inc ? String(inc.since) + String(inc.deployment_id) : '';
    var novo = key !== incAnterior; incAnterior = key;
    var box = $('alerta');
    if (!inc) { box.replaceChildren(); return; }
    if (!novo && box.firstChild) return;
    box.replaceChildren(el('p', { class: 'alerta', role: 'alert' }, [icon('aviso'), 'Incidente aberto desde ' + fmtTime(inc.since) + ' no deploy ' + inc.deployment_id + '. Veja a linha do tempo abaixo.']));
  }

  // ---- DORA: anel (deploys reais sem falha) e lista das quatro métricas
  var NIVEIS = { baixa: 1, 'média': 2, alta: 3, elite: 4 };
  function anel(valor, centro, legenda) {
    var w = el('div', { class: 'anel', role: 'img', 'aria-label': legenda });
    var s = svg('svg', { viewBox: '0 0 100 100', 'aria-hidden': 'true', focusable: 'false' });
    s.appendChild(svg('circle', { class: 'trilho', cx: '50', cy: '50', r: '44' }));
    var arco = svg('circle', { class: 'arco', cx: '50', cy: '50', r: '44', pathLength: '100', transform: 'rotate(-90 50 50)', 'stroke-dasharray': (primeira ? 0 : valor) + ' 100' });
    if (valor > 0) s.appendChild(arco);
    w.appendChild(s);
    w.appendChild(el('div', { class: 'centro', 'aria-hidden': 'true' }, centro));
    if (primeira && valor > 0) requestAnimationFrame(function () { requestAnimationFrame(function () { arco.setAttribute('stroke-dasharray', valor.toFixed(1) + ' 100'); }); });
    return w;
  }
  function metrica(rotulo, valor, unidade, base) {
    return el('div', { class: 'metrica' }, [el('dt', {}, [rotulo, el('span', { class: 'base', text: base })]), el('dd', {}, [valor, unidade ? el('small', { text: unidade }) : null])]);
  }
  function nivelTxt(cls, sample) {
    if (sample && sample.small && cls !== 'sem dados') return 'amostra pequena';
    return NIVEIS[cls] ? cls : 'sem dados';
  }
  function renderDora(d) {
    var m = d.metrics, t = d.totals, f = m.deployment_frequency, l = m.lead_time_for_changes, c = m.change_failure_rate, r = m.time_to_restore;
    var sm = d.simulated || { deployments: 0, rollback: 0 }, sample = d.sample || null;
    var obs = plural(Math.max(1, Math.floor(f.observed_days || 0)), 'dia observado', 'dias observados');
    var freq = f.per_day === null ? ['–', ''] : f.per_day >= 1 ? [n(f.per_day, 1), 'por dia'] : [n(f.per_week, 1), 'por semana'];
    var lead = l.median_hours === null ? null : durParts(l.median_hours * 3600);
    var rest = r.median_minutes === null ? null : durParts(r.median_minutes * 60);
    var semFalha = c.percent === null ? null : Math.max(0, 100 - c.percent);
    $('dora-anel').replaceChildren(anel(semFalha || 0,
      semFalha === null ? [el('p', { class: 'grande', text: '–' }), el('span', { text: 'sem deploys reais' })]
        : [el('p', { class: 'grande' }, [n(semFalha, 0), el('small', { text: '%' })]), el('span', { text: 'dos deploys reais sem falha' })],
      semFalha === null ? 'Sem deploys reais no período' : n(semFalha, 1) + ' % dos deploys reais sem falha'));
    var nada = !t.deployments, semReal = 'Sem deploys reais no período';
    $('dora').replaceChildren(nada ? metrica('Frequência de deploy', '–', '', semReal) :
      metrica('Frequência de deploy', freq[0], freq[1], cap(nivelTxt(f.class, sample)) + ', ' + plural(t.success, 'deploy real com sucesso', 'deploys reais com sucesso') + ' em ' + obs),
      nada ? metrica('Lead time, mediana', '–', '', semReal) : metrica('Lead time, mediana', lead ? lead[0] : '–', lead ? lead[1] : '', cap(nivelTxt(l.class, sample)) + ', ' + plural(l.samples, 'amostra', 'amostras') + ' de commit até produção'),
      nada ? metrica('Taxa de falha', '–', '', semReal) : metrica('Taxa de falha', c.percent === null ? '–' : n(c.percent, 1), c.percent === null ? '' : '%', cap(nivelTxt(c.class, sample)) + ', ' + plural(t.failure, 'falha', 'falhas') + ' em ' + plural(t.deployments, 'deploy real', 'deploys reais')),
      nada ? metrica('Restauração, mediana', '–', '', semReal) : metrica('Restauração, mediana', rest ? rest[0] : '–', rest ? rest[1] : '', r.samples ? cap(nivelTxt(r.class, sample)) + ', ' + plural(r.samples, 'restauração medida', 'restaurações medidas') : 'Sem falha real para restaurar')
    );
    $('dora-janela').textContent = 'Últimos ' + d.window_days + ' dias, só deploys reais';
    if (nada) { selo('r-dora', 'neutro', 'Sem dados'); $('dora-amostra').hidden = true; $('dora-amostra').replaceChildren(); }
    else if (sample && sample.small) {
      selo('r-dora', 'neutro', 'Amostra pequena', sample.label);
      $('dora-amostra').replaceChildren(el('strong', { text: cap(sample.label) }), '. O nível Elite, Alta, Média ou Baixa aparece a partir de ' + sample.min_days + ' dias observados e ' + sample.min_real_deploys + ' deploys reais.');
      $('dora-amostra').hidden = false;
    } else {
      var pior = ['elite', 'alta', 'média', 'baixa'].filter(function (k) { return [f.class, l.class, c.class, r.class].indexOf(k) >= 0; }).pop();
      selo('r-dora', pior === 'baixa' ? 'aviso' : pior ? 'ok' : 'neutro', pior ? 'Nível ' + pior : 'Sem dados', 'Nível mais baixo entre as quatro métricas');
      $('dora-amostra').hidden = true; $('dora-amostra').replaceChildren();
    }
    var simRb = sm.rollback ? plural(sm.rollback, 'rollback de teste', 'rollbacks de teste') : null;
    $('dora-nota').replaceChildren(sm.deployments ? simChip() : '', sm.deployments ? ' ' + plural(sm.deployments, 'deploy simulado', 'deploys simulados') + (simRb ? ', ' + simRb : '') + ', fora das métricas' : '');
    $('dora-nota').hidden = !sm.deployments;
  }

  // ---- Barras dos últimos 14 dias, a partir dos deploys que a API já devolve
  var CATS = [['ok', 'Sucesso'], ['falha', 'Falha real'], ['simulado', 'Simulado'], ['outro', 'Sem desfecho']];
  function catDe(x) { if (x.simulated) return 'simulado'; if (falhou(x)) return 'falha'; return x.result === 'success' ? 'ok' : 'outro'; }
  function chaveDia(d) { return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()); }
  function renderBarras(lista, agoraIso) {
    ultimaBarra = [lista, agoraIso];
    var agora = new Date(agoraIso), dias = [], idx = {};
    for (var i = 13; i >= 0; i--) { var dd = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate() - i); idx[chaveDia(dd)] = dias.length; dias.push({ d: dd, ok: 0, falha: 0, simulado: 0, outro: 0 }); }
    lista.forEach(function (x) { var t = x.started_at || x.finished_at; if (!t) return; var k = idx[chaveDia(new Date(t))]; if (k !== undefined) dias[k][catDe(x)]++; });
    var tot = { ok: 0, falha: 0, simulado: 0, outro: 0 };
    dias.forEach(function (x) { CATS.forEach(function (c) { tot[c[0]] += x[c[0]]; }); });
    var total = tot.ok + tot.falha + tot.simulado + tot.outro, hoje = dias[13];
    $('barras-total').replaceChildren(n(total, 0), el('small', { text: total === 1 ? 'deploy em 14 dias' : 'deploys em 14 dias' }));
    $('barras-sub').textContent = total ? plural(tot.falha, 'falha real', 'falhas reais') + ', ' + plural(tot.simulado, 'simulado', 'simulados') : 'Nenhum deploy nos últimos 14 dias';
    var nh = hoje.ok + hoje.falha + hoje.simulado + hoje.outro;
    selo('r-barras', hoje.falha ? 'falha' : nh ? 'ok' : 'neutro', 'Hoje ' + n(nh, 0));
    var box = $('barras'), W = Math.max(240, box.clientWidth || 600), H = 148, pl = 22, pb = 20, pt = 8, iw = W - pl, ih = H - pb - pt;
    var mx = 0; dias.forEach(function (x) { mx = Math.max(mx, x.ok + x.falha + x.simulado + x.outro); });
    mx = Math.max(2, mx + (mx % 2));
    var y = function (v) { return pt + ih * (1 - v / mx); };
    var s = svg('svg', { class: 'barras', width: String(W), height: String(H), viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Deploys por dia nos últimos 14 dias: ' + plural(total, 'deploy', 'deploys') + ', ' + plural(tot.falha, 'falha real', 'falhas reais') + ', ' + plural(tot.simulado, 'simulado', 'simulados') + '. Hoje ' + n(nh, 0) + '.' });
    // sucesso desenhado como pontos medidos (Vantage); falha e simulado ficam sólidos
    var trama = svg('pattern', { id: 'pontos', width: '4', height: '4', patternUnits: 'userSpaceOnUse' });
    trama.appendChild(svg('circle', { class: 'medido', cx: '2', cy: '2', r: '1.4' }));
    var defs = svg('defs', {}); defs.appendChild(trama); s.appendChild(defs);
    [mx, mx / 2].forEach(function (v) {
      s.appendChild(svg('line', { class: 'gl', x1: String(pl), x2: String(W), y1: String(y(v)), y2: String(y(v)) }));
      var tx = svg('text', { x: String(pl - 6), y: String(y(v) + 3.5), 'text-anchor': 'end' }); tx.textContent = n(v, 0); s.appendChild(tx);
    });
    s.appendChild(svg('line', { class: 'gl', x1: String(pl), x2: String(W), y1: String(y(0)), y2: String(y(0)) }));
    var bw = iw / 14, gap = Math.min(8, bw * 0.32), w = Math.max(2, bw - gap);
    dias.forEach(function (x, i) {
      var x0 = pl + bw * i + gap / 2, g = svg('g', { class: 'dia', style: '--k:' + i }), acc = 0;
      if (i === 13) g.appendChild(svg('rect', { class: 'moldura', x: String(x0 - 3), y: String(pt - 4), width: String(w + 6), height: String(ih + 8), rx: '2' }));
      CATS.forEach(function (c) {
        var v = x[c[0]]; if (!v) return;
        var a = y(acc), b = y(acc + v); acc += v;
        // 2 px de fundo entre segmentos empilhados
        g.appendChild(svg('rect', { class: 'seg ' + c[0], x: x0.toFixed(1), y: b.toFixed(1), width: w.toFixed(1), height: Math.max(1, a - b - (acc > v ? 2 : 0)).toFixed(1), rx: '1' }));
      });
      var nd = x.ok + x.falha + x.simulado + x.outro;
      var tt = svg('title', {}); tt.textContent = (i === 13 ? 'Hoje, ' : '') + dia(x.d) + ': ' + (nd ? CATS.filter(function (c) { return x[c[0]]; }).map(function (c) { return n(x[c[0]], 0) + ' ' + c[1].toLowerCase(); }).join(', ') : 'nenhum deploy');
      g.appendChild(svg('rect', { class: 'alvo-dia', x: String(pl + bw * i), y: String(pt), width: String(bw), height: String(ih) }));
      g.appendChild(tt);
      s.appendChild(g);
    });
    [[0, dia(dias[0].d)], [7, dia(dias[7].d)], [13, 'hoje']].forEach(function (p) {
      var tx = svg('text', { x: String(pl + bw * (p[0] + 0.5)), y: String(H - 4), 'text-anchor': p[0] === 13 ? 'end' : 'middle', class: p[0] === 13 ? 'hoje' : '' });
      if (p[0] === 13) tx.setAttribute('x', String(W));
      tx.textContent = p[1]; s.appendChild(tx);
    });
    box.replaceChildren(s);
    var leg = CATS.filter(function (c) { return tot[c[0]]; });
    $('barras-legenda').replaceChildren.apply($('barras-legenda'), leg.map(function (c) { return el('li', {}, [el('i', { class: c[0], 'aria-hidden': 'true' }), c[1]]); }));
    $('barras-tabela').replaceChildren.apply($('barras-tabela'), dias.map(function (x, i) {
      return el('tr', {}, [el('th', { scope: 'row', text: (i === 13 ? 'Hoje, ' : '') + dia(x.d) }), el('td', { class: 'n', text: String(x.ok) }), el('td', { class: 'n', text: String(x.falha) }), el('td', { class: 'n', text: String(x.simulado) }), el('td', { class: 'n', text: String(x.outro) })]);
    }));
  }

  // ---- Gráficos: só leem o que load() já buscou
  var DESENHOS = {};
  function desenhar(id, f) { DESENHOS[id] = f; f(); }
  function tela(id, H, rotulo) {
    var W = Math.max(220, $(id).clientWidth || 600), s = svg('svg', { class: 'plano', width: String(W), height: String(H), viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': rotulo });
    $(id).replaceChildren(s);
    return { s: s, W: W };
  }
  function txt(s, x, y, t, cls, anc) { var e = svg('text', { x: x.toFixed(1), y: y.toFixed(1), 'text-anchor': anc || 'start', class: cls || '' }); e.textContent = t; s.appendChild(e); return e; }
  function fio(s, x1, y1, x2, y2, cls) { s.appendChild(svg('line', { class: cls || 'gl', x1: x1.toFixed(1), y1: y1.toFixed(1), x2: x2.toFixed(1), y2: y2.toFixed(1) })); }
  function dica(e, t) { var tt = svg('title', {}); tt.textContent = t; e.appendChild(tt); return e; }
  function faixa(s, x, y, w, h, cls, t) { s.appendChild(dica(svg('rect', { class: cls, x: x.toFixed(1), y: y.toFixed(1), width: Math.max(1, w).toFixed(1), height: String(h) }), t)); }
  function legenda(id, chaves) { $(id).replaceChildren.apply($(id), CATS.filter(function (c) { return chaves[c[0]]; }).map(function (c) { return el('li', {}, [el('i', { class: c[0], 'aria-hidden': 'true' }), c[1]]); })); }
  function semDados(id, t) { $(id).replaceChildren(el('p', { class: 'vazio', text: t })); }

  // Taxa de erro: um ponto por deploy medido, no tempo
  function graficoErro(lista, agoraIso) {
    var med = lista.filter(function (d) { return typeof d.max_error_rate === 'number' && (d.started_at || d.finished_at); });
    var fora = lista.length - med.length, tem = {}, pico = null, picoReal = null;
    med.forEach(function (d) { tem[catDe(d)] = 1; if (!pico || d.max_error_rate > pico.max_error_rate) pico = d; if (!d.simulated && (picoReal === null || d.max_error_rate > picoReal)) picoReal = d.max_error_rate; });
    legenda('erro-legenda', tem);
    $('erro-sub').textContent = med.length ? (picoReal === null ? 'Só deploys simulados medidos' : 'Pico real de ' + pct(picoReal)) + (pico.simulated ? ', simulado de ' + pct(pico.max_error_rate) : '') + (fora ? '; ' + plural(fora, 'deploy', 'deploys') + ' sem medição' : '') : '';
    if (!med.length) { semDados('g-erro', 'Nenhum deploy com taxa de erro medida neste período'); return; }
    var H = 128, t = tela('g-erro', H, 'Taxa de erro de ' + plural(med.length, 'deploy medido', 'deploys medidos') + '. ' + $('erro-sub').textContent + '.'), s = t.s, pl = 38, pt = 8, ih = H - 30;
    var quando = function (d) { return Date.parse(d.started_at || d.finished_at); };
    var t0 = Math.min.apply(null, med.map(quando)), t1 = Math.max(Date.parse(agoraIso), t0 + 3600000), mx = Math.max(0.1, Math.ceil(pico.max_error_rate * 10) / 10);
    var X = function (v) { return pl + 6 + (t.W - pl - 12) * (v - t0) / (t1 - t0); }, Y = function (v) { return pt + ih * (1 - v / mx); };
    [0, mx / 2, mx].forEach(function (v) { fio(s, pl, Y(v), t.W, Y(v)); txt(s, pl - 6, Y(v) + 4, n(v * 100, 0) + '\u00a0%', '', 'end'); });
    txt(s, pl, H - 2, dia(new Date(t0))); txt(s, t.W, H - 2, 'hoje', 'forte', 'end');
    med.forEach(function (d) {
      var c = catDe(d);
      s.appendChild(dica(svg('circle', { class: c, cx: X(quando(d)).toFixed(1), cy: Y(d.max_error_rate).toFixed(1), r: c === 'ok' ? '2.5' : '3.5' }), fmtTime(d.started_at || d.finished_at) + ': ' + pct(d.max_error_rate) + ', ' + (d.simulated ? 'simulado' : deployState(d.result, d.rollback)[1].toLowerCase())));
    });
    // chamada do pico: o rótulo vai para o vão livre mais próximo na altura do pico, sem cobrir
    // nenhum ponto; se nenhum vão comporta o texto, fica só o valor no subtítulo
    if (!(pico.max_error_rate > 0)) return;
    var px = X(quando(pico)), py = Y(pico.max_error_rate), rot = pct(pico.max_error_rate) + (pico.simulated ? ' simulado' : ''), larg = rot.length * 7, folga = 14, vao = null;
    var xs = med.filter(function (d) { return Math.abs(Y(d.max_error_rate) - py) < 14; }).map(function (d) { return X(quando(d)); }).concat([pl - folga, t.W + folga]).sort(function (a, b) { return a - b; });
    for (var i = 1; i < xs.length; i++) {
      if (xs[i] - xs[i - 1] < larg + 2 * folga) continue;
      var dir = xs[i - 1] >= px ? 1 : -1, x = dir > 0 ? xs[i - 1] + folga : xs[i] - folga;
      if (!vao || Math.abs(x - px) < Math.abs(vao.x - px)) vao = { x: x, dir: dir };
    }
    if (!vao) return;
    fio(s, px + vao.dir * 5, py, vao.x - vao.dir * 6, py, 'guia');
    txt(s, vao.x, py + 4, rot, 'forte rotulo-pico', vao.dir > 0 ? 'start' : 'end');
  }

  // Duração: quantos deploys em cada faixa de tempo
  var FAIXAS = [['Até 30 s', 30], ['30 s a 1 min', 60], ['1 a 2 min', 120], ['2 a 3 min', 180], ['3 a 10 min', 600], ['Mais de 10 min', Infinity]];
  function graficoDuracao(lista) {
    var com = lista.filter(function (d) { return typeof d.duration_s === 'number'; }), tem = {};
    var linhas = FAIXAS.map(function (f) { return { nome: f[0], ok: 0, falha: 0, simulado: 0, outro: 0, total: 0 }; });
    com.forEach(function (d) { var i = 0; while (d.duration_s >= FAIXAS[i][1]) i++; var c = catDe(d); linhas[i][c]++; linhas[i].total++; tem[c] = 1; });
    var ord = com.map(function (d) { return d.duration_s; }).sort(function (a, b) { return a - b; }), k = ord.length;
    legenda('dur-legenda', tem);
    $('dur-sub').textContent = k ? 'Mediana de ' + fmtDur(k % 2 ? ord[(k - 1) / 2] : (ord[k / 2 - 1] + ord[k / 2]) / 2) + ' em ' + plural(k, 'deploy', 'deploys') : '';
    if (!k) { semDados('g-dur', 'Nenhum deploy com duração neste período'); return; }
    var passo = 44, t = tela('g-dur', passo * FAIXAS.length, 'Duração dos deploys. ' + linhas.map(function (l) { return l.nome + ': ' + l.total; }).join('; ') + '.');
    var mx = Math.max.apply(null, linhas.map(function (l) { return l.total; }));
    linhas.forEach(function (l, i) {
      var y = i * passo, x = 0;
      txt(t.s, 0, y + 14, l.nome); txt(t.s, t.W, y + 14, n(l.total, 0), 'forte', 'end');
      fio(t.s, 0, y + 30, t.W, y + 30);
      CATS.forEach(function (c) { var v = l[c[0]]; if (!v) return; var w = t.W * v / mx; faixa(t.s, x, y + 24, w - 2, 12, c[0] === 'ok' ? 'pts' : c[0], l.nome + ': ' + n(v, 0) + ' ' + c[1].toLowerCase()); x += w; });
    });
  }

  function reprovacoes(g) { return g.failures.concat((g.failures_without_reason || { items: [] }).items); }
  // A API devolve só as mais recentes: até 20 com motivo e 50 sem motivo
  function cortadas(g) { var a = g.failures_without_reason || { count: 0, items: [] }; return g.failures.length >= 20 || a.count > a.items.length; }

  // Reprovações: gate por dia; o aro cresce com a contagem, tracejado quando é simulado
  function graficoDias(g, agoraIso) {
    var qtd = Math.min(14, days), agora = new Date(agoraIso), cols = [], idx = {}, por = {}, tem = {}, total = 0;
    for (var i = qtd - 1; i >= 0; i--) { var d = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate() - i); idx[chaveDia(d)] = cols.length; cols.push(d); }
    reprovacoes(g).forEach(function (f) {
      var c = idx[chaveDia(new Date(f.at || f.time))]; if (c === undefined) return;
      var l = por[f.gate] = por[f.gate] || {}, cel = l[c] = l[c] || { falha: 0, simulado: 0 }, k = f.simulated ? 'simulado' : 'falha';
      cel[k]++; tem[k] = 1; total++;
    });
    var linhas = GATES.filter(function (x) { return por[x]; });
    legenda('dias-legenda', tem);
    $('dias-sub').textContent = total ? plural(total, 'reprovação', 'reprovações') + ' em ' + qtd + ' dias' + (cortadas(g) ? ', só as mais recentes' : '') : '';
    if (!total) { semDados('g-dias', 'Nenhuma reprovação nos últimos ' + qtd + ' dias'); return; }
    var passo = 40, pl = 34, H = linhas.length * passo + 22;
    var t = tela('g-dias', H, 'Reprovações por gate nos últimos ' + qtd + ' dias. ' + linhas.map(function (x) { var a = 0, b = 0; Object.keys(por[x]).forEach(function (c) { a += por[x][c].falha; b += por[x][c].simulado; }); return x + ': ' + a + ' reais, ' + b + ' simuladas'; }).join('; ') + '.');
    var bw = (t.W - pl) / qtd;
    linhas.forEach(function (x, j) {
      var y = j * passo + passo / 2;
      txt(t.s, 0, y + 4, x, 'forte'); fio(t.s, pl, y + passo / 2, t.W, y + passo / 2);
      Object.keys(por[x]).forEach(function (c) {
        var cel = por[x][c], ks = ['falha', 'simulado'].filter(function (k) { return cel[k]; }), cx = pl + bw * (Number(c) + 0.5);
        // real e simulado no mesmo dia: lado a lado; em coluna estreita, só o aro, sem sobrepor
        var teto = Math.min(12, bw / (ks.length * 2) - 1);
        ks.forEach(function (k, q) {
          var ox = ks.length === 2 ? (q ? 1 : -1) * (teto + 1) : 0, rr = Math.max(2.5, Math.min(teto, 6 + 2.2 * Math.sqrt(cel[k])));
          t.s.appendChild(dica(svg('circle', { class: 'aro ' + k, cx: (cx + ox).toFixed(1), cy: y.toFixed(1), r: rr.toFixed(1) }), x + ', ' + dia(cols[c]) + ': ' + plural(cel[k], 'reprovação', 'reprovações') + (k === 'simulado' ? ' de teste' : '')));
          if (rr >= 7) txt(t.s, cx + ox, y + 4, String(cel[k]), 'forte', 'middle');
        });
      });
    });
    [0, Math.floor(qtd / 2)].forEach(function (c) { txt(t.s, pl + bw * (c + 0.5), H - 4, dia(cols[c]), '', 'middle'); });
    txt(t.s, t.W, H - 4, 'hoje', 'forte', 'end');
  }

  // Execuções: aprovadas em pontos, reprovadas sólidas; simuladas separadas das reais
  function graficoExecucoes(g) {
    var sim = {}, tem = {}, tot = 0, rep = 0;
    reprovacoes(g).forEach(function (f) { if (f.simulated) sim[f.gate] = (sim[f.gate] || 0) + 1; });
    var linhas = g.gates.filter(function (x) { return x.total; });
    linhas.forEach(function (x) { tot += x.total; rep += x.fail; });
    $('exec-sub').textContent = tot ? plural(tot, 'execução', 'execuções') + ', ' + plural(rep, 'reprovação', 'reprovações') + (cortadas(g) ? '; simuladas separadas só entre as mais recentes' : '') : '';
    if (!tot) { legenda('exec-legenda', {}); semDados('g-exec', 'Nenhuma execução de gate neste período'); return; }
    var passo = 24, pl = 34, pr = 76, t = tela('g-exec', linhas.length * passo, 'Execuções por gate. ' + linhas.map(function (x) { return x.gate + ': ' + x.pass + ' aprovadas de ' + x.total; }).join('; ') + '.');
    var mx = Math.max.apply(null, linhas.map(function (x) { return x.total; })), iw = t.W - pl - pr;
    linhas.forEach(function (x, i) {
      var y = i * passo, px = pl, s0 = Math.min(x.fail, sim[x.gate] || 0);
      txt(t.s, 0, y + 18, x.gate, 'forte'); txt(t.s, t.W, y + 18, n(x.pass, 0) + ' de ' + n(x.total, 0), '', 'end');
      [['ok', x.pass, 'aprovadas'], ['falha', x.fail - s0, 'reprovadas'], ['simulado', s0, 'reprovadas de teste'], ['outro', x.warn + x.skip, 'com aviso ou puladas']].forEach(function (c) {
        if (!c[1]) return; tem[c[0]] = 1;
        var w = iw * c[1] / mx; faixa(t.s, px, y + 8, w - 2, 12, c[0] === 'ok' ? 'pts' : c[0], x.gate + ': ' + n(c[1], 0) + ' ' + c[2]); px += w;
      });
    });
    var nomes = { ok: 'Aprovada', falha: 'Reprovada', simulado: 'Reprovada em teste', outro: 'Aviso ou pulada' };
    $('exec-legenda').replaceChildren.apply($('exec-legenda'), Object.keys(nomes).filter(function (k) { return tem[k]; }).map(function (k) { return el('li', {}, [el('i', { class: k, 'aria-hidden': 'true' }), nomes[k]]); }));
  }

  // Etapas do deploy com rollback escolhido: quanto tempo cada uma levou
  function graficoEtapas(d) {
    var ini = Date.parse(d.started_at), rb = Date.parse(d.rolled_back_at), rs = Date.parse(d.restored_at), fim = Date.parse(d.finished_at);
    var et = [['Início até o rollback', ini, rb, 'pts'], ['Rollback até restaurar', rb, rs, d.simulated ? 'simulado' : 'falha'], ['Restaurado até o fim', rs, fim, 'pts']].filter(function (e) { return e[2] >= e[1]; });
    var mostra = Boolean(d.rolled_back_at) && et.length > 0;
    $('etapas').hidden = !mostra;
    if (!mostra) { $('g-etapas').replaceChildren(); return; }
    var passo = 40, t0 = et[0][1], t1 = Math.max(et[et.length - 1][2], t0 + 1), seg = function (e) { return fmtDur(Math.round((e[2] - e[1]) / 1000)); };
    var t = tela('g-etapas', passo * et.length, 'Tempo de cada etapa. ' + et.map(function (e) { return e[0] + ': ' + seg(e); }).join('; ') + '.');
    et.forEach(function (e, i) {
      var y = i * passo, X = function (v) { return t.W * (v - t0) / (t1 - t0); };
      txt(t.s, 0, y + 14, e[0]); txt(t.s, t.W, y + 14, seg(e), 'forte', 'end');
      fio(t.s, 0, y + 30, t.W, y + 30); faixa(t.s, Math.min(X(e[1]), t.W - 2), y + 24, X(e[2]) - X(e[1]), 12, e[3], e[0] + ': ' + seg(e));
    });
  }
  var redim = null;
  window.addEventListener('resize', function () { clearTimeout(redim); redim = setTimeout(function () { if (ultimaBarra) renderBarras(ultimaBarra[0], ultimaBarra[1]); Object.keys(DESENHOS).forEach(function (k) { DESENHOS[k](); }); }, 150); });

  // ---- Deploys
  function renderDeploys(r) {
    deploysCache = r.deploys;
    var tb = $('deploys');
    selo('r-deploys', 'neutro', r.deploys.length ? plural(r.deploys.length, 'deploy', 'deploys') : 'Nenhum');
    if (!r.deploys.length) { tb.replaceChildren(el('tr', {}, [el('td', { colspan: '5', class: 'vazio', text: 'Nenhum deploy neste período. Escolha 90 dias para ver mais' })])); showTimeline(null, 'vazio'); return; }
    tb.replaceChildren.apply(tb, r.deploys.map(function (d) {
      var st = deployState(d.result, d.rollback);
      var b = el('button', { type: 'button', class: 'sel', 'aria-controls': 'p-tl', 'aria-label': 'Ver linha do tempo do deploy de ' + fmtTime(d.started_at) + ', ' + st[1] + (d.simulated ? ', simulado' : '') }, [fmtTime(d.started_at)]);
      var tr = el('tr', { 'data-id': d.deployid }, [
        el('td', { class: 'c-ini' }, [b]),
        el('td', { class: 'c-ver' }, [el('span', { class: 'versao', text: d.version || d.deployid }), d.simulated ? ' ' : null, d.simulated ? simChip() : null]),
        el('td', { class: 'c-res' }, [chip(st)]),
        el('td', { class: 'n c-dur', text: fmtDur(d.duration_s) }),
        el('td', { class: 'n c-err', text: pct(d.max_error_rate) })]);
      b.addEventListener('click', function (e) { e.stopPropagation(); openTimeline(d.deployid, 'escolhido'); });
      tr.addEventListener('click', function () { openTimeline(d.deployid, 'escolhido'); });
      return tr;
    }));
    if (escolhido && selected && r.deploys.some(function (d) { return d.deployid === selected; })) { openTimeline(selected, 'mantido'); return; }
    // padrão: o último incidente (rollback ou falha); sem incidente no período, o último deploy
    var inc = r.deploys.filter(falhou)[0];
    openTimeline(inc ? inc.deployid : r.deploys[0].deployid, inc ? 'incidente' : 'ultimo');
  }

  function line(e) {
    var d = e.data || {}, st, tit, body = [];
    switch (e.type) {
      case 'gates.pass':
        st = ['ok', 'Aprovado']; tit = [plural(e.gates.length, 'gate aprovado', 'gates aprovados'), el('span', { class: 'suave', text: e.stage }), chip(st)];
        body.push(el('p', { text: e.gates.map(function (x) { return x.data.gate; }).join(', ') + (e.end !== e.time ? ', até ' + hora(new Date(e.end), true) : '') }));
        var ev0 = safeUrl(e.gates[0].data.evidence_url); if (ev0) body.push(el('p', {}, [el('a', { href: ev0, rel: 'noopener', target: '_blank', text: 'Abrir evidência do run' })]));
        break;
      case 'pipeline.gate.finished':
        st = gateState(d.status); tit = [d.gate + (d.name ? ' ' + d.name : ''), el('span', { class: 'suave', text: d.stage }), chip(st)];
        if (d.reason) body.push(el('p', { text: d.reason }));
        var u = d.evidence_url && safeUrl(d.evidence_url); if (u) body.push(el('p', {}, [el('a', { href: u, rel: 'noopener', target: '_blank', text: 'Abrir evidência do ' + d.gate })]));
        break;
      case 'deploy.started':
        st = ['neutro']; tit = ['Deploy iniciado'];
        body.push(el('p', {}, [(d.version || '') + ' com código ', el('code', { text: short(d.source_commit) }), ', promoção ', el('code', { text: short(d.deploy_commit) })]));
        break;
      case 'deploy.canary.step':
        var m = e.measured || {}; st = analysisState(d.analysis_status); tit = ['Canary ' + d.weight + ' %', chip(st)];
        body.push(el('p', { text: 'Taxa de erro ' + pct(m.error_rate) + ' com limite de ' + pct(d.threshold) + ', /healthz ' + (m.healthz || '–') }));
        break;
      case 'deploy.canary.measured':
        st = ['neutro']; tit = ['Medição do canary ' + d.weight + ' %'];
        body.push(el('p', { text: 'Taxa de erro ' + pct(d.error_rate) + ', /healthz ' + (d.healthz || '–') }));
        break;
      case 'deploy.rollback':
        var o = e.outcome || {}; st = ['rollback', 'Rollback']; tit = ['Rollback automático', chip(st)];
        body.push(el('p', { text: 'Motivo: ' + (d.trigger || '–') + ', taxa de erro ' + pct(o.error_rate) + ' acima do limite de ' + pct(d.threshold) }));
        body.push(el('p', {}, ['Versão ', el('code', { text: d.from_version || '–' }), ' voltou para ', String(d.to_version || '').indexOf(' ') >= 0 ? d.to_version : el('code', { text: d.to_version || '–' }), o.restored_at ? ', restaurada às ' + hora(new Date(o.restored_at), true) : '']));
        if (e.simulated) body.push(el('p', { text: 'Rollback de teste: a falha foi injetada de propósito (FAULT_RATE) e fica fora do DORA' }));
        break;
      case 'deploy.finished':
        st = deployState(d.result, false); tit = ['Deploy finalizado', chip(st)];
        var extra = [];
        if (d.lead_time_s !== null && d.lead_time_s !== undefined) extra.push('lead time ' + fmtDur(d.lead_time_s));
        if (d.restored_at) extra.push('restaurado às ' + hora(new Date(d.restored_at), true));
        if (extra.length) body.push(el('p', { text: cap(extra.join(', ')) }));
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
  var TITULOS = { incidente: 'Último incidente', ultimo: 'Último deploy', escolhido: 'Deploy escolhido', mantido: 'Deploy escolhido', vazio: 'Último incidente' };
  function vazioTl(txt) { return el('li', {}, [el('span'), el('span'), el('p', { class: 'vazio', text: txt })]); }
  function showTimeline(t, modo) {
    $('tl-titulo').textContent = TITULOS[modo] || 'Linha do tempo';
    if (!t) { delete DESENHOS.etapas; $('etapas').hidden = true; selo('r-tl', 'neutro', 'Sem deploys'); $('tl-sub').textContent = ''; $('tl-head').replaceChildren(); $('tl').replaceChildren(vazioTl('Nenhum deploy neste período. Escolha 90 dias para ver mais')); return; }
    var d = t.deploy, st = deployState(d.result, d.rollback);
    selo('r-tl', st[0] === 'andamento' ? 'neutro' : st[0], st[1]);
    $('tl-sub').textContent = (modo === 'ultimo' ? 'Sem incidente no período. ' : '') + 'Iniciado ' + fmtTime(d.started_at || d.finished_at) + (d.duration_s !== null && d.duration_s !== undefined ? ', durou ' + fmtDur(d.duration_s) : '');
    $('tl-head').replaceChildren(d.simulated ? simChip() : '', el('span', { class: 'versao', text: d.version || d.deployid }), el('span', { class: 'suave', text: 'código' }), el('code', { text: short(d.source_commit) }));
    desenhar('etapas', function () { graficoEtapas(d); });
    // ordem causal vem da API (momento do fato; empate: reprovação, rollback, fim): não reordenar aqui
    var items = group(t.timeline.slice());
    $('tl').replaceChildren.apply($('tl'), items.length ? items.map(line) : [vazioTl('Sem eventos para este deploy')]);
  }
  function setHash() { try { history.replaceState(null, '', '#days=' + days + (escolhido && selected ? '&deploy=' + encodeURIComponent(selected) : '')); } catch (e) {} }
  function openTimeline(id, modo) {
    var byUser = modo === 'escolhido';
    selected = id; if (byUser) escolhido = true;
    document.querySelectorAll('#deploys tr').forEach(function (x) { if (x.getAttribute('data-id') === id) x.setAttribute('aria-current', 'true'); else x.removeAttribute('aria-current'); });
    if (byUser) setHash();
    fetch('/api/deploys/' + encodeURIComponent(id), { credentials: 'same-origin' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(function (t) {
      if (selected !== id) return;
      showTimeline(t, modo);
      if (byUser) { abrir($('sec-tl'), true); $('sec-tl').focus({ preventScroll: true }); $('sec-tl').scrollIntoView({ block: 'start' }); }
    }).catch(function (e) { $('tl').replaceChildren(vazioTl('Não foi possível carregar a linha do tempo (' + e.message + '). Tente de novo')); });
  }

  // ---- Gates: grade de saúde (12 gates reais), tabela, reprovações com motivo e antigas
  var GATES = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9', 'G10', 'W1', 'W2', 'W3'];
  // Grade de saúde: o ÚLTIMO estado REAL de cada gate no período (last_real de /api/gates).
  // Se o último evento do gate foi simulado (falha injetada), a célula mostra o selo Simulado em
  // neutro e, ao lado, o último estado real; o resumo conta só os reais.
  function ultimoEstado(x) {
    if (!x || !x.ran) return ['neutro', 'Sem execução'];
    return gateState(x.status);
  }
  function renderGates(g) {
    var por = {};
    g.gates.forEach(function (x) { por[x.gate] = x; });
    var antigas = g.failures_without_reason || { count: 0, items: [] };
    var vazio = function (id) { return { gate: id, ran: false }; };
    var last = g.last || GATES.map(vazio);
    var reais = {}; (g.last_real || last.filter(function (x) { return !x.simulated; })).forEach(function (x) { reais[x.gate] = x; });
    var aprovados = 0, rodaram = 0, reprovados = 0;
    var linhas = last.map(function (ul) {
      var x = reais[ul.gate] || vazio(ul.gate), sim = ul.ran && ul.simulated ? ul : null;
      return { gate: ul.gate, real: x, sim: sim };
    });
    $('saude').replaceChildren.apply($('saude'), linhas.map(function (l) {
      var x = l.real, st = ultimoEstado(x), quando = x.ran ? fmtTime(x.at || x.time) : 'no período';
      if (x.ran) { rodaram++; if (x.status === 'pass') aprovados++; if (x.status === 'fail') reprovados++; }
      var desc = l.gate + ': ' + (x.ran ? 'último estado real ' + st[1].toLowerCase() + ' em ' + quando + (x.stage ? ', estágio ' + x.stage : '') + (x.reason ? '. Motivo: ' + x.reason : '. Sem motivo registrado') : 'sem execução real no período') +
        (l.sim ? '. Último evento simulado (falha injetada, fora da conta) em ' + fmtTime(l.sim.at || l.sim.time) + ': ' + gateState(l.sim.status)[1].toLowerCase() : '');
      var u = x.run_url && safeUrl(x.run_url);
      var nome = u ? el('a', { href: u, rel: 'noopener', target: '_blank', 'aria-label': 'Abrir o run do ' + l.gate, text: l.gate }) : el('b', { text: l.gate });
      return el('li', { class: 'celula ' + st[0] + (l.sim ? ' com-sim' : ''), title: desc }, [
        nome,
        l.sim ? el('span', { class: 'est sim' }, [icon('simulado'), 'Simulado']) : null,
        el('span', { class: 'est' }, [icon(st[0]), l.sim ? (x.ran ? 'Real: ' + st[1] : 'Real: sem execução') : st[1]]),
        el('time', { class: 'taxa', datetime: x.ran ? (x.at || x.time) : '', text: x.ran ? quando : '–' }),
        el('span', { class: 'oculto', text: desc })]);
    }));
    $('saude-total').replaceChildren(n(aprovados, 0), el('small', { text: 'de ' + rodaram + ' aprovados' }));
    selo('r-gates', reprovados ? 'falha' : rodaram ? 'ok' : 'neutro', rodaram ? (reprovados ? plural(reprovados, 'reprovado agora', 'reprovados agora') : 'Todos aprovados') : 'Sem execução');
    $('gates-tabela').replaceChildren.apply($('gates-tabela'), linhas.map(function (l) {
      var x = l.real, c = por[l.gate] || { pass: 0, fail: 0, warn: 0, approval_rate: null }, st = ultimoEstado(x);
      return el('tr', {}, [el('th', { scope: 'row', text: l.gate }),
        el('td', {}, [st[1], x.ran ? ' em ' + fmtTime(x.at || x.time) : '', l.sim ? el('span', { class: 'suave', text: ' (último evento simulado em ' + fmtTime(l.sim.at || l.sim.time) + ')' }) : '']),
        el('td', { text: x.reason || (x.ran ? 'sem motivo registrado' : '–') }),
        el('td', { class: 'n', text: String(c.pass) }), el('td', { class: 'n', text: String(c.fail) }), el('td', { class: 'n', text: String(c.warn) }), el('td', { class: 'n', text: pct(c.approval_rate) })]);
    }));
    renderFalhas(g.failures);
    renderAntigas(antigas);
  }
  // Em destaque só as reprovações com motivo; as antigas sem motivo ficam agrupadas no cartão ao lado
  function renderFalhas(list) {
    var box = $('falhas');
    $('falhas-total').replaceChildren(n(list.length, 0), el('small', { text: list.length === 1 ? 'reprovação com motivo' : 'reprovações com motivo' }));
    selo('r-falhas', list.length ? 'falha' : 'ok', list.length ? 'Última ' + fmtTime(list[0].at || list[0].time) : 'Nenhuma');
    if (!list.length) { box.replaceChildren(el('li', { class: 'vazio', text: 'Nenhuma reprovação com motivo registrado neste período' })); return; }
    var LIM = 4, items = list.map(function (f, i) {
      var u = safeUrl(f.evidence_url);
      return el('li', i < LIM ? {} : { hidden: '' }, [
        el('div', { class: 'falha-cab' }, [chip(gateState('fail')), el('span', { class: 'gate', text: f.gate }), el('span', { class: 'suave', text: f.stage }), f.simulated ? simChip() : null, el('time', { datetime: f.at || f.time, text: fmtTime(f.at || f.time) })]),
        el('p', { class: 'motivo', text: f.reason }),
        el('p', { class: 'falha-meta' }, [f.pr ? el('span', { text: 'PR #' + f.pr }) : el('span', { text: 'Sem PR' }), u ? el('a', { href: u, rel: 'noopener', target: '_blank', text: 'Abrir evidência' }) : el('span', { text: 'Sem evidência' })])]);
    });
    box.replaceChildren.apply(box, items);
    if (list.length > LIM) {
      var mais = el('button', { type: 'button', class: 'mais', text: 'Mostrar todas as ' + list.length + ' reprovações com motivo' });
      mais.addEventListener('click', function () { items.forEach(function (x) { x.hidden = false; }); mais.parentNode.remove(); var t = items[LIM].querySelector('time'); t.setAttribute('tabindex', '-1'); t.focus(); });
      box.appendChild(el('li', {}, [mais]));
    }
  }
  function renderAntigas(a) {
    var box = $('falhas-antigas');
    $('antigas-total').replaceChildren(n(a.count, 0), el('small', { text: 'sem motivo registrado' }));
    selo('r-antigas', 'neutro', a.count ? 'Histórico' : 'Nenhuma');
    if (!a.count) { box.replaceChildren(el('p', { class: 'vazio', text: 'Nenhuma reprovação antiga sem motivo neste período' })); return; }
    var rows = a.items.map(function (f) {
      var u = safeUrl(f.evidence_url);
      return el('li', {}, [el('span', { class: 'gate', text: f.gate }), el('span', { text: f.stage }), f.simulated ? simChip() : null, el('time', { datetime: f.at || f.time, text: fmtTime(f.at || f.time) }), f.pr ? el('span', { text: 'PR #' + f.pr }) : null, u ? el('a', { href: u, rel: 'noopener', target: '_blank', text: 'Evidência' }) : null]);
    });
    if (a.count > a.items.length) rows.push(el('li', { class: 'suave', text: 'Mais ' + (a.count - a.items.length) + ' no período' }));
    box.replaceChildren(el('details', { class: 'antigas' }, [
      el('summary', {}, [seta(), 'Ver as ' + plural(a.count, 'reprovação antiga', 'reprovações antigas'), el('span', { class: 'oculto', text: ' sem motivo registrado (histórico anterior à base)' })]),
      el('ul', {}, rows)]));
  }

  // ---- IA
  function renderAi(a) {
    var box = $('ia');
    selo('r-ia', 'neutro', a.empty ? 'Sem dados' : plural(a.recommendations, 'recomendação', 'recomendações'));
    if (a.empty) {
      box.replaceChildren(el('p', { class: 'grande' }, ['–', el('small', { text: 'Sem dados até a Entrega 2' })]), el('p', { class: 'sub', text: 'Quando a IA começar a revisar PRs e deploys, aqui aparecem as recomendações, quantas foram aceitas e quanto custaram.' }));
      return;
    }
    function item(l, v, s) { return el('div', {}, [el('dt', { text: l }), el('dd', {}, [v, s ? el('small', { text: s }) : null])]); }
    box.replaceChildren(el('dl', { class: 'kv' }, [
      item('Recomendações', n(a.recommendations, 0)),
      item('Aceitação', a.acceptance_rate === null ? 'sem feedback' : pct(a.acceptance_rate), plural(a.feedback, 'feedback', 'feedbacks')),
      item('Custo', 'US$ ' + n(a.cost_usd, 2), n(a.tokens_in, 0) + ' tokens de entrada, ' + n(a.tokens_out, 0) + ' de saída')]));
  }

  function load() {
    $('atualizado').setAttribute('aria-busy', 'true');
    // as barras cobrem 14 dias: com o filtro de 7, busca os deploys de 30 só para elas
    Promise.all([get('/api/meta'), get('/api/dora'), get('/api/deploys'), get('/api/gates'), get('/api/ai'), days < 14 ? get('/api/deploys', 30) : null]).then(function (r) {
      var meta = r[0], now = new Date(meta.now);
      $('atualizado').replaceChildren.apply($('atualizado'), juntar([
        el('span', {}, ['Atualizado às ', el('time', { datetime: meta.now, text: hora(now, true) })]),
        el('span', { text: 'último evento ' + fmtTime(meta.last_event_at) }),
        el('span', { text: plural(meta.total_events, 'evento', 'eventos') + ' na base' + (meta.conflicts_30d ? ', atenção: ' + plural(meta.conflicts_30d, 'conflito', 'conflitos') + ' de id em 30 dias' : '') })]));
      if (primeira) document.body.classList.add('entra');
      renderManchete(r[1], r[2].deploys); renderDora(r[1]); renderBarras((r[5] || r[2]).deploys, meta.now); renderDeploys(r[2]); renderGates(r[3]); renderAi(r[4]);
      desenhar('erro', function () { graficoErro(r[2].deploys, meta.now); });
      desenhar('dias', function () { graficoDias(r[3], meta.now); });
      desenhar('dur', function () { graficoDuracao(r[2].deploys); });
      desenhar('exec', function () { graficoExecucoes(r[3]); });
      primeira = false;
    }).catch(function (e) { if (e.message !== '401') $('atualizado').textContent = 'Erro ao carregar os dados (' + e.message + '). A página tenta de novo em 5 minutos'; })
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
  // Seções recolhíveis: o título fica no h2, o botão de abrir dentro dele controla o painel.
  // Celular: fechadas Deploys, Recomendações da IA e a lista das antigas; desktop: todas abertas.
  function abrir(sec, aberto) {
    var b = sec.querySelector('.abre'), p = b && $(b.getAttribute('aria-controls'));
    if (!b || !p) return;
    b.setAttribute('aria-expanded', String(aberto)); p.hidden = !aberto;
  }
  document.querySelectorAll('.abre').forEach(function (b) {
    b.addEventListener('click', function () { abrir(b.closest('section'), b.getAttribute('aria-expanded') !== 'true'); });
  });
  var celular = window.matchMedia('(max-width:599px)');
  function aplicarSecoes() {
    document.querySelectorAll('section[data-celular]').forEach(function (s) { abrir(s, !celular.matches || s.getAttribute('data-celular') === 'aberto'); });
  }
  aplicarSecoes();
  if (celular.addEventListener) celular.addEventListener('change', aplicarSecoes);
  var h = /deploy=([^&]+)/.exec(location.hash); if (h) { selected = decodeURIComponent(h[1]); escolhido = true; }
  var q = /days=(7|30|90)/.exec(location.hash); if (q) { days = Number(q[1]); document.querySelectorAll('[data-days]').forEach(function (x) { x.setAttribute('aria-pressed', String(x.getAttribute('data-days') === q[1])); }); }
  if (document.body.getAttribute('data-auth') === 'access') $('sair').hidden = true;
  load();
  // D1 Free cobra linhas LIDAS: atualiza a cada 5 min e só com a aba visível
  setInterval(function () { if (document.visibilityState === 'visible') load(); }, 300000);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') load(); });
})();
`;

/** Versão do app.js (hash FNV-1a do conteúdo): muda a cada mudança do código, libera cache imutável. */
export const APP_JS_VERSION = (() => {
  let h = 0x811c9dc5;
  for (let i = 0; i < APP_JS.length; i++) {
    h ^= APP_JS.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
})();

/** Cabeçalho de cartão recolhível: título no h2, botão de abrir dentro dele. */
function cab(id, titulo, tituloId) {
  return `<header class="cab"><h2 id="h-${id}"><button type="button" class="abre" aria-expanded="true" aria-controls="p-${id}">${SETA}<span${tituloId ? ` id="${tituloId}"` : ''}>${titulo}</span></button></h2><span class="selo" id="r-${id}"></span></header>`;
}
const ORIGEM = (t) => `<p class="origem">${t}</p>`;
// gráficos: a fonte do dado embaixo de cada um
const FONTE = (t) => `<p class="origem fonte">${t}</p>`;
const SETA_SUMMARY = SETA;

export const DASHBOARD_HTML = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Esteira: deploys e gates</title>
<meta name="description" content="Painel da esteira: deploys, gates, canary, rollbacks e métricas DORA.">
<link rel="preload" href="/fonts/geologica-latin.woff2" as="font" type="font/woff2" crossorigin>
<style>${STYLE}</style></head>
<body data-auth="__AUTH_MODE__">
<a class="pular" href="#conteudo">Pular para o conteúdo</a>
<div class="pagina">
<header>
<div class="barra"><div class="marca">${LOGO}<span>Esteira agêntica</span></div>
<div class="controles"><fieldset class="periodo" id="periodo"><legend>Período</legend><button type="button" data-days="7" aria-pressed="false">7 dias</button><button type="button" data-days="30" aria-pressed="true">30 dias</button><button type="button" data-days="90" aria-pressed="false">90 dias</button></fieldset>
<form method="post" action="/logout" id="sair"><button class="sair" type="submit">Sair</button></form></div></div>
<div class="topo"><div>
<p class="data" id="atualizado" role="status" aria-live="polite">Carregando…</p>
<h1 class="manchete"><span id="m-estado">Carregando a esteira</span> <em id="m-numero"></em></h1>
<p class="fatos" id="fatos"></p>
</div>
<section class="graf c-erro" aria-labelledby="h-erro"><h2 id="h-erro">Taxa de erro por deploy</h2><p class="sub" id="erro-sub"></p><div class="area" id="g-erro"></div><ul class="legenda" id="erro-legenda"></ul>
${FONTE('Fonte: /api/deploys, maior taxa de erro medida no canary de cada deploy')}</section>
</div>
<div id="alerta"></div>
</header>
<main id="conteudo" class="grade" tabindex="-1">
<section class="cartao s2 c-dora" aria-labelledby="h-dora"><header class="cab"><h2 id="h-dora">DORA</h2><span class="selo" id="r-dora"></span></header><p class="sub" id="dora-janela"></p>
<div class="corpo"><div class="split"><div id="dora-anel"></div><dl class="metricas" id="dora"></dl></div><p class="nota" id="dora-amostra" hidden></p><p class="nota" id="dora-nota" hidden></p></div>
${ORIGEM('Eventos de deploy do e2e (GitHub Actions)')}</section>
<section class="cartao s2 r2 c-tl" aria-labelledby="h-tl" id="sec-tl" tabindex="-1" data-celular="aberto">${cab('tl', 'Último incidente', 'tl-titulo')}
<div class="painel" id="p-tl"><p class="sub" id="tl-sub"></p><div class="corpo"><div class="tl-cab" id="tl-head"></div><ol class="linha" id="tl" aria-label="Linha do tempo do deploy, em ordem causal"><li><span></span><span></span><p class="vazio">Carregando a linha do tempo</p></li></ol>
<div class="graf etapas" id="etapas" hidden><h3>Tempo de cada etapa do incidente</h3><div class="area" id="g-etapas"></div>
${FONTE('Fonte: /api/deploys, horários de início, rollback, restauração e fim')}</div></div>
${ORIGEM('CloudEvents do deploy, do canary e dos gates, na ordem em que aconteceram')}</div></section>
<section class="cartao s2 c-barras" aria-labelledby="h-barras"><header class="cab"><h2 id="h-barras">Deploys por dia</h2><span class="selo" id="r-barras"></span></header>
<p class="grande" id="barras-total">…</p><p class="sub" id="barras-sub"></p>
<div class="corpo"><div id="barras"></div><ul class="legenda" id="barras-legenda"></ul>
<div class="oculto"><table><caption>Deploys por dia nos últimos 14 dias</caption><thead><tr><th scope="col">Dia</th><th scope="col">Sucesso</th><th scope="col">Falha real</th><th scope="col">Simulado</th><th scope="col">Sem desfecho</th></tr></thead><tbody id="barras-tabela"></tbody></table></div></div>
${ORIGEM('Deploys do período, últimos 14 dias contados no navegador')}</section>
<section class="cartao s2 c-falhas" aria-labelledby="h-falhas" data-celular="aberto">${cab('falhas', 'Reprovações recentes')}
<div class="painel" id="p-falhas"><p class="grande" id="falhas-total">…</p><div class="corpo"><ol class="lista" id="falhas"></ol></div>
${ORIGEM('CloudEvents pipeline.gate.finished com motivo registrado')}</div></section>
<section class="cartao r2 c-gates" aria-labelledby="h-gates" data-celular="aberto">${cab('gates', 'Saúde dos gates')}
<div class="painel" id="p-gates"><p class="grande" id="saude-total">…</p><p class="sub">Na última execução real de cada gate no período; simulados à parte</p><div class="corpo"><ul class="saude" id="saude" aria-label="Último estado de cada gate no período"></ul>
<details class="numeros"><summary>${SETA_SUMMARY}Ver números em tabela</summary><div class="rolagem-x" tabindex="0" role="region" aria-label="Números por gate"><table class="tabela"><thead><tr><th scope="col">Gate</th><th scope="col">Último estado</th><th scope="col">Motivo</th><th scope="col" class="n">Aprovado</th><th scope="col" class="n">Reprovado</th><th scope="col" class="n">Aviso</th><th scope="col" class="n">Aprovação</th></tr></thead><tbody id="gates-tabela"></tbody></table></div></details></div>
${ORIGEM('Último CloudEvent pipeline.gate.finished de cada gate (PR, release e deploy)')}</div></section>
<section class="cartao c-antigas" aria-labelledby="h-antigas" data-celular="aberto">${cab('antigas', 'Reprovações antigas')}
<div class="painel" id="p-antigas"><p class="grande" id="antigas-total">…</p><p class="sub">Histórico anterior à base, sem motivo registrado</p><div class="corpo" id="falhas-antigas"></div>
${ORIGEM('Backfill do learning-data')}</div></section>
<section class="cartao s2 c-dias graf" aria-labelledby="h-dias"><h2 id="h-dias">Reprovações por dia e gate</h2><p class="sub" id="dias-sub"></p><div class="area" id="g-dias"></div><ul class="legenda" id="dias-legenda"></ul>
${FONTE('Fonte: /api/gates, reprovações do período com e sem motivo')}</section>
<section class="cartao c-dur graf" aria-labelledby="h-dur"><h2 id="h-dur">Duração dos deploys</h2><p class="sub" id="dur-sub"></p><div class="area" id="g-dur"></div><ul class="legenda" id="dur-legenda"></ul>
${FONTE('Fonte: /api/deploys, do início ao fim de cada deploy')}</section>
<section class="cartao s4 c-exec graf" aria-labelledby="h-exec"><h2 id="h-exec">Execuções por gate</h2><p class="sub" id="exec-sub"></p><div class="area" id="g-exec"></div><ul class="legenda" id="exec-legenda"></ul>
${FONTE('Fonte: /api/gates, contagem do período; aprovações incluem runs simulados')}</section>
<section class="cartao s4 c-deploys deploys" aria-labelledby="h-deploys" data-celular="fechado">${cab('deploys', 'Deploys')}
<div class="painel" id="p-deploys"><p class="sub">Escolha um deploy para ver a linha do tempo</p><div class="corpo"><div class="rolagem" tabindex="0" role="region" aria-labelledby="h-deploys"><table class="tabela"><caption class="oculto">Deploys do período, do mais recente ao mais antigo</caption><thead><tr><th scope="col">Início</th><th scope="col">Versão</th><th scope="col">Resultado</th><th scope="col" class="n">Duração</th><th scope="col" class="n">Erro máx.</th></tr></thead><tbody id="deploys"></tbody></table></div></div>
${ORIGEM('Eventos de deploy agrupados por deployid')}</div></section>
<section class="cartao s4 c-ia" aria-labelledby="h-ia" data-celular="fechado">${cab('ia', 'Recomendações da IA')}
<div class="painel" id="p-ia"><div class="corpo" id="ia"></div>
${ORIGEM('Eventos de recomendação e feedback da IA')}</div></section>
</main>
</div>
<script src="/app.js?v=${APP_JS_VERSION}"></script></body></html>`;
