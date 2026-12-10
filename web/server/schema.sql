CREATE SCHEMA IF NOT EXISTS fantahub;

CREATE TABLE IF NOT EXISTS fantahub.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  display_name text NOT NULL,
  email_verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS fantahub.account_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  purpose text NOT NULL CHECK(purpose IN ('verify_email','password_reset')),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS account_tokens_user_purpose_idx ON fantahub.account_tokens(user_id,purpose,expires_at);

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
  badge_emoji text NOT NULL DEFAULT '⚽',
  primary_color text NOT NULL DEFAULT '#8ed65b',
  secondary_color text NOT NULL DEFAULT '#173528',
  kit_pattern text NOT NULL DEFAULT 'solid',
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
  purchase_price numeric(10,0),
  loan_to_team_id uuid REFERENCES fantahub.teams(id) ON DELETE SET NULL,
  photo_url text,
  photo_credit text,
  photo_license text,
  photo_source_url text,
  photo_checked_at timestamptz,
  photo_attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(team_id, player_name)
);
CREATE TABLE IF NOT EXISTS fantahub.roster_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES fantahub.teams(id) ON DELETE CASCADE,
  roster_entry_id uuid,
  player_name text NOT NULL,
  action text NOT NULL CHECK(action IN ('add','update','delete')),
  before_data jsonb,
  after_data jsonb,
  changed_by uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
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
  games_played integer NOT NULL DEFAULT 0,
  wins integer NOT NULL DEFAULT 0,
  draws integer NOT NULL DEFAULT 0,
  losses integer NOT NULL DEFAULT 0,
  goals_for integer NOT NULL DEFAULT 0,
  goals_against integer NOT NULL DEFAULT 0,
  goal_difference integer NOT NULL DEFAULT 0,
  PRIMARY KEY(snapshot_id, team_id)
);
CREATE TABLE IF NOT EXISTS fantahub.imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK(kind IN ('rosters','standings','calendar','results','mixed','listone')),
  checksum text,
  status text NOT NULL DEFAULT 'completed',
  row_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS fantahub.player_availability (
  league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
  player_name text NOT NULL,
  status text NOT NULL CHECK(status IN ('available','injured','suspended','red_card','doubtful')),
  reason text NOT NULL DEFAULT '',
  source text NOT NULL DEFAULT '',
  checked_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  updated_by uuid REFERENCES fantahub.users(id) ON DELETE SET NULL,
  PRIMARY KEY(league_id,player_name)
);
CREATE INDEX IF NOT EXISTS player_availability_expiry_idx ON fantahub.player_availability(league_id,expires_at);
CREATE TABLE IF NOT EXISTS fantahub.player_news_syncs (
  league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES fantahub.teams(id) ON DELETE CASCADE,
  checked_at timestamptz NOT NULL DEFAULT now(),
  players_checked integer NOT NULL DEFAULT 0,
  signals_found integer NOT NULL DEFAULT 0,
  PRIMARY KEY(league_id,team_id)
);

CREATE TABLE IF NOT EXISTS fantahub.player_catalog (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
  season text NOT NULL,
  player_name text NOT NULL,
  role text NOT NULL CHECK(role IN ('P','D','C','A')),
  club text NOT NULL DEFAULT '',
  quotation numeric(10,2),
  fvm numeric(10,2),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(league_id,season,player_name)
);

CREATE TABLE IF NOT EXISTS fantahub.transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
  team_from_id uuid REFERENCES fantahub.teams(id) ON DELETE SET NULL,
  team_to_id uuid REFERENCES fantahub.teams(id) ON DELETE SET NULL,
  player_name text NOT NULL,
  credits numeric(10,0) NOT NULL DEFAULT 0,
  kind text NOT NULL DEFAULT 'scambio' CHECK(kind IN ('scambio','acquisto','svincolo','plusvalenza')),
  confirmed boolean NOT NULL DEFAULT false,
  purchase_price_at_sale numeric(10,0),
  profit numeric(10,0),
  created_at timestamptz NOT NULL DEFAULT now()
);


CREATE TABLE IF NOT EXISTS fantahub.legends_game_profiles(league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,coins integer NOT NULL DEFAULT 500 CHECK(coins>=0),reputation integer NOT NULL DEFAULT 0 CHECK(reputation>=0),level integer NOT NULL DEFAULT 1 CHECK(level>0),stadium_level integer NOT NULL DEFAULT 1 CHECK(stadium_level BETWEEN 1 AND 20),academy_level integer NOT NULL DEFAULT 1 CHECK(academy_level BETWEEN 1 AND 20),scouting_level integer NOT NULL DEFAULT 1 CHECK(scouting_level BETWEEN 1 AND 20),training_level integer NOT NULL DEFAULT 1 CHECK(training_level BETWEEN 1 AND 20),last_training date,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(league_id,user_id));
CREATE TABLE IF NOT EXISTS fantahub.legends_game_actions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,action_code text NOT NULL,action_day date NOT NULL DEFAULT CURRENT_DATE,coins_delta integer NOT NULL DEFAULT 0,reputation_delta integer NOT NULL DEFAULT 0,detail text NOT NULL DEFAULT '',created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(league_id,user_id,action_code,action_day));
CREATE TABLE IF NOT EXISTS fantahub.legends_game_scouts(league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,player_name text NOT NULL,role text NOT NULL CHECK(role IN ('P','D','C','A')),club text NOT NULL DEFAULT '',fvm numeric(10,2),discovered_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(league_id,user_id,player_name));
CREATE TABLE IF NOT EXISTS fantahub.legends_profiles (
  league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
  nickname text NOT NULL CHECK(char_length(nickname) BETWEEN 2 AND 24),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(league_id,user_id)
);
CREATE TABLE IF NOT EXISTS fantahub.legends_xp_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES fantahub.teams(id) ON DELETE CASCADE,
  source_key text NOT NULL,
  mission_code text NOT NULL,
  points integer NOT NULL CHECK(points>0),
  title text NOT NULL,
  detail text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(league_id,user_id,source_key)
);
CREATE TABLE IF NOT EXISTS fantahub.legends_trophies (
  league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES fantahub.teams(id) ON DELETE CASCADE,
  code text NOT NULL,
  title text NOT NULL,
  description text NOT NULL,
  earned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(league_id,user_id,code)
);
CREATE INDEX IF NOT EXISTS legends_xp_leaderboard_idx ON fantahub.legends_xp_events(league_id,user_id);

-- Inviti condivisibili e revocabili. Il token in chiaro non viene mai salvato.
CREATE TABLE IF NOT EXISTS fantahub.league_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  created_by uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE RESTRICT,
  expires_at timestamptz NOT NULL,
  max_uses integer NOT NULL DEFAULT 50 CHECK(max_uses BETWEEN 1 AND 500),
  uses_count integer NOT NULL DEFAULT 0 CHECK(uses_count >= 0),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS league_invites_league_idx ON fantahub.league_invites(league_id);

-- Struttura pronta per i piani: nessun pagamento viene attivato in questa fase.
CREATE TABLE IF NOT EXISTS fantahub.subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope text NOT NULL CHECK(scope IN ('user','league')),
  user_id uuid REFERENCES fantahub.users(id) ON DELETE CASCADE,
  league_id uuid REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
  plan_code text NOT NULL CHECK(plan_code IN ('individual_premium','league_premium','complete_premium')),
  status text NOT NULL DEFAULT 'inactive' CHECK(status IN ('inactive','active','past_due','cancelled','expired')),
  starts_at timestamptz,
  ends_at timestamptz,
  provider text,
  provider_reference text,
  provider_customer_id text,
  provider_subscription_id text,
  provider_price_id text,
  provider_subscription_item_id text,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((scope='user' AND user_id IS NOT NULL AND league_id IS NULL) OR (scope='league' AND league_id IS NOT NULL AND user_id IS NULL))
);
CREATE INDEX IF NOT EXISTS subscriptions_user_idx ON fantahub.subscriptions(user_id);
CREATE INDEX IF NOT EXISTS subscriptions_league_idx ON fantahub.subscriptions(league_id);

CREATE TABLE IF NOT EXISTS fantahub.plan_features (
  plan_code text NOT NULL CHECK(plan_code IN ('free','individual_premium','league_premium','complete_premium')),
  feature_code text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  PRIMARY KEY(plan_code,feature_code)
);
INSERT INTO fantahub.plan_features(plan_code,feature_code,enabled) VALUES
  ('free','league_management',true),('free','basic_rosters',true),('free','basic_standings',true),
  ('individual_premium','advanced_ai',true),('individual_premium','personal_analytics',true),('individual_premium','trade_advisor',true),
  ('league_premium','advanced_ai',true),('league_premium','personal_analytics',true),('league_premium','trade_advisor',true),('league_premium','fantalegends',true),('league_premium','league_reports',true),
  ('complete_premium','advanced_ai',true),('complete_premium','personal_analytics',true),('complete_premium','trade_advisor',true),('complete_premium','fantalegends',true),('complete_premium','league_reports',true)
ON CONFLICT(plan_code,feature_code) DO NOTHING;

CREATE TABLE IF NOT EXISTS fantahub.billing_events (
  provider_event_id text PRIMARY KEY,
  event_type text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS fantahub.ai_global_daily_usage (
  usage_date date PRIMARY KEY DEFAULT current_date,
  request_count integer NOT NULL DEFAULT 0 CHECK(request_count>=0)
);
CREATE TABLE IF NOT EXISTS fantahub.ai_daily_usage (
  user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
  usage_date date NOT NULL DEFAULT current_date,
  request_count integer NOT NULL DEFAULT 0 CHECK(request_count>=0),
  PRIMARY KEY(user_id,usage_date)
);
CREATE TABLE IF NOT EXISTS fantahub.ai_usage (
  user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
  league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
  usage_date date NOT NULL DEFAULT current_date,
  request_count integer NOT NULL DEFAULT 0 CHECK(request_count>=0),
  PRIMARY KEY(user_id,league_id,usage_date)
);
CREATE UNIQUE INDEX IF NOT EXISTS subscriptions_provider_subscription_idx
  ON fantahub.subscriptions(provider,provider_subscription_id) WHERE provider_subscription_id IS NOT NULL;

