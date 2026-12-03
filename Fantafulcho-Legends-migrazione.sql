-- Fantafulcho Legends: migrazione idempotente
-- Eseguire una sola volta nel SQL editor ReverHost sul database Fantafulcho.
-- Non modifica né elimina dati esistenti e non tocca whatsapp_auth.

BEGIN;

CREATE TABLE IF NOT EXISTS legends_profiles (
  whatsapp_jid TEXT PRIMARY KEY,
  team_id BIGINT NOT NULL REFERENCES teams(id),
  group_jid TEXT,
  nickname TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE legends_profiles ADD COLUMN IF NOT EXISTS group_jid TEXT;

CREATE TABLE IF NOT EXISTS legends_link_requests (
  id BIGSERIAL PRIMARY KEY,
  requester_jid TEXT NOT NULL,
  team_id BIGINT NOT NULL REFERENCES teams(id),
  group_jid TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS legends_one_pending_link_per_user
  ON legends_link_requests(requester_jid) WHERE status='pending';

CREATE TABLE IF NOT EXISTS legends_xp_events (
  id BIGSERIAL PRIMARY KEY,
  whatsapp_jid TEXT NOT NULL REFERENCES legends_profiles(whatsapp_jid),
  season_id BIGINT NOT NULL REFERENCES seasons(id),
  matchday_id BIGINT REFERENCES matchdays(id),
  event_key TEXT NOT NULL,
  event_type TEXT NOT NULL,
  xp INTEGER NOT NULL CHECK (xp>0),
  description TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(whatsapp_jid,event_key)
);

CREATE TABLE IF NOT EXISTS legends_mission_catalog (
  code TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  xp_reward INTEGER NOT NULL CHECK (xp_reward>0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE TABLE IF NOT EXISTS legends_mission_completions (
  id BIGSERIAL PRIMARY KEY,
  whatsapp_jid TEXT NOT NULL REFERENCES legends_profiles(whatsapp_jid),
  mission_code TEXT NOT NULL REFERENCES legends_mission_catalog(code),
  mission_key TEXT NOT NULL,
  season_id BIGINT NOT NULL REFERENCES seasons(id),
  matchday_id BIGINT REFERENCES matchdays(id),
  xp_awarded INTEGER NOT NULL,
  completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(whatsapp_jid,mission_code,mission_key)
);

CREATE TABLE IF NOT EXISTS legends_trophies (
  id BIGSERIAL PRIMARY KEY,
  whatsapp_jid TEXT NOT NULL REFERENCES legends_profiles(whatsapp_jid),
  trophy_code TEXT NOT NULL,
  season_id BIGINT NOT NULL REFERENCES seasons(id),
  matchday_id BIGINT REFERENCES matchdays(id),
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  awarded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(whatsapp_jid,trophy_code,season_id,matchday_id)
);
CREATE TABLE IF NOT EXISTS legends_events (
  id BIGSERIAL PRIMARY KEY,
  whatsapp_jid TEXT NOT NULL REFERENCES legends_profiles(whatsapp_jid),
  group_jid TEXT,
  event_type TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS legends_group_settings (
  group_jid TEXT PRIMARY KEY,
  weekly_summary BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS legends_weekly_summaries (
  group_jid TEXT NOT NULL,
  week_key TEXT NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(group_jid,week_key)
);

-- Promemoria automatico della formazione circa 2 ore prima della prima partita di ogni giornata Serie A.
-- I gruppi vengono attivati automaticamente quando il bot riceve un messaggio nel gruppo.
CREATE TABLE IF NOT EXISTS serie_a_reminder_settings (
  group_jid TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS serie_a_reminders_sent (
  group_jid TEXT NOT NULL,
  season_code TEXT NOT NULL,
  gameweek INTEGER NOT NULL,
  kickoff_at TIMESTAMPTZ NOT NULL,
  first_match TEXT NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (group_jid, season_code, gameweek)
);

INSERT INTO legends_mission_catalog(code,title,description,xp_reward) VALUES
 ('first_win','Prima vittoria','Vinci la tua prima partita Fantafulcho',40),
 ('three_goals','Tris offensivo','Segna almeno 3 gol in una partita',25),
 ('win_streak_3','Tre di fila','Ottieni 3 vittorie consecutive',60)
ON CONFLICT(code) DO NOTHING;

CREATE INDEX IF NOT EXISTS legends_xp_events_jid_created_idx ON legends_xp_events(whatsapp_jid,created_at DESC);
CREATE INDEX IF NOT EXISTS legends_trophies_jid_idx ON legends_trophies(whatsapp_jid,awarded_at DESC);
CREATE INDEX IF NOT EXISTS legends_events_jid_idx ON legends_events(whatsapp_jid,created_at DESC);

COMMIT;

-- Verifica: le tabelle Legends devono comparire qui.
SELECT table_name FROM information_schema.tables
WHERE table_schema='public' AND table_name LIKE 'legends_%'
ORDER BY table_name;
