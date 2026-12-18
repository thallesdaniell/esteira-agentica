/**
 * Acesso ao D1. A tabela events é append-only: um id repetido NÃO duplica.
 * Única exceção, documentada em docs/events.md: quando o mesmo id (o mesmo
 * fato) chega de duas fontes, a cópia mais completa (mais campos medidos)
 * substitui a menos completa. Ex.: a etapa do canary vista pelo Argo Rollouts
 * notifications (sem taxa de erro) e pelo e2e (com a taxa medida).
 */
import { completeness } from './lib/events.js';

const UPSERT = `INSERT INTO events (id, type, source, subject, time, deployid, runid, runattempt, pr, env, schemaversion, completeness, event, received_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
ON CONFLICT(id) DO UPDATE SET
  time = excluded.time, source = excluded.source, completeness = excluded.completeness,
  event = excluded.event, received_at = excluded.received_at
WHERE excluded.type = events.type AND excluded.completeness > events.completeness`;

export async function insertEvents(db, events, now = new Date()) {
  if (events.length === 0) return { written: 0 };
  const receivedAt = now.toISOString();
  const stmt = db.prepare(UPSERT);
  const results = await db.batch(
    events.map((e) => {
      const ev = { ...e, time: new Date(Date.parse(e.time)).toISOString() };
      return stmt.bind(
        ev.id, ev.type, ev.source, ev.subject ?? null, ev.time, ev.deployid ?? null, ev.runid ?? null,
        ev.runattempt ?? null, ev.pr ?? null, ev.env, ev.schemaversion, completeness(ev.data), JSON.stringify(ev), receivedAt,
      );
    }),
  );
  return { written: results.reduce((n, r) => n + ((r.meta && r.meta.changes) || 0), 0) };
}

const parse = (rows) => rows.map((r) => JSON.parse(r.event));

export async function eventsByTypes(db, types, { since = null, limit = 5000 } = {}) {
  const marks = types.map((_, i) => `?${i + 1}`).join(',');
  const sinceClause = since ? ` AND time >= ?${types.length + 1}` : '';
  const sql = `SELECT event FROM events WHERE type IN (${marks})${sinceClause} ORDER BY time ASC LIMIT ${Number(limit)}`;
  const { results } = await db.prepare(sql).bind(...types, ...(since ? [since] : [])).all();
  return parse(results);
}

export async function eventsByPrefix(db, prefix, { since = null, limit = 1000 } = {}) {
  const { results } = await db
    .prepare(`SELECT event FROM events WHERE type LIKE ?1 AND time >= ?2 ORDER BY time DESC LIMIT ${Number(limit)}`)
    .bind(`${prefix}%`, since || '0000')
    .all();
  return parse(results);
}

export async function deployEvents(db, deployid) {
  const { results } = await db.prepare('SELECT event FROM events WHERE deployid = ?1 ORDER BY time ASC').bind(deployid).all();
  return parse(results);
}

/** Gates ligados a um deploy: mesmo run do GitHub Actions ou mesmo commit (fora do PR). */
export async function gatesFor(db, { runIds = [], subject = null }) {
  const ids = [...new Set(runIds.filter(Boolean))];
  const marks = ids.map((_, i) => `?${i + 2}`).join(',');
  const runClause = ids.length ? ` OR runid IN (${marks})` : '';
  const { results } = await db
    .prepare(`SELECT event FROM events WHERE type = 'pipeline.gate.finished' AND (subject = ?1${runClause}) ORDER BY time ASC LIMIT 500`)
    .bind(subject || '-', ...ids)
    .all();
  // mesmo run: sempre; só pelo commit: gates do release (o G9 e o PR de outro run não são deste deploy)
  return parse(results).filter((e) => ids.includes(e.runid) || e.data.stage === 'release');
}

export async function gateCounts(db, since) {
  const { results } = await db
    .prepare(
      `SELECT json_extract(event, '$.data.gate') AS gate, json_extract(event, '$.data.status') AS status, COUNT(*) AS n
       FROM events WHERE type = 'pipeline.gate.finished' AND time >= ?1 GROUP BY gate, status`,
    )
    .bind(since)
    .all();
  return results;
}

export async function lastGateFailures(db, since, limit = 20) {
  const { results } = await db
    .prepare(
      `SELECT event FROM events WHERE type = 'pipeline.gate.finished' AND time >= ?1
       AND json_extract(event, '$.data.status') = 'fail' ORDER BY time DESC LIMIT ?2`,
    )
    .bind(since, limit)
    .all();
  return parse(results);
}

export async function meta(db) {
  const row = await db.prepare('SELECT COUNT(*) AS total, MAX(time) AS last_event_at, MAX(received_at) AS last_received_at FROM events').first();
  return row || { total: 0, last_event_at: null, last_received_at: null };
}
