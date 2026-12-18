import { describe, expect, it } from 'vitest';
import ndjson from './fixtures/backfill.ndjson?raw';
import { call, login, post, rows } from './helpers.js';

// gerado por scripts/backfill-events.js a partir de test/fixtures/ (o teste do repo
// test/scripts/backfill.test.js garante que este arquivo está em dia com o código)
const events = ndjson.trim().split('\n').map((l) => JSON.parse(l));

describe('backfill (learning-data + GitHub Deployments)', () => {
  it('é aceito pelo Worker e rodar de novo não duplica nada', async () => {
    const first = await (await post('/events', events)).json();
    expect(first.accepted).toBe(events.length);
    const count = (await rows("json_extract(event, '$.data.backfill') = 1 OR deployid LIKE 'gh-%'")).length;
    const second = await (await post('/events', events)).json();
    expect(second).toEqual({ accepted: events.length, written: 0, ignored: events.length });
    expect((await rows("json_extract(event, '$.data.backfill') = 1 OR deployid LIKE 'gh-%'")).length).toBe(count);
    const ids = new Set(events.map((e) => e.id));
    expect((await rows(`id IN (${[...ids].map(() => '?').join(',')})`, ...ids)).length).toBe(ids.size);
  });

  it('aparece no dashboard: linha do tempo do rollback histórico com a taxa que disparou', async () => {
    const cookie = await login();
    const rb = events.find((e) => e.type === 'deploy.rollback' && e.data.restored_at);
    const t = await (await call(`/api/deploys/${rb.deployid}`, { headers: { cookie } })).json();
    expect(t.deploy).toMatchObject({ result: 'aborted', rollback: true });
    expect(t.deploy.max_error_rate).toBeGreaterThan(0.05);
    expect(t.timeline.filter((e) => e.data.stage === 'deploy').every((e) => t.timeline.some((x) => x.type === 'deploy.finished' && x.runid === e.runid))).toBe(true);
    expect(t.timeline.map((e) => e.type)).toEqual(expect.arrayContaining(['deploy.started', 'deploy.rollback', 'deploy.finished']));
  });
});
