/**
 * Dashboard (uma tela) e página de login. Estático: os dados vêm de GET /api/...
 * Chart.js fixado em versão e com SRI (o CSP só libera 'self' e cdn.jsdelivr.net).
 */

export const CHART_JS = {
  src: 'https://cdn.jsdelivr.net/npm/chart.js@4.6.2/dist/chart.umd.min.js',
  integrity: 'sha384-wFIO1nJgUOP2XDesMi2Xqyej8+jLnzOfBrJbdvz7Pp+UI88xOiL08fKFupi2KqR0',
};

const STYLE = `
:root{--bg:#f6f7f9;--card:#fff;--ink:#1d2430;--muted:#5d6878;--line:#e3e6eb;--ok:#1f7a4d;--okbg:#e5f4ec;--bad:#b42318;--badbg:#fdecea;--warn:#946200;--warnbg:#fff4d6;--accent:#2d5bd7}
@media (prefers-color-scheme:dark){:root{--bg:#12151a;--card:#1b2028;--ink:#e8ebf0;--muted:#9aa4b2;--line:#2c333d;--ok:#5cc996;--okbg:#173527;--bad:#ff8a80;--badbg:#3d1c1a;--warn:#f2c14e;--warnbg:#3a2f12;--accent:#86a6ff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid var(--line);background:var(--card)}
h1{font-size:18px;margin:0}h2{font-size:16px;margin:0 0 10px}main{max-width:1100px;margin:0 auto;padding:16px;display:grid;gap:16px}
section{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px;min-width:0}
.muted{color:var(--muted);font-size:13px}.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.periodo button{border:1px solid var(--line);background:var(--card);color:var(--ink);padding:6px 12px;border-radius:999px;cursor:pointer;font:inherit}
.periodo button[aria-pressed=true]{background:var(--accent);border-color:var(--accent);color:#fff}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px}
.kpi{border:1px solid var(--line);border-radius:10px;padding:12px}.kpi .v{font-size:26px;font-weight:650;font-variant-numeric:tabular-nums}.kpi .l{color:var(--muted);font-size:13px}
.badge{display:inline-block;padding:1px 8px;border-radius:999px;font-size:12px;font-weight:600}
.s-success,.s-pass,.s-elite,.s-successful,.s-ok{background:var(--okbg);color:var(--ok)}.s-failure,.s-fail,.s-aborted,.s-baixa,.s-failed,.s-error{background:var(--badbg);color:var(--bad)}
.s-warn,.s-média,.s-alta,.s-in_progress,.s-skip,.s-unknown,.s-sem-dados,.s-n-a{background:var(--warnbg);color:var(--warn)}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{text-align:left;padding:7px 6px;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--muted);font-weight:600;font-size:12px;text-transform:uppercase;letter-spacing:.02em}
tbody tr.click{cursor:pointer}tbody tr.click:hover,tbody tr.sel{background:color-mix(in srgb,var(--accent) 9%,transparent)}
code{font:12px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace}.wrap{overflow-x:auto}
.tl{list-style:none;margin:0;padding:0}.tl li{display:grid;grid-template-columns:150px 1fr;gap:4px 12px;padding:8px 0;border-bottom:1px dashed var(--line)}
.tl .t{color:var(--muted);font-size:13px;font-variant-numeric:tabular-nums}.chart{position:relative;height:260px}
.vazio{color:var(--muted);padding:12px 0}.motivo{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}a{color:var(--accent)}
@media (max-width:640px){main{padding:12px 16px}section{padding:12px}table{font-size:13px}th,td{padding:6px 4px}.kpis{grid-template-columns:1fr 1fr}.tl li{grid-template-columns:1fr}.hide-sm{display:none}.kpi .v{font-size:22px}}
`;

export const LOGIN_HTML = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Esteira: entrar</title><style>${STYLE}
form{max-width:340px;margin:12vh auto;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:22px;display:grid;gap:12px}
input{font:inherit;padding:9px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--ink)}button{font:inherit;padding:9px;border:0;border-radius:8px;background:var(--accent);color:#fff;cursor:pointer}.erro{color:var(--bad);margin:0}</style></head>
<body><form method="post" action="/login"><h1>Esteira agêntica</h1><p class="muted">Dashboard privado. Entre com a senha do dono.</p><!--erro-->
<label for="password">Senha</label><input id="password" name="password" type="password" autocomplete="current-password" required autofocus><button type="submit">Entrar</button></form></body></html>`;

export const DASHBOARD_HTML = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Esteira: deploys e gates</title><style>${STYLE}</style></head>
<body data-auth="__AUTH_MODE__">
<header><div><h1>Esteira agêntica · sandbox</h1><div class="muted" id="atualizado">carregando…</div></div>
<div class="row"><div class="periodo row" role="group" aria-label="Período"><button data-days="7">7 dias</button><button data-days="30" aria-pressed="true">30 dias</button><button data-days="90">90 dias</button></div>
<form method="post" action="/logout" id="sair"><button class="periodo" style="border:0;background:none;color:var(--muted);cursor:pointer;font:inherit">sair</button></form></div></header>
<main>
<section aria-labelledby="h-dora"><h2 id="h-dora">DORA</h2><div class="kpis" id="dora"></div><p class="muted" id="dora-nota"></p></section>
<section aria-labelledby="h-deploys"><h2 id="h-deploys">Deploys</h2><div class="wrap"><table><thead><tr><th>Início</th><th class="hide-sm">Versão</th><th>Commit</th><th>Resultado</th><th>Duração</th><th class="hide-sm">Erro máx.</th></tr></thead><tbody id="deploys"></tbody></table></div><p class="muted">Clique num deploy para ver a linha do tempo.</p></section>
<section aria-labelledby="h-tl" id="sec-tl" hidden><h2 id="h-tl">Linha do tempo</h2><div id="tl-head" class="muted"></div><ul class="tl" id="tl"></ul></section>
<section aria-labelledby="h-gates"><h2 id="h-gates">Gates</h2><div class="chart"><canvas id="gates-chart" aria-label="Aprovações e reprovações por gate" role="img"></canvas></div>
<h2 style="margin-top:14px">Últimas reprovações</h2><div class="wrap"><table><thead><tr><th>Quando</th><th>Gate</th><th>Motivo</th><th class="hide-sm">PR</th><th>Evidência</th></tr></thead><tbody id="falhas"></tbody></table></div></section>
<section aria-labelledby="h-ia"><h2 id="h-ia">Recomendações da IA</h2><div id="ia"></div></section>
</main>
<script src="${CHART_JS.src}" integrity="${CHART_JS.integrity}" crossorigin="anonymous"></script>
<script src="/app.js"></script></body></html>`;

export const APP_JS = `'use strict';
(function () {
  var days = 30, chart = null;
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, attrs, children) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { if (k === 'text') e.textContent = attrs[k]; else e.setAttribute(k, attrs[k]); });
    (children || []).forEach(function (c) { if (c) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  function badge(v) { return el('span', { class: 'badge s-' + String(v).replace(/[^a-zA-Zà-ú0-9_]+/g, '-'), text: String(v) }); }
  function fmtTime(iso) { if (!iso) return '–'; var d = new Date(iso); return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); }
  function fmtDur(s) { if (s === null || s === undefined) return '–'; if (s < 90) return Math.round(s) + ' s'; if (s < 5400) return (s / 60).toFixed(1) + ' min'; return (s / 3600).toFixed(1) + ' h'; }
  function pct(r) { return r === null || r === undefined ? '–' : (r * 100).toFixed(1) + '%'; }
  function short(sha) { return sha ? String(sha).slice(0, 7) : '–'; }
  function safeUrl(u) { try { var x = new URL(u); return x.protocol === 'https:' ? x.href : null; } catch (e) { return null; } }
  function get(path) {
    return fetch(path + (path.indexOf('?') < 0 ? '?' : '&') + 'days=' + days, { credentials: 'same-origin' }).then(function (r) {
      if (r.status === 401) { location.href = '/login'; throw new Error('401'); }
      return r.json();
    });
  }

  function kpi(label, value, cls, sub) {
    return el('div', { class: 'kpi' }, [el('div', { class: 'l', text: label }), el('div', { class: 'v', text: value }), el('div', {}, [badge(cls), sub ? el('span', { class: 'muted', text: ' ' + sub }) : null])]);
  }
  function renderDora(d) {
    var m = d.metrics, box = $('dora');
    box.replaceChildren(
      kpi('Frequência de deploy', m.deployment_frequency.per_day === null ? 'sem dados' : m.deployment_frequency.per_day + '/dia', m.deployment_frequency.class, m.deployment_frequency.per_week === null ? '' : m.deployment_frequency.per_week + '/semana'),
      kpi('Lead time (mediana)', m.lead_time_for_changes.median_hours === null ? 'sem dados' : fmtDur(m.lead_time_for_changes.median_hours * 3600), m.lead_time_for_changes.class, m.lead_time_for_changes.samples + ' amostra(s)'),
      kpi('Taxa de falha', m.change_failure_rate.percent === null ? 'sem dados' : m.change_failure_rate.percent + '%', m.change_failure_rate.class, d.totals.failure + ' de ' + d.totals.deployments),
      kpi('Tempo de restauração', m.time_to_restore.median_minutes === null ? 'sem dados' : m.time_to_restore.median_minutes + ' min', m.time_to_restore.class, m.time_to_restore.samples + ' amostra(s)')
    );
    $('dora-nota').textContent = 'Janela de ' + d.window_days + ' dias, ' + d.totals.deployments + ' deploy(s): ' + d.totals.success + ' com sucesso, ' + d.totals.failure + ' com falha (' + d.totals.rollback + ' rollback). ' +
      (d.totals.open_incident ? 'Incidente aberto desde ' + fmtTime(d.totals.open_incident.since) + '.' : 'Nenhum incidente aberto.');
  }

  function renderDeploys(r) {
    var tb = $('deploys');
    if (!r.deploys.length) { tb.replaceChildren(el('tr', {}, [el('td', { colspan: '6', class: 'vazio', text: 'Nenhum deploy no período.' })])); return; }
    tb.replaceChildren.apply(tb, r.deploys.map(function (d) {
      var tr = el('tr', { class: 'click', tabindex: '0', 'data-id': d.deployid }, [
        el('td', { text: fmtTime(d.started_at) }), el('td', { class: 'hide-sm', text: d.version || '–' }), el('td', {}, [el('code', { text: short(d.source_commit) })]),
        el('td', {}, [badge(d.result), d.rollback ? el('span', { class: 'muted', text: ' rollback' }) : null]), el('td', { text: fmtDur(d.duration_s) }), el('td', { class: 'hide-sm', text: pct(d.max_error_rate) })]);
      tr.addEventListener('click', function () { openTimeline(d.deployid, tr); });
      tr.addEventListener('keydown', function (e) { if (e.key === 'Enter') openTimeline(d.deployid, tr); });
      return tr;
    }));
  }

  function describe(e) {
    var d = e.data || {};
    switch (e.type) {
      case 'pipeline.gate.finished': return [el('strong', { text: d.gate + ' (' + d.stage + ') ' }), badge(d.status), ' ' + (d.reason || ''), d.evidence_url && safeUrl(d.evidence_url) ? el('a', { href: safeUrl(d.evidence_url), rel: 'noopener', target: '_blank', text: ' evidência' }) : null];
      case 'deploy.started': return [el('strong', { text: 'deploy iniciado ' }), (d.version || '') + ' · código ', el('code', { text: short(d.source_commit) }), ' · promoção ', el('code', { text: short(d.deploy_commit) })];
      case 'deploy.canary.step': var m = e.measured || {}; return [el('strong', { text: 'canary ' + d.weight + '% ' }), badge(d.analysis_status), ' taxa de erro ' + pct(m.error_rate) + ' (limite ' + pct(d.threshold) + ') · /healthz ' + (m.healthz || '–')];
      case 'deploy.canary.measured': return [el('strong', { text: 'medição canary ' + d.weight + '% ' }), 'taxa de erro ' + pct(d.error_rate) + ' · /healthz ' + (d.healthz || '–')];
      case 'deploy.rollback': var o = e.outcome || {}; return [el('strong', { text: 'ROLLBACK (' + d.trigger + ') ' }), 'taxa de erro ' + pct(o.error_rate) + ' > limite ' + pct(d.threshold) + ' · ' + d.from_version + ' → ' + d.to_version + (o.restored_at ? ' · restaurado ' + fmtTime(o.restored_at) : '')];
      case 'deploy.finished': return [el('strong', { text: 'deploy finalizado ' }), badge(d.result), d.lead_time_s !== null && d.lead_time_s !== undefined ? ' · lead time ' + fmtDur(d.lead_time_s) : '', d.restored_at ? ' · restaurado ' + fmtTime(d.restored_at) : ''];
      default: return [e.type];
    }
  }
  function openTimeline(id, tr) {
    document.querySelectorAll('#deploys tr.sel').forEach(function (x) { x.classList.remove('sel'); });
    if (tr) tr.classList.add('sel');
    fetch('/api/deploys/' + encodeURIComponent(id), { credentials: 'same-origin' }).then(function (r) { return r.json(); }).then(function (t) {
      $('sec-tl').hidden = false;
      var d = t.deploy;
      $('tl-head').textContent = 'Deploy ' + d.deployid + ' · ' + (d.version || '') + ' · resultado ' + d.result + (d.rollback ? ' (rollback)' : '');
      $('tl').replaceChildren.apply($('tl'), t.timeline.map(function (e) { return el('li', {}, [el('span', { class: 't', text: fmtTime(e.time) + (e.runattempt > 1 ? ' · tentativa ' + e.runattempt : '') }), el('span', {}, describe(e))]); }));
      $('sec-tl').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  function cssVar(n) { return getComputedStyle(document.documentElement).getPropertyValue(n).trim(); }
  function renderGates(g) {
    var labels = g.gates.map(function (x) { return x.gate; });
    var data = { labels: labels, datasets: [
      { label: 'aprovado', data: g.gates.map(function (x) { return x.pass; }), backgroundColor: cssVar('--ok') },
      { label: 'reprovado', data: g.gates.map(function (x) { return x.fail; }), backgroundColor: cssVar('--bad') },
      { label: 'aviso', data: g.gates.map(function (x) { return x.warn; }), backgroundColor: cssVar('--warn') }] };
    if (window.Chart) {
      if (chart) chart.destroy();
      chart = new window.Chart($('gates-chart'), { type: 'bar', data: data, options: { maintainAspectRatio: false, responsive: true, scales: { x: { stacked: true, ticks: { color: cssVar('--muted') } }, y: { stacked: true, beginAtZero: true, ticks: { precision: 0, color: cssVar('--muted') } } }, plugins: { legend: { labels: { color: cssVar('--ink') } } } } });
    }
    var tb = $('falhas');
    if (!g.failures.length) { tb.replaceChildren(el('tr', {}, [el('td', { colspan: '5', class: 'vazio', text: 'Nenhuma reprovação no período.' })])); return; }
    tb.replaceChildren.apply(tb, g.failures.map(function (f) {
      var u = safeUrl(f.evidence_url);
      return el('tr', {}, [el('td', { text: fmtTime(f.time) }), el('td', {}, [el('strong', { text: f.gate }), el('div', { class: 'muted', text: f.stage })]),
        el('td', {}, [el('span', { class: 'motivo', title: f.reason || '', text: f.reason || '' })]), el('td', { class: 'hide-sm', text: f.pr ? '#' + f.pr : '–' }), el('td', {}, [u ? el('a', { href: u, rel: 'noopener', target: '_blank', text: 'abrir' }) : '–'])]);
    }));
  }

  function renderAi(a) {
    var box = $('ia');
    if (a.empty) { box.replaceChildren(el('p', { class: 'vazio', text: 'Sem dados até a Entrega 2.' })); return; }
    box.replaceChildren(el('div', { class: 'kpis' }, [
      kpi('Recomendações', String(a.recommendations), 'n/a'), kpi('Aceitação', a.acceptance_rate === null ? 'sem feedback' : pct(a.acceptance_rate), 'n/a', a.feedback + ' feedback(s)'),
      kpi('Custo', 'US$ ' + a.cost_usd.toFixed(2), 'n/a', a.tokens_in + ' in / ' + a.tokens_out + ' out')]));
  }

  function load() {
    Promise.all([get('/api/meta'), get('/api/dora'), get('/api/deploys'), get('/api/gates'), get('/api/ai')]).then(function (r) {
      var meta = r[0];
      $('atualizado').textContent = 'Atualizado às ' + new Date(meta.now).toLocaleTimeString('pt-BR') + ' · último evento ' + fmtTime(meta.last_event_at) + ' · ' + meta.total_events + ' evento(s)' + (meta.conflicts_30d ? ' · ⚠ ' + meta.conflicts_30d + ' conflito(s) de id em 30 dias' : '');
      renderDora(r[1]); renderDeploys(r[2]); renderGates(r[3]); renderAi(r[4]);
    }).catch(function (e) { if (e.message !== '401') $('atualizado').textContent = 'Erro ao carregar: ' + e.message; });
  }
  document.querySelectorAll('[data-days]').forEach(function (b) {
    b.addEventListener('click', function () {
      days = Number(b.getAttribute('data-days'));
      document.querySelectorAll('[data-days]').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
      load();
    });
  });
  if (document.body.getAttribute('data-auth') === 'access') $('sair').hidden = true;
  load();
  // D1 Free cobra linhas LIDAS: atualiza a cada 5 min e só com a aba visível
  setInterval(function () { if (document.visibilityState === 'visible') load(); }, 300000);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') load(); });
})();
`;
