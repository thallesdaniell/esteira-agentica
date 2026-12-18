-- Base única de eventos da esteira (docs/events.md).
-- Append-only (memória e auditoria): o Worker grava com INSERT OR IGNORE e
-- nunca faz UPDATE nem DELETE em events. Informação que chega depois vira um
-- evento novo que aponta para o primeiro (ex.: deploy.canary.measured ->
-- step_event_id, deploy.finished -> rollback_event_id).
--   mesmo id + mesmo corpo (body_hash) -> duplicata ignorada (registrada em event_repeats)
--   mesmo id + outro corpo             -> 409, a cópia recusada fica em event_repeats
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
  body_hash     TEXT NOT NULL,     -- sha256 do envelope canônico sem o time (lib/events.js bodyHash)
  channel       TEXT NOT NULL,     -- por onde a 1ª cópia chegou: api (POST /events) | argo-hook (POST /hooks/argo-rollouts)
  event         TEXT NOT NULL,     -- envelope CloudEvents completo (JSON)
  received_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_type_time ON events (type, time);
CREATE INDEX IF NOT EXISTS idx_events_deployid ON events (deployid, time);
CREATE INDEX IF NOT EXISTS idx_events_runid ON events (runid);
CREATE INDEX IF NOT EXISTS idx_events_subject ON events (subject);

-- Cada cópia repetida que chegou depois da primeira (também append-only).
CREATE TABLE IF NOT EXISTS event_repeats (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id     TEXT NOT NULL,
  outcome      TEXT NOT NULL CHECK (outcome IN ('duplicate', 'conflict')),
  channel      TEXT NOT NULL,
  body_hash    TEXT NOT NULL,
  event        TEXT,             -- só nos conflitos: a cópia recusada, para auditoria
  received_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_repeats_event ON event_repeats (event_id);
CREATE INDEX IF NOT EXISTS idx_repeats_outcome ON event_repeats (outcome, received_at);

-- Tentativas de login por senha que falharam (limite de tentativas, auth.js).
-- Só esta tabela tem DELETE: linhas com mais de 1 dia são descartadas.
CREATE TABLE IF NOT EXISTS login_failures (
  client  TEXT NOT NULL,         -- IP (CF-Connecting-IP)
  at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_failures ON login_failures (client, at);
CREATE INDEX IF NOT EXISTS idx_login_failures_at ON login_failures (at);
