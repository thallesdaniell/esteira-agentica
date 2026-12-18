-- Base única de eventos da esteira (docs/events.md).
-- Append-only: id é a chave; o Worker grava com INSERT ... ON CONFLICT(id) e
-- só substitui uma linha pela cópia MAIS COMPLETA do mesmo fato (mesmo id e
-- mesmo tipo, mais campos medidos). Nunca há UPDATE/DELETE fora disso.
CREATE TABLE IF NOT EXISTS events (
  id            TEXT PRIMARY KEY,
  type          TEXT NOT NULL,
  source        TEXT NOT NULL,
  subject       TEXT,
  time          TEXT NOT NULL,     -- RFC 3339 normalizado para UTC (toISOString)
  deployid      TEXT,
  runid         INTEGER,
  runattempt    INTEGER,
  pr            INTEGER,
  env           TEXT NOT NULL,
  schemaversion TEXT NOT NULL,
  completeness  INTEGER NOT NULL DEFAULT 0,
  event         TEXT NOT NULL,     -- envelope CloudEvents completo (JSON)
  received_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_type_time ON events (type, time);
CREATE INDEX IF NOT EXISTS idx_events_deployid ON events (deployid, time);
CREATE INDEX IF NOT EXISTS idx_events_runid ON events (runid);
CREATE INDEX IF NOT EXISTS idx_events_subject ON events (subject);
