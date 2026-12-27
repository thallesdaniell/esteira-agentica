import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import * as ev from '../src/lib/events.js';
import { KNOWN_GATES } from '../src/api.js';
import { call, ctx, login, post, SHA } from './helpers.js';

// /api/gates: campo aditivo `last` (último estado de cada gate); os campos antigos não mudam.
const NOW = Date.now();
const ago = (h) => new Date(NOW - h * 3600 * 1000).toISOString();
const RUN = (id) => `https://github.com/dono/esteira/actions/runs/${id}`;
const gate = (data, time, ctxOver = {}) =>
  ev.gateFinished({ ctx: ctx(ctxOver), time, subject: SHA, data: { status: 'pass', reason: 'ok', measured: 1, threshold: 1, error_signature: null, duration_s: 1, stage: 'release', evidence_url: RUN(1), ...data } });

let cookie;
const get = async (p) => {
  const r = await call(p, { headers: { cookie } });
  expect(r.status, p).toBe(200);
  return r.json();
};

beforeAll(async () => {
  await env.DB.prepare('DELETE FROM events').run();
  const batch = [
    // G2: reprovou antes, aprovou depois -> último estado aprovado
    await gate({ gate: 'G2', status: 'fail', reason: 'no-unused-vars src/app.js', evidence_url: RUN(10) }, ago(5), { runId: 10, pr: 7 }),
    await gate({ gate: 'G2', status: 'pass', reason: 'sem erros', stage: 'pr', evidence_url: RUN(11) }, ago(2), { runId: 11, pr: 7 }),
    // G9: aprovou antes, reprovou depois (hora do fato em occurred_at, gravado depois)
    await gate({ gate: 'G9', status: 'pass', stage: 'deploy', evidence_url: RUN(20) }, ago(6), { runId: 20 }),
    await gate({ gate: 'G9', status: 'fail', stage: 'deploy', reason: 'erro 59 % acima de 5 %', evidence_url: RUN(21), occurred_at: ago(1.5) }, ago(1), { runId: 21 }),
    // W1: só backfill sem motivo registrado; link que não é https não vai para a API
    await gate({ gate: 'W1', status: 'warn', reason: 'motivo detalhado não registrado no learning-data', backfill: true, evidence_url: 'http://exemplo.test/run' }, ago(3), { runId: 30 }),
    // G3: real aprovado, depois falha injetada (simulated) -> last simulado, last_real aprovado
    await gate({ gate: 'G3', status: 'pass', evidence_url: RUN(50) }, ago(4), { runId: 50 }),
    await gate({ gate: 'G3', status: 'fail', reason: 'falha injetada (FAULT_RATE)', evidence_url: RUN(51) }, ago(0.5), { runId: 51, simulated: true }),
    // G4: só simulado, sem nenhum real
    await gate({ gate: 'G4', status: 'fail', reason: 'falha injetada (FAULT_RATE)', evidence_url: RUN(60) }, ago(0.5), { runId: 60, simulated: true }),
    // G1 fora da janela de 7 dias
    await gate({ gate: 'G1', status: 'fail', reason: 'teste quebrado' }, ago(24 * 10), { runId: 40 }),
  ];
  expect((await post('/events', batch)).status).toBe(202);
  cookie = await login();
});

describe('GET /api/gates: last (último estado de cada gate)', () => {
  it('campos antigos inalterados', async () => {
    const g = await get('/api/gates?days=7');
    expect(Object.keys(g)).toEqual(['days', 'gates', 'failures', 'failures_without_reason', 'last', 'last_real']);
    expect(g.days).toBe(7);
    expect(g.gates).toEqual([
      { gate: 'G2', pass: 1, fail: 1, warn: 0, skip: 0, total: 2, approval_rate: 0.5 },
      { gate: 'G3', pass: 1, fail: 1, warn: 0, skip: 0, total: 2, approval_rate: 0.5 },
      { gate: 'G4', pass: 0, fail: 1, warn: 0, skip: 0, total: 1, approval_rate: 0 },
      { gate: 'G9', pass: 1, fail: 1, warn: 0, skip: 0, total: 2, approval_rate: 0.5 },
      { gate: 'W1', pass: 0, fail: 0, warn: 1, skip: 0, total: 1, approval_rate: null },
    ]);
    expect(g.failures.map((f) => [f.gate, f.simulated, f.has_reason]).sort()).toEqual([['G2', false, true], ['G3', true, true], ['G4', true, true], ['G9', false, true]]);
    expect(g.failures.slice(-2).map((f) => f.gate)).toEqual(['G9', 'G2']);
    expect(Object.keys(g.failures[0]).sort()).toEqual(['at', 'error_signature', 'evidence_url', 'gate', 'has_reason', 'id', 'measured', 'pr', 'reason', 'runid', 'simulated', 'stage', 'subject', 'threshold', 'time'].sort());
    expect(g.failures_without_reason).toEqual({ count: 0, items: [] });
  });

  it('um item por gate conhecido, na ordem G1..G9, W1..W3, com o estado mais recente', async () => {
    const { last } = await get('/api/gates?days=7');
    expect(last.map((x) => x.gate)).toEqual(KNOWN_GATES);
    const by = Object.fromEntries(last.map((x) => [x.gate, x]));
    expect(by.G2).toMatchObject({ ran: true, status: 'pass', stage: 'pr', reason: 'sem erros', has_reason: true, run_url: RUN(11), pr: 7, simulated: false });
    expect(by.G9).toMatchObject({ ran: true, status: 'fail', reason: 'erro 59 % acima de 5 %', run_url: RUN(21) });
    // hora do fato (occurred_at), não a da gravação
    expect(Date.parse(by.G9.at)).toBeLessThan(Date.parse(by.G9.time));
    // backfill sem motivo: motivo nulo; link só https
    expect(by.W1).toMatchObject({ ran: true, status: 'warn', reason: null, has_reason: false, run_url: null });
  });

  it('gate sem execução no período: ran false e campos nulos', async () => {
    const { last } = await get('/api/gates?days=7');
    const g1 = last.find((x) => x.gate === 'G1');
    expect(g1).toEqual({ gate: 'G1', ran: false, status: null, at: null, time: null, stage: null, reason: null, has_reason: false, run_url: null, runid: null, pr: null, simulated: false });
    expect(last.filter((x) => !x.ran).map((x) => x.gate)).toEqual(['G1', 'G5', 'G6', 'G7', 'G8', 'G10', 'W2', 'W3']);
    // G10 (prova de comportamento do G9) entra na grade mesmo sem emitir eventos
    expect(last.find((x) => x.gate === 'G10')).toMatchObject({ ran: false, status: null });
    // com 30 dias o G1 entra
    const l30 = (await get('/api/gates?days=30')).last;
    expect(l30.find((x) => x.gate === 'G1')).toMatchObject({ ran: true, status: 'fail', reason: 'teste quebrado' });
  });
});

describe('GET /api/gates: simulado separado do real (last_real)', () => {
  it('lista dos 13 gates (G1 a G10, W1 a W3) nos dois campos', async () => {
    const g = await get('/api/gates?days=7');
    expect(KNOWN_GATES).toEqual(['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9', 'G10', 'W1', 'W2', 'W3']);
    expect(g.last.map((x) => x.gate)).toEqual(KNOWN_GATES);
    expect(g.last_real.map((x) => x.gate)).toEqual(KNOWN_GATES);
  });

  it('último simulado com real anterior: last é o simulado, last_real é o real', async () => {
    const g = await get('/api/gates?days=7');
    expect(g.last.find((x) => x.gate === 'G3')).toMatchObject({ ran: true, status: 'fail', simulated: true, run_url: RUN(51) });
    expect(g.last_real.find((x) => x.gate === 'G3')).toMatchObject({ ran: true, status: 'pass', simulated: false, run_url: RUN(50) });
  });

  it('só simulado, sem real: last_real sem execução', async () => {
    const g = await get('/api/gates?days=7');
    expect(g.last.find((x) => x.gate === 'G4')).toMatchObject({ ran: true, status: 'fail', simulated: true });
    expect(g.last_real.find((x) => x.gate === 'G4')).toMatchObject({ ran: false, status: null, simulated: false });
  });

  it('só real: last e last_real iguais', async () => {
    const g = await get('/api/gates?days=7');
    for (const id of ['G2', 'G9', 'W1']) expect(g.last_real.find((x) => x.gate === id)).toEqual(g.last.find((x) => x.gate === id));
    expect(g.last_real.some((x) => x.simulated)).toBe(false);
  });
});

describe('render: grade de saúde com o último estado real', () => {
  it('cada célula mostra o último estado, a hora, o motivo no título e o link do run', async () => {
    const { APP_JS } = await import('../src/dashboard.js');
    const { runApp } = await import('./fake-dom.js');
    const doc = await runApp(APP_JS, (path, init) => call(path.replace(/days=\d+/, 'days=7'), { ...init, headers: { cookie } }));
    const cells = doc.getElementById('saude').children;
    expect(cells.map((c) => c.children[0].textContent)).toEqual(KNOWN_GATES);
    expect(cells).toHaveLength(13);
    const by = Object.fromEntries(cells.map((c) => [c.children[0].textContent, c]));
    // G2 reprovou antes e aprovou depois: a grade mostra Aprovado (antes mostrava "Reprovou" por contagem)
    expect(by.G2.className).toBe('celula ok');
    expect(by.G2.children[1].textContent).toBe('Aprovado');
    expect(by.G2.children[0].tagName).toBe('A');
    expect(by.G2.children[0].getAttribute('href')).toBe(RUN(11));
    expect(by.G9.className).toBe('celula falha');
    expect(by.G9.children[1].textContent).toBe('Reprovado');
    expect(by.G9.getAttribute('title')).toContain('Motivo: erro 59 % acima de 5 %');
    expect(by.G9.children[2].textContent).toMatch(/^\d\d\/\d\d \d\d:\d\d$/);
    expect(by.W1.getAttribute('title')).toContain('Sem motivo registrado');
    expect(by.W1.children[0].tagName).toBe('B'); // link http recusado na API
    expect(by.G1.className).toBe('celula neutro');
    expect(by.G1.children[1].textContent).toBe('Sem execução');
    expect(by.G1.children[2].textContent).toBe('–');
    // último simulado com real anterior: selo Simulado neutro + o último estado real (não vermelho)
    expect(by.G3.className).toBe('celula ok com-sim');
    expect(by.G3.children.map((c) => c.textContent).slice(1, 3)).toEqual(['Simulado', 'Real: Aprovado']);
    expect(by.G3.children[1].className).toBe('est sim');
    expect(by.G3.children[0].getAttribute('href')).toBe(RUN(50));
    expect(by.G3.getAttribute('title')).toContain('Último evento simulado (falha injetada, fora da conta)');
    // só simulado: neutro, sem execução real
    expect(by.G4.className).toBe('celula neutro com-sim');
    expect(by.G4.children[2].textContent).toBe('Real: sem execução');
    // só real: sem selo Simulado
    expect(by.G9.children.map((c) => c.textContent)).not.toContain('Simulado');
    expect(by.G10.children[1].textContent).toBe('Sem execução');
    // o resumo conta só os reais: G2, G3 aprovados; G9 reprovado; W1 aviso
    expect(doc.getElementById('saude-total').textContent).toBe('2de 4 aprovados');
    expect(doc.getElementById('r-gates').textContent).toBe('1 reprovado agora');
    // a tabela traz o último estado e o motivo junto das contagens
    const g9 = doc.getElementById('gates-tabela').children[8];
    expect(doc.getElementById('gates-tabela').children[2].children[1].textContent).toMatch(/^Aprovado em .*\(último evento simulado em /);
    expect(g9.children.map((c) => c.textContent).slice(0, 3)).toEqual(['G9', expect.stringMatching(/^Reprovado em /), 'erro 59 % acima de 5 %']);
  });
});
