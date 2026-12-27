/**
 * Acesso ao D1. A tabela events é append-only (memória e auditoria): INSERT OR
 * IGNORE, nunca UPDATE/DELETE. Um id que já existe:
 *   - com o mesmo corpo (body_hash): duplicata, ignorada (idempotente);
 *   - com outro corpo: conflito; a cópia recusada vai para event_repeats e o
 *     Worker responde 409. A linha original nunca muda.
 * Toda repetição (duplicata ou conflito) fica em event_repeats com o canal por
 * onde chegou (api | argo-hook): é assim que se confere que as duas fontes do
 * canary mandaram o mesmo fato.
 */
import { bodyHash } from './lib/events.js';

const INSERT = `INSERT OR IGNORE INTO events (id, type, source, subject, time, deployid, runid, runattempt, pr, env, schemaversion, body_hash, channel, event, received_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)`;
const REPEAT = 'INSERT INTO event_repeats (event_id, outcome, channel, body_hash, event, received_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)';

async function storedHashes(db, ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const { results } = await db.prepare(`SELECT id, body_hash FROM events WHERE id IN (${chunk.map((_, j) => `?${j + 1}`).join(',')})`).bind(...chunk).all();
    for (const r of results) out.set(r.id, r.body_hash);
  }
  return out;
}

/**
 * Grava um lote. Devolve { written, duplicates: [id], conflicts: [{ index, id }] }.
 * O INSERT do lote é atômico (db.batch); as repetições são registradas em seguida.
 */
export async function insertEvents(db, events, { channel = 'api', now = new Date() } = {}) {
  const out = { written: 0, duplicates: [], conflicts: [] };
  if (events.length === 0) return out;
  const receivedAt = now.toISOString();
  const prepared = await Promise.all(
    events.map(async (e) => {
      const ev = { ...e, time: new Date(Date.parse(e.time)).toISOString() };
      return { ev, hash: await bodyHash(ev) };
    }),
  );
  const stmt = db.prepare(INSERT);
  const results = await db.batch(
    prepared.map(({ ev, hash }) =>
      stmt.bind(
        ev.id, ev.type, ev.source, ev.subject ?? null, ev.time, ev.deployid ?? null, ev.runid ?? null,
        ev.runattempt ?? null, ev.pr ?? null, ev.env, ev.schemaversion, hash, channel, JSON.stringify(ev), receivedAt,
      ),
    ),
  );
  const repeated = [];
  results.forEach((r, i) => {
    if ((r.meta && r.meta.changes) || 0) out.written++;
    else repeated.push(i);
  });
  if (repeated.length === 0) return out;
  const stored = await storedHashes(db, [...new Set(repeated.map((i) => prepared[i].ev.id))]);
  const rep = db.prepare(REPEAT);
  const writes = repeated.map((i) => {
    const { ev, hash } = prepared[i];
    const same = stored.get(ev.id) === hash;
    if (same) out.duplicates.push(ev.id);
    else out.conflicts.push({ index: i, id: ev.id, type: ev.type });
    return rep.bind(ev.id, same ? 'duplicate' : 'conflict', channel, hash, same ? null : JSON.stringify(ev), receivedAt);
  });
  await db.batch(writes);
  return out;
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

/**
 * Último pipeline.gate.finished de cada gate desde \`since\`, pela hora do fato
 * (data.occurred_at quando existe, senão time); empate: o id maior.
 * realOnly: ignora os eventos simulados (falha injetada, simulated: true).
 */
export async function lastGateRuns(db, since, { realOnly = false } = {}) {
  const { results } = await db
    .prepare(
      `SELECT event FROM (
         SELECT event, ROW_NUMBER() OVER (
           PARTITION BY json_extract(event, '$.data.gate')
           ORDER BY COALESCE(json_extract(event, '$.data.occurred_at'), time) DESC, id DESC) AS rn
         FROM events WHERE type = 'pipeline.gate.finished' AND time >= ?1${realOnly ? " AND json_extract(event, '$.simulated') IS NOT 1" : ''})
       WHERE rn = 1`,
    )
    .bind(since)
    .all();
  return parse(results);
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

/** Por onde chegou cada evento de um deploy (1ª cópia) e as repetições (duplicatas e conflitos). */
export async function deliveries(db, deployid) {
  const { results: evs } = await db
    .prepare('SELECT id, type, channel, time, received_at FROM events WHERE deployid = ?1 ORDER BY time ASC')
    .bind(deployid)
    .all();
  if (evs.length === 0) return null;
  const { results: reps } = await db
    .prepare(
      `SELECT r.event_id, r.outcome, r.channel, r.received_at FROM event_repeats r
       JOIN events e ON e.id = r.event_id WHERE e.deployid = ?1 ORDER BY r.seq ASC`,
    )
    .bind(deployid)
    .all();
  return { events: evs, repeats: reps };
}

export async function conflictCount(db, since) {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM event_repeats WHERE outcome = 'conflict' AND received_at >= ?1").bind(since).first();
  return (row && row.n) || 0;
}

export async function meta(db) {
  const row = await db.prepare('SELECT COUNT(*) AS total, MAX(time) AS last_event_at, MAX(received_at) AS last_received_at FROM events').first();
  return row || { total: 0, last_event_at: null, last_received_at: null };
}
