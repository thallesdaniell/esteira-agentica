import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { call, gateEvent, login, post, rows } from './helpers.js';

// Extensão aditiva do schema v1 (docs/events.md, histórico do schema): data.gate aceita G10.
let cookie;

beforeAll(async () => {
  await env.DB.prepare('DELETE FROM events').run();
  cookie = await login();
});

describe('G10 na base de eventos', () => {
  it('POST /events aceita pipeline.gate.finished do G10 (stage release)', async () => {
    const e = await gateEvent({ gate: 'G10', status: 'pass', reason: 'canary com falha abortou; canary sadio chegou a 100%', stage: 'release' }, { runId: 900 });
    const res = await post('/events', e);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ accepted: 1, written: 1, ignored: 0 });
    expect(await rows('id = ?1', e.id)).toHaveLength(1);
  });

  it('gate fora do catálogo continua recusado (G11, G0), dizendo o campo', async () => {
    for (const gate of ['G11', 'G0', 'W4']) {
      const res = await post('/events', await gateEvent({ gate }, { runId: 901 }));
      expect(res.status, gate).toBe(400);
      expect((await res.json()).field, gate).toBe('data.gate');
    }
  });

  it('/api/gates mostra o último estado do G10 em last e last_real', async () => {
    const r = await call('/api/gates?days=30', { headers: { cookie } });
    expect(r.status).toBe(200);
    const body = await r.json();
    for (const k of ['last', 'last_real']) {
      expect(body[k].map((x) => x.gate)).toContain('G10');
      expect(body[k].find((x) => x.gate === 'G10'), k).toMatchObject({ ran: true, status: 'pass', stage: 'release', simulated: false });
    }
  });
});
