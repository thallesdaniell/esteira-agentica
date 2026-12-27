import { describe, expect, it } from 'vitest';
import { call, gateEvent, post, repeats, rows, SHA } from './helpers.js';

describe('POST /events', () => {
  it('sem token responde 401 e não grava', async () => {
    const e = await gateEvent({ gate: 'G2' }, { runId: 11 });
    const res = await post('/events', e, null);
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe('Bearer');
    expect(await rows('id = ?1', e.id)).toHaveLength(0);
  });

  it('token errado responde 401', async () => {
    const res = await post('/events', await gateEvent(), 'outro-token');
    expect(res.status).toBe(401);
  });

  it('aceita um evento e um lote', async () => {
    const a = await gateEvent({ gate: 'G3' }, { runId: 12 });
    const b = await gateEvent({ gate: 'G4' }, { runId: 12 });
    const r1 = await post('/events', a);
    expect(r1.status).toBe(202);
    expect(await r1.json()).toEqual({ accepted: 1, written: 1, ignored: 0 });
    const r2 = await post('/events', [b]);
    expect((await r2.json()).written).toBe(1);
    expect(await rows('runid = ?1', 12)).toHaveLength(2);
  });

  it('evento repetido não duplica (INSERT OR IGNORE pelo id)', async () => {
    const e = await gateEvent({ gate: 'G5' }, { runId: 13 });
    await post('/events', e);
    const again = await post('/events', [e, e]);
    expect(await again.json()).toEqual({ accepted: 2, written: 0, ignored: 2 });
    expect(await rows('id = ?1', e.id)).toHaveLength(1);
  });

  it('mesmo id e mesmo corpo com outro time: duplicata idempotente (202), vale o 1º time', async () => {
    const e = await gateEvent({ gate: 'G8' }, { runId: 22 });
    await post('/events', e);
    const later = { ...e, time: '2026-12-18T10:05:00Z' };
    const res = await post('/events', later);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ accepted: 1, written: 0, ignored: 1 });
    const [r] = await rows('id = ?1', e.id);
    expect(JSON.parse(r.event).time).toBe('2026-12-18T10:00:00.000Z');
    expect((await repeats(e.id)).map((x) => [x.outcome, x.channel, x.event])).toEqual([['duplicate', 'api', null]]);
  });

  it('mesmo id com outro corpo: 409, nada é sobrescrito, conflito registrado e o resto do lote gravado', async () => {
    const e = await gateEvent({ gate: 'W1', status: 'pass', reason: 'SBOM gerado' }, { runId: 23 });
    expect((await post('/events', e)).status).toBe(202);
    const changed = { ...e, data: { ...e.data, status: 'fail', reason: 'SBOM ausente' } };
    const novo = await gateEvent({ gate: 'W3' }, { runId: 23 });
    const res = await post('/events', [novo, changed]);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body).toMatchObject({ accepted: 2, written: 1, ignored: 0, conflicts: [{ index: 1, id: e.id, type: 'pipeline.gate.finished' }] });
    expect(body.error).toContain('append-only');
    const [r] = await rows('id = ?1', e.id);
    expect(JSON.parse(r.event).data.reason).toBe('SBOM gerado'); // original intacto
    const reps = await repeats(e.id);
    expect(reps).toHaveLength(1);
    expect(reps[0]).toMatchObject({ outcome: 'conflict', channel: 'api' });
    expect(JSON.parse(reps[0].event).data.reason).toBe('SBOM ausente'); // a cópia recusada fica para auditoria
    expect(await rows('id = ?1', novo.id)).toHaveLength(1);
    // reenviar o mesmo conflito continua 409 (e é registrado de novo), o original nunca muda
    expect((await post('/events', changed)).status).toBe(409);
    expect(await repeats(e.id)).toHaveLength(2);
  });

  it('mesmo id duas vezes no mesmo lote com corpos diferentes: o 1º vale, o 2º é conflito', async () => {
    const e = await gateEvent({ gate: 'G1' }, { runId: 24 });
    const other = { ...e, data: { ...e.data, measured: 1 } };
    const res = await post('/events', [e, other]);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ written: 1, conflicts: [{ index: 1, id: e.id }] });
    expect(JSON.parse((await rows('id = ?1', e.id))[0].event).data.measured).toBe(58);
  });

  it('schema inválido: 400 dizendo o campo (obrigatório ausente)', async () => {
    const e = await gateEvent({}, { runId: 14 });
    delete e.data.reason;
    const res = await post('/events', e);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.field).toBe('data.reason');
    expect(await rows('id = ?1', e.id)).toHaveLength(0);
  });

  it('schema inválido: enum, padrão do subject e envelope', async () => {
    const bad = await gateEvent({ status: 'talvez' }, { runId: 15 });
    expect((await (await post('/events', bad)).json()).field).toBe('data.status');

    const sha = await gateEvent({}, { runId: 16 });
    sha.subject = 'não-é-sha';
    expect((await (await post('/events', sha)).json()).field).toBe('subject');

    const spec = await gateEvent({}, { runId: 17 });
    spec.specversion = '0.3';
    expect((await (await post('/events', spec)).json()).field).toBe('specversion');

    const extra = await gateEvent({}, { runId: 18 });
    extra.campo_desconhecido = 1;
    expect((await (await post('/events', extra)).json()).field).toBe('campo_desconhecido');

    const tipo = await gateEvent({}, { runId: 19 });
    tipo.type = 'ai.recommendation';
    expect((await (await post('/events', tipo)).json()).field).toBe('type');
  });

  it('lote atômico: um inválido rejeita o lote todo e informa o índice', async () => {
    const ok = await gateEvent({ gate: 'G6' }, { runId: 20 });
    const bad = await gateEvent({ gate: 'G99' }, { runId: 20 });
    const res = await post('/events', [ok, bad]);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ index: 1, field: 'data.gate' });
    expect(await rows('runid = ?1', 20)).toHaveLength(0);
  });

  it('JSON inválido, lote vazio e lote grande demais', async () => {
    expect((await post('/events', '{nope')).status).toBe(400);
    expect((await post('/events', [])).status).toBe(400);
    const e = await gateEvent();
    expect((await post('/events', Array(501).fill(e))).status).toBe(413);
  });

  it('normaliza time para UTC', async () => {
    const e = await gateEvent({ gate: 'G7' }, { runId: 21 });
    e.time = '2026-12-18T07:00:00-03:00';
    await post('/events', e);
    const [r] = await rows('id = ?1', e.id);
    expect(JSON.parse(r.event).time).toBe('2026-12-18T10:00:00.000Z');
    expect(JSON.parse(r.event).subject).toBe(SHA);
  });

  it('rotas: healthz, 404 e 405', async () => {
    expect((await call('/healthz')).status).toBe(200);
    expect((await call('/nada')).status).toBe(404);
    expect((await call('/events')).status).toBe(405);
  });
});

describe('módulo do Worker', () => {
  it('só tem o export default (o workerd recusa exports nomeados que não são handlers)', async () => {
    const mod = await import('../src/index.js');
    expect(Object.keys(mod)).toEqual(['default']);
  });

  it('AUTH_MODE=access desliga o login por senha', async () => {
    const mod = await import('../src/index.js');
    const res = await mod.default.fetch(new Request('https://x/login', { method: 'POST', body: new URLSearchParams({ password: 'x' }) }), { AUTH_MODE: 'access' });
    expect(res.status).toBe(404);
    const page = await mod.default.fetch(new Request('https://x/', { redirect: 'manual' }), { AUTH_MODE: 'access' });
    expect(page.status).toBe(303);
  });
});
