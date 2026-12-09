CREATE SCHEMA IF NOT EXISTS fantahub;

CREATE TABLE IF NOT EXISTS fantahub.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  display_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS fantahub.sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON fantahub.sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON fantahub.sessions(expires_at);

CREATE TABLE IF NOT EXISTS fantahub.leagues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  season text NOT NULL,
  platform text NOT NULL DEFAULT 'manual',
  owner_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(owner_id, name, season)
);

CREATE TABLE IF NOT EXISTS fantahub.league_members (
  league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('owner','admin','member')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (league_id, user_id)
);

CREATE TABLE IF NOT EXISTS fantahub.teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(league_id, name)
);
CREATE TABLE IF NOT EXISTS fantahub.team_memberships (
  team_id uuid NOT NULL REFERENCES fantahub.teams(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(team_id,user_id)
);

CREATE TABLE IF NOT EXISTS fantahub.roster_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES fantahub.teams(id) ON DELETE CASCADE,
  player_name text NOT NULL,
  role text NOT NULL CHECK (role IN ('P','D','C','A')),
  purchase_price numeric(10,2),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(team_id, player_name)
);
CREATE TABLE IF NOT EXISTS fantahub.matchdays (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
  number integer NOT NULL CHECK(number > 0),
  starts_at timestamptz,
  UNIQUE(league_id, number)
);
CREATE TABLE IF NOT EXISTS fantahub.matches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  matchday_id uuid NOT NULL REFERENCES fantahub.matchdays(id) ON DELETE CASCADE,
  home_team_id uuid NOT NULL REFERENCES fantahub.teams(id) ON DELETE CASCADE,
  away_team_id uuid NOT NULL REFERENCES fantahub.teams(id) ON DELETE CASCADE,
  home_score numeric(6,2),
  away_score numeric(6,2),
  played boolean NOT NULL DEFAULT false,
  CHECK(home_team_id <> away_team_id),
  UNIQUE(matchday_id, home_team_id, away_team_id)
);
CREATE TABLE IF NOT EXISTS fantahub.standings_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
  imported_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS fantahub.standings_rows (
  snapshot_id uuid NOT NULL REFERENCES fantahub.standings_snapshots(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES fantahub.teams(id) ON DELETE CASCADE,
  position integer NOT NULL,
  points numeric(8,2) NOT NULL DEFAULT 0,
  fantasy_points numeric(10,2) NOT NULL DEFAULT 0,
  PRIMARY KEY(snapshot_id, team_id)
);
CREATE TABLE IF NOT EXISTS fantahub.imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK(kind IN ('rosters','standings','calendar','results','mixed')),
  checksum text,
  status text NOT NULL DEFAULT 'completed',
  row_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS fantahub.transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
  team_from_id uuid REFERENCES fantahub.teams(id) ON DELETE SET NULL,
  team_to_id uuid REFERENCES fantahub.teams(id) ON DELETE SET NULL,
  player_name text NOT NULL,
  credits numeric(10,2) NOT NULL DEFAULT 0,
  kind text NOT NULL DEFAULT 'scambio' CHECK(kind IN ('scambio','acquisto','svincolo','plusvalenza')),
  confirmed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
