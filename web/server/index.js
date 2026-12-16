import http from 'node:http';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';

const PORT = Number(process.env.PORT || process.env.FANTAHUB_PORT || 3100);
const DATABASE_URL = process.env.FANTAHUB_DATABASE_URL || process.env.DATABASE_URL;
const APP_ORIGIN = String(process.env.FANTAHUB_APP_ORIGIN || '').replace(/\/+$/,'');
const freeLaunchOpen = () => process.env.FANTAHUB_FREE_LAUNCH !== 'false';
const promoAdmin = user => (process.env.FANTAHUB_ADMIN_EMAILS||'').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean).includes(String(user?.email||'').toLowerCase());
const pool = DATABASE_URL ? new Pool({ connectionString: DATABASE_URL, ssl: process.env.PGSSL === 'require' ? { rejectUnauthorized: false } : undefined, max: 5 }) : null;
const SESSION_DAYS = 14;
const MAX_BODY = 2 * 1024 * 1024;
const attempts = new Map();

function cleanCommonsText(value){
  return String(value||'').replace(/<[^>]*>/g,' ').replace(/&amp;/g,'&').replace(/&#39;/g,"'").replace(/&quot;/g,'"').replace(/&nbsp;/g,' ').replace(/\s+/g,' ').trim().slice(0,240);
}
function normalizePlayerText(value){
  return String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('en')
    .replace(/\.[a-z0-9]{2,5}$/i,'').replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ');
}
async function findLicensedCommonsPortrait(playerName){
  const tokens=normalizePlayerText(playerName).split(' ').filter(token=>token.length>1);
  if(tokens.length<1)return null;
  const api='https://commons.wikimedia.org/w/api.php';
  const headers={'User-Agent':'FantaHub/1.1 (licensed football portrait lookup)','Accept':'application/json'};
  const surname=tokens[tokens.length-1],queries=[playerName,'"'+playerName+'" footballer',tokens.join(' ')+' football',surname+' '+tokens[0]+' footballer',tokens.slice().reverse().join(' ')],candidates=new Map();
  for(const query of queries){
    const searchUrl=api+'?action=query&list=search&srnamespace=6&srlimit=20&srsearch='+encodeURIComponent(query)+'&format=json';
    const response=await fetch(searchUrl,{headers,signal:AbortSignal.timeout(12000)});
    if(!response.ok)throw new Error('Wikimedia search HTTP '+response.status);
    const data=await response.json();
    for(const candidate of data.query?.search||[])if(candidate.title)candidates.set(candidate.title,candidate);
    if(candidates.size>=35)break;
  }
  const requiredTokens=tokens.length>2?[tokens[0],tokens[tokens.length-1]]:tokens;
  const ranked=[...candidates.values()].map(candidate=>{
    const title=normalizePlayerText(candidate.title),titleTokens=title.split(' ');
    return {...candidate,matched:requiredTokens.filter(token=>titleTokens.includes(token)).length};
  }).filter(candidate=>candidate.matched===requiredTokens.length);
  for(const candidate of ranked.slice(0,20)){
    const infoUrl=api+'?action=query&prop=imageinfo&titles='+encodeURIComponent(candidate.title)+'&iiprop=url|extmetadata|size&iiurlwidth=360&format=json';
    const response=await fetch(infoUrl,{headers,signal:AbortSignal.timeout(12000)});
    if(!response.ok)continue;
    const data=await response.json(),page=Object.values(data.query?.pages||{})[0],info=page?.imageinfo?.[0],meta=info?.extmetadata||{};
    const license=cleanCommonsText(meta.LicenseShortName?.value);
    // LicenseUrl può mancare per le immagini di pubblico dominio: conta la licenza dichiarata da Commons.
    const allowed=/^(?:CC0(?:\s|$)|CC BY(?:-SA)?(?:\s|$)|Public domain(?:\s|$))/i.test(license);
    if(!info?.thumburl||!/^https:\/\/[a-z0-9.-]+(?::\d+)?\//i.test(info.thumburl)||!allowed||Number(info.width||0)<180||Number(info.height||0)<180)continue;
    const credit=cleanCommonsText(meta.Attribution?.value||meta.Artist?.value||meta.Credit?.value||'Autore non indicato');
    const sourceUrl='https://commons.wikimedia.org/wiki/'+encodeURIComponent(String(candidate.title).replace(/ /g,'_'));
    return {photoUrl:info.thumburl,photoCredit:credit,photoLicense:license,photoSourceUrl:sourceUrl};
  }
  return null;
}

function decodeNewsXml(value){
  return String(value||'').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#39;|&apos;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').trim();
}
function parseNewsRss(xml){
  return [...String(xml||'').matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].map(match=>{
    const item=match[1],field=name=>decodeNewsXml(item.match(new RegExp('<'+name+'(?:\\s[^>]*)?>([\\s\\S]*?)<\\/'+name+'>','i'))?.[1]||'');
    return {title:field('title'),link:field('link'),pubDate:field('pubDate'),source:field('source'),description:field('description')};
  }).filter(item=>item.title&&item.link);
}
function classifyPlayerNews(title){
  const value=normalizePlayerText(title);
  // Headlines that explicitly deny a problem must never create a negative status.
  if(/non (e|risulta|sembra) (infortunat|squalificat|indisponibil)|nessun (infortunio|problema fisico)|allarme rientrato|falso allarme|non salta la gara|non salta il match|non sara assente|non e in dubbio/.test(value))return null;
  if(/squalificat|squalifica|giudice sportivo|turno di stop|stop disciplinare|salta la prossima per squalifica/.test(value))return 'suspended';
  if(/espuls|cartellino rosso|red card/.test(value))return 'red_card';
  // A verified call-up or return to full training is positive evidence, not proof from silence.
  if(/non convocat|fuori dai convocati|non sara convocat|non figura tra i convocat/.test(value))return null;
  if(/convocat|lista dei convocati|lista convocati|recuperat|rientra in gruppo|torna in gruppo|regolarmente in gruppo|a disposizione|pronto al rientro|rientro in campo/.test(value))return 'available';
  if(/infortun|lesione|rottura|stiramento|distorsione|operat|indisponibil|salta la gara|salta il match|out per|fuori per/.test(value))return 'injured';
  if(/in dubbio|a rischio|da valutare|lavoro differenziato|non si allena|affaticamento|problema muscolare/.test(value))return 'doubtful';
  return null;
}

// Inviti: nel database viene conservato solo l'hash del token, mai il link segreto.
async function ensureInviteTable(){
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.league_invites (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
    token_hash text NOT NULL UNIQUE,
    created_by uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE RESTRICT,
    expires_at timestamptz NOT NULL,
    max_uses integer NOT NULL DEFAULT 50 CHECK(max_uses BETWEEN 1 AND 500),
    uses_count integer NOT NULL DEFAULT 0 CHECK(uses_count >= 0),
    revoked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query('CREATE INDEX IF NOT EXISTS league_invites_league_idx ON fantahub.league_invites(league_id)');
}
async function ensureDataSchema(){
  await pool.query('ALTER TABLE fantahub.users ADD COLUMN IF NOT EXISTS email_verified_at timestamptz');
  await pool.query('ALTER TABLE fantahub.users ADD COLUMN IF NOT EXISTS launch_access_until timestamptz');
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.premium_codes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), token_hash text NOT NULL UNIQUE,
    label text NOT NULL DEFAULT '', duration_months integer NOT NULL CHECK(duration_months BETWEEN 1 AND 24),
    max_uses integer NOT NULL CHECK(max_uses BETWEEN 1 AND 500), uses_count integer NOT NULL DEFAULT 0 CHECK(uses_count>=0),
    expires_at timestamptz, revoked_at timestamptz,
    created_by uuid REFERENCES fantahub.users(id) ON DELETE SET NULL, created_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.premium_code_redemptions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code_id uuid NOT NULL REFERENCES fantahub.premium_codes(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    subscription_id uuid NOT NULL REFERENCES fantahub.subscriptions(id) ON DELETE CASCADE,
    granted_until timestamptz NOT NULL, redeemed_at timestamptz NOT NULL DEFAULT now(), UNIQUE(code_id,user_id)
  )`);
  await pool.query('CREATE INDEX IF NOT EXISTS premium_code_redemptions_user_idx ON fantahub.premium_code_redemptions(user_id,granted_until)');
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.account_tokens (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    token_hash text NOT NULL UNIQUE,
    purpose text NOT NULL CHECK(purpose IN ('verify_email','password_reset')),
    expires_at timestamptz NOT NULL,
    used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query('CREATE INDEX IF NOT EXISTS account_tokens_user_purpose_idx ON fantahub.account_tokens(user_id,purpose,expires_at)');
  await pool.query(`ALTER TABLE fantahub.roster_entries
    ALTER COLUMN purchase_price TYPE numeric(10,0)
    USING CASE WHEN purchase_price IS NULL THEN NULL ELSE round(purchase_price) END`);
  await pool.query('ALTER TABLE fantahub.roster_entries ADD COLUMN IF NOT EXISTS loan_to_team_id uuid REFERENCES fantahub.teams(id) ON DELETE SET NULL');
  await pool.query('ALTER TABLE fantahub.roster_entries ADD COLUMN IF NOT EXISTS photo_url text');
  await pool.query('ALTER TABLE fantahub.roster_entries ADD COLUMN IF NOT EXISTS photo_credit text');
  await pool.query('ALTER TABLE fantahub.roster_entries ADD COLUMN IF NOT EXISTS photo_license text');
  await pool.query('ALTER TABLE fantahub.roster_entries ADD COLUMN IF NOT EXISTS photo_source_url text');
  await pool.query('ALTER TABLE fantahub.roster_entries ADD COLUMN IF NOT EXISTS photo_checked_at timestamptz');
  await pool.query('ALTER TABLE fantahub.roster_entries ADD COLUMN IF NOT EXISTS photo_attempts integer NOT NULL DEFAULT 0');
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.player_catalog (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
    season text NOT NULL, player_name text NOT NULL, role text NOT NULL CHECK(role IN ('P','D','C','A')),
    club text NOT NULL DEFAULT '', quotation numeric(10,2), fvm numeric(10,2), updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(league_id,season,player_name)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.player_availability (
    league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
    player_name text NOT NULL,
    status text NOT NULL CHECK(status IN ('available','injured','suspended','red_card','doubtful')),
    reason text NOT NULL DEFAULT '',
    source text NOT NULL DEFAULT '',
    checked_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz,
    updated_by uuid REFERENCES fantahub.users(id) ON DELETE SET NULL,
    PRIMARY KEY(league_id,player_name)
  )`);
  await pool.query('CREATE INDEX IF NOT EXISTS player_availability_expiry_idx ON fantahub.player_availability(league_id,expires_at)');
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.player_news_syncs (
    league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
    team_id uuid NOT NULL REFERENCES fantahub.teams(id) ON DELETE CASCADE,
    checked_at timestamptz NOT NULL DEFAULT now(),
    players_checked integer NOT NULL DEFAULT 0,
    signals_found integer NOT NULL DEFAULT 0,
    PRIMARY KEY(league_id,team_id)
  )`);
  await pool.query('ALTER TABLE fantahub.imports DROP CONSTRAINT IF EXISTS imports_kind_check');
  await pool.query(`ALTER TABLE fantahub.imports ADD CONSTRAINT imports_kind_check CHECK(kind IN ('rosters','standings','calendar','results','mixed','listone'))`);

  await pool.query('CREATE INDEX IF NOT EXISTS roster_entries_loan_to_idx ON fantahub.roster_entries(loan_to_team_id) WHERE loan_to_team_id IS NOT NULL');
  await pool.query(`ALTER TABLE fantahub.transactions ALTER COLUMN credits TYPE numeric(10,0) USING round(credits)`);
  await pool.query(`ALTER TABLE fantahub.transactions ADD COLUMN IF NOT EXISTS purchase_price_at_sale numeric(10,0), ADD COLUMN IF NOT EXISTS profit numeric(10,0)`);
  await pool.query(`ALTER TABLE fantahub.standings_rows ADD COLUMN IF NOT EXISTS games_played integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS wins integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS draws integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS losses integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS goals_for integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS goals_against integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS goal_difference integer NOT NULL DEFAULT 0`);
  await pool.query(`ALTER TABLE fantahub.teams ADD COLUMN IF NOT EXISTS badge_emoji text NOT NULL DEFAULT '⚽', ADD COLUMN IF NOT EXISTS primary_color text NOT NULL DEFAULT '#8ed65b', ADD COLUMN IF NOT EXISTS secondary_color text NOT NULL DEFAULT '#173528', ADD COLUMN IF NOT EXISTS kit_pattern text NOT NULL DEFAULT 'solid'`);
  await pool.query('CREATE INDEX IF NOT EXISTS roster_entries_team_role_idx ON fantahub.roster_entries(team_id,role)');
  await pool.query('CREATE INDEX IF NOT EXISTS matches_matchday_idx ON fantahub.matches(matchday_id)');
  await pool.query("CREATE TABLE IF NOT EXISTS fantahub.roster_changes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE, team_id uuid NOT NULL REFERENCES fantahub.teams(id) ON DELETE CASCADE, roster_entry_id uuid, player_name text NOT NULL, action text NOT NULL CHECK(action IN ('add','update','delete')), before_data jsonb, after_data jsonb, changed_by uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE RESTRICT, created_at timestamptz NOT NULL DEFAULT now())");
}
async function ensureLegendsTables(){
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_profiles (
    league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    nickname text NOT NULL CHECK(char_length(nickname) BETWEEN 2 AND 24),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(league_id,user_id)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_xp_events (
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
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_trophies (
    league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    team_id uuid NOT NULL REFERENCES fantahub.teams(id) ON DELETE CASCADE,
    code text NOT NULL,
    title text NOT NULL,
    description text NOT NULL,
    earned_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(league_id,user_id,code)
  )`);
  await pool.query('CREATE INDEX IF NOT EXISTS legends_xp_leaderboard_idx ON fantahub.legends_xp_events(league_id,user_id)');
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_daily_checkins (
    league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    last_checkin date NOT NULL,
    streak integer NOT NULL DEFAULT 1 CHECK(streak>0),
    total_checkins integer NOT NULL DEFAULT 1 CHECK(total_checkins>0),
    PRIMARY KEY(league_id,user_id)
  )`);

  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_game_profiles(league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,coins integer NOT NULL DEFAULT 500 CHECK(coins>=0),reputation integer NOT NULL DEFAULT 0 CHECK(reputation>=0),level integer NOT NULL DEFAULT 1 CHECK(level>0),stadium_level integer NOT NULL DEFAULT 1 CHECK(stadium_level BETWEEN 1 AND 20),academy_level integer NOT NULL DEFAULT 1 CHECK(academy_level BETWEEN 1 AND 20),scouting_level integer NOT NULL DEFAULT 1 CHECK(scouting_level BETWEEN 1 AND 20),training_level integer NOT NULL DEFAULT 1 CHECK(training_level BETWEEN 1 AND 20),last_training date,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(league_id,user_id))`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_game_actions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,action_code text NOT NULL,action_day date NOT NULL DEFAULT CURRENT_DATE,coins_delta integer NOT NULL DEFAULT 0,reputation_delta integer NOT NULL DEFAULT 0,detail text NOT NULL DEFAULT '',created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(league_id,user_id,action_code,action_day))`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_game_scouts(league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,player_name text NOT NULL,role text NOT NULL CHECK(role IN ('P','D','C','A')),club text NOT NULL DEFAULT '',fvm numeric(10,2),discovered_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(league_id,user_id,player_name))`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_world_clubs(
    user_id uuid PRIMARY KEY REFERENCES fantahub.users(id) ON DELETE CASCADE,
    club_name text NOT NULL DEFAULT 'Nuovo Club' CHECK(char_length(club_name) BETWEEN 2 AND 40),
    coins integer NOT NULL DEFAULT 2500 CHECK(coins>=0),
    reputation integer NOT NULL DEFAULT 0 CHECK(reputation>=0),
    level integer NOT NULL DEFAULT 1 CHECK(level>0),
    division text NOT NULL DEFAULT 'Bronze',
    season integer NOT NULL DEFAULT 1,
    stadium_level integer NOT NULL DEFAULT 1 CHECK(stadium_level BETWEEN 1 AND 20),
    academy_level integer NOT NULL DEFAULT 1 CHECK(academy_level BETWEEN 1 AND 20),
    training_level integer NOT NULL DEFAULT 1 CHECK(training_level BETWEEN 1 AND 20),
    medical_level integer NOT NULL DEFAULT 1 CHECK(medical_level BETWEEN 1 AND 20),
    scouting_level integer NOT NULL DEFAULT 1 CHECK(scouting_level BETWEEN 1 AND 20),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_world_players(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    player_name text NOT NULL,
    role text NOT NULL CHECK(role IN ('P','D','C','A')),
    age integer NOT NULL CHECK(age BETWEEN 16 AND 40),
    overall integer NOT NULL CHECK(overall BETWEEN 35 AND 99),
    potential integer NOT NULL CHECK(potential BETWEEN 35 AND 99),
    market_value integer NOT NULL CHECK(market_value>=0),
    weekly_wage integer NOT NULL CHECK(weekly_wage>=0),
    fitness integer NOT NULL DEFAULT 100 CHECK(fitness BETWEEN 0 AND 100),
    injury_days integer NOT NULL DEFAULT 0 CHECK(injury_days>=0),
    owner_user_id uuid REFERENCES fantahub.users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query('ALTER TABLE fantahub.legends_world_players ADD COLUMN IF NOT EXISTS injury_type text NOT NULL DEFAULT \'\'');
  await pool.query("ALTER TABLE fantahub.legends_world_players ADD COLUMN IF NOT EXISTS injury_severity text NOT NULL DEFAULT 'none' CHECK(injury_severity IN ('none','mild','moderate','severe'))");
  await pool.query('ALTER TABLE fantahub.legends_world_players ADD COLUMN IF NOT EXISTS rehab_progress integer NOT NULL DEFAULT 0 CHECK(rehab_progress BETWEEN 0 AND 100)');
  await pool.query("UPDATE fantahub.legends_world_players SET injury_severity=CASE WHEN injury_days>=8 THEN 'severe' WHEN injury_days>=4 THEN 'moderate' WHEN injury_days>0 THEN 'mild' ELSE 'none' END WHERE injury_severity='none' AND injury_days>0");
  await pool.query('ALTER TABLE fantahub.legends_world_clubs ADD COLUMN IF NOT EXISTS injury_prevention_until date');
  await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS legends_world_player_name_idx ON fantahub.legends_world_players(player_name)');
  await pool.query('CREATE INDEX IF NOT EXISTS legends_world_players_owner_idx ON fantahub.legends_world_players(owner_user_id,role)');
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_world_matches(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    season integer NOT NULL,
    matchday integer NOT NULL,
    opponent_name text NOT NULL,
    own_power integer NOT NULL,
    opponent_power integer NOT NULL,
    home_score integer NOT NULL,
    away_score integer NOT NULL,
    is_home boolean NOT NULL DEFAULT true,
    outcome text NOT NULL CHECK(outcome IN ('W','D','L')),
    coins_delta integer NOT NULL,
    reputation_delta integer NOT NULL,
    played_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(user_id,season,matchday)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_world_actions(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    action_code text NOT NULL,
    action_day date NOT NULL DEFAULT CURRENT_DATE,
    detail text NOT NULL,
    coins_delta integer NOT NULL DEFAULT 0,
    reputation_delta integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(user_id,action_code,action_day)
  )`);
  await pool.query('ALTER TABLE fantahub.legends_world_matches ADD COLUMN IF NOT EXISTS is_home boolean NOT NULL DEFAULT true');
  await pool.query("ALTER TABLE fantahub.legends_world_matches ADD COLUMN IF NOT EXISTS match_type text NOT NULL DEFAULT 'league' CHECK(match_type IN ('league','challenge'))");
  await pool.query('ALTER TABLE fantahub.legends_world_matches ADD COLUMN IF NOT EXISTS opponent_user_id uuid REFERENCES fantahub.users(id) ON DELETE SET NULL');
  await pool.query('ALTER TABLE fantahub.legends_world_matches DROP CONSTRAINT IF EXISTS legends_world_matches_user_id_season_matchday_key');
  await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS legends_world_matches_type_day_idx ON fantahub.legends_world_matches(user_id,season,match_type,matchday)');
  await pool.query('CREATE INDEX IF NOT EXISTS legends_world_matches_user_idx ON fantahub.legends_world_matches(user_id,played_at DESC)');
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_world_fixtures(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    season integer NOT NULL,
    matchday integer NOT NULL CHECK(matchday BETWEEN 1 AND 36),
    opponent_name text NOT NULL,
    opponent_power integer NOT NULL,
    is_home boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(user_id,season,matchday)
  )`);
  await pool.query('ALTER TABLE fantahub.legends_world_fixtures ADD COLUMN IF NOT EXISTS is_home boolean NOT NULL DEFAULT true');
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_world_season_summaries(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    season integer NOT NULL,
    division_before text NOT NULL,
    division_after text NOT NULL,
    points integer NOT NULL,
    wins integer NOT NULL,
    draws integer NOT NULL,
    losses integer NOT NULL,
    reward_coins integer NOT NULL,
    ended_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(user_id,season)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_world_division_champions(
    season integer NOT NULL,
    division text NOT NULL,
    champion_user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    points integer NOT NULL DEFAULT 0,
    played integer NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(season,division)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_world_supercups(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    season integer NOT NULL,
    division text NOT NULL,
    league_champion_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    cup_champion_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    home_name text NOT NULL,
    away_name text NOT NULL,
    home_score integer NOT NULL,
    away_score integer NOT NULL,
    winner_user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    double_champion boolean NOT NULL DEFAULT false,
    played_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(season,division)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_world_cups(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    season integer NOT NULL,
    division text NOT NULL,
    current_round integer NOT NULL DEFAULT 1 CHECK(current_round BETWEEN 1 AND 8),
    status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','completed')),
    champion_user_id uuid REFERENCES fantahub.users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(season,division)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_world_cup_matches(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    cup_id uuid NOT NULL REFERENCES fantahub.legends_world_cups(id) ON DELETE CASCADE,
    round integer NOT NULL CHECK(round BETWEEN 1 AND 8),
    match_no integer NOT NULL,
    home_user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    away_user_id uuid REFERENCES fantahub.users(id) ON DELETE SET NULL,
    home_name text NOT NULL,
    away_name text NOT NULL,
    home_power integer NOT NULL,
    away_power integer,
    home_score integer,
    away_score integer,
    winner_user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    played_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(cup_id,round,match_no)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_world_youth_cups(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    season integer NOT NULL,
    division text NOT NULL,
    current_round integer NOT NULL DEFAULT 1 CHECK(current_round BETWEEN 1 AND 8),
    status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','completed')),
    champion_user_id uuid REFERENCES fantahub.users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(season,division)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_world_youth_cup_matches(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    cup_id uuid NOT NULL REFERENCES fantahub.legends_world_youth_cups(id) ON DELETE CASCADE,
    round integer NOT NULL CHECK(round BETWEEN 1 AND 8),
    match_no integer NOT NULL,
    home_user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    away_user_id uuid REFERENCES fantahub.users(id) ON DELETE SET NULL,
    home_name text NOT NULL,
    away_name text NOT NULL,
    home_power integer NOT NULL,
    away_power integer,
    home_score integer,
    away_score integer,
    winner_user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    played_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(cup_id,round,match_no)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_world_summer_tournaments(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    season integer NOT NULL,
    division text NOT NULL,
    current_round integer NOT NULL DEFAULT 1 CHECK(current_round BETWEEN 1 AND 36),
    total_rounds integer NOT NULL DEFAULT 1 CHECK(total_rounds BETWEEN 1 AND 36),
    status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','completed')),
    champion_user_id uuid REFERENCES fantahub.users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(season,division)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_world_summer_matches(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tournament_id uuid NOT NULL REFERENCES fantahub.legends_world_summer_tournaments(id) ON DELETE CASCADE,
    round integer NOT NULL CHECK(round BETWEEN 1 AND 36),
    match_no integer NOT NULL,
    home_user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    away_user_id uuid REFERENCES fantahub.users(id) ON DELETE SET NULL,
    home_name text NOT NULL,
    away_name text NOT NULL,
    home_power integer NOT NULL,
    away_power integer NOT NULL DEFAULT 0,
    home_score integer NOT NULL,
    away_score integer NOT NULL,
    winner_user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    played_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(tournament_id,round,match_no)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_world_challenges(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    challenger_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    opponent_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','declined','completed')),
    challenger_tactic text NOT NULL DEFAULT 'balanced',
    opponent_tactic text NOT NULL DEFAULT 'balanced',
    challenger_score integer,
    opponent_score integer,
    created_at timestamptz NOT NULL DEFAULT now(),
    resolved_at timestamptz,
    CHECK(challenger_id<>opponent_id)
  )`);
  await pool.query("CREATE INDEX IF NOT EXISTS legends_world_challenges_incoming_idx ON fantahub.legends_world_challenges(opponent_id,status,created_at DESC)");
  await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS legends_world_challenges_pending_idx ON fantahub.legends_world_challenges(challenger_id,opponent_id) WHERE status='pending'");
  await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS legends_world_challenges_pair_pending_idx ON fantahub.legends_world_challenges(LEAST(challenger_id,opponent_id),GREATEST(challenger_id,opponent_id)) WHERE status='pending'");
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_world_staff(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    staff_role text NOT NULL CHECK(staff_role IN ('coach','scout','doctor','fitness')),
    staff_name text NOT NULL,
    level integer NOT NULL DEFAULT 1 CHECK(level BETWEEN 1 AND 10),
    weekly_wage integer NOT NULL DEFAULT 20,
    hired_at timestamptz NOT NULL DEFAULT now(),
    last_paid_on date NOT NULL DEFAULT CURRENT_DATE,
    UNIQUE(user_id,staff_role)
  )`);
  await pool.query('ALTER TABLE fantahub.legends_world_staff ADD COLUMN IF NOT EXISTS last_paid_on date NOT NULL DEFAULT CURRENT_DATE');
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.legends_world_scout_reports(
    user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    player_id uuid NOT NULL REFERENCES fantahub.legends_world_players(id) ON DELETE CASCADE,
    report_level integer NOT NULL DEFAULT 1 CHECK(report_level BETWEEN 1 AND 3),
    scouted_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(user_id,player_id)
  )`);
  await pool.query('CREATE INDEX IF NOT EXISTS legends_world_scout_reports_user_idx ON fantahub.legends_world_scout_reports(user_id,scouted_at DESC)');
}
async function refreshLegendsForLeague(leagueId){
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const memberships=await client.query(`SELECT tm.team_id,tm.user_id,t.name AS team_name,u.launch_access_until
      FROM fantahub.team_memberships tm JOIN fantahub.teams t ON t.id=tm.team_id
      JOIN fantahub.users u ON u.id=tm.user_id WHERE t.league_id=$1`,[leagueId]);
    const usersByTeam=new Map();
    for(const row of memberships.rows){if(!usersByTeam.has(row.team_id))usersByTeam.set(row.team_id,[]);usersByTeam.get(row.team_id).push(row.user_id);}
    const matches=await client.query(`SELECT m.id,md.number AS matchday,m.home_team_id,m.away_team_id,m.home_score,m.away_score,h.name AS home_team,a.name AS away_team
      FROM fantahub.matches m JOIN fantahub.matchdays md ON md.id=m.matchday_id
      JOIN fantahub.teams h ON h.id=m.home_team_id JOIN fantahub.teams a ON a.id=m.away_team_id
      WHERE md.league_id=$1 AND m.played=true AND m.home_score IS NOT NULL AND m.away_score IS NOT NULL
      ORDER BY md.number,m.id`,[leagueId]);
    const resultsByTeam=new Map();
    const add=(teamId,result)=>{if(!resultsByTeam.has(teamId))resultsByTeam.set(teamId,[]);resultsByTeam.get(teamId).push(result);};
    for(const m of matches.rows){
      const hs=Number(m.home_score),as=Number(m.away_score);
      add(m.home_team_id,{id:m.id,matchday:Number(m.matchday),won:hs>as,lost:hs<as,awayWin:false,homeWin:hs>as,opponent:m.away_team});
      add(m.away_team_id,{id:m.id,matchday:Number(m.matchday),won:as>hs,lost:as<hs,awayWin:as>hs,homeWin:false,opponent:m.home_team});
    }
    const premiumResult=await client.query("SELECT 1 FROM fantahub.subscriptions WHERE scope='league' AND league_id=$1 AND plan_code IN ('league_premium','complete_premium') AND status='active' AND (ends_at IS NULL OR ends_at>now()) LIMIT 1",[leagueId]);
    const leaguePremium=premiumResult.rowCount>0;
    const launchUsers=new Set(memberships.rows.filter(x=>x.launch_access_until&&new Date(x.launch_access_until)>new Date()).map(x=>x.user_id));
    const giftedUsers=await client.query(`SELECT DISTINCT s.user_id FROM fantahub.subscriptions s WHERE s.scope='user' AND s.plan_code='complete_premium' AND s.status='active' AND (s.ends_at IS NULL OR s.ends_at>now()) AND s.user_id=ANY($1::uuid[])`,[memberships.rows.map(x=>x.user_id)]);
    for(const gifted of giftedUsers.rows)launchUsers.add(gifted.user_id);
    const award=async(teamId,code,sourceKey,points,title,detail,premiumOnly=false)=>{
      for(const userId of usersByTeam.get(teamId)||[]){
        if(premiumOnly&&!leaguePremium&&!launchUsers.has(userId))continue;
        const inserted=await client.query(`INSERT INTO fantahub.legends_xp_events(league_id,user_id,team_id,source_key,mission_code,points,title,detail)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(league_id,user_id,source_key) DO NOTHING RETURNING id`,[leagueId,userId,teamId,sourceKey,code,points,title,detail]);
        if(inserted.rowCount)await client.query(`INSERT INTO fantahub.legends_trophies(league_id,user_id,team_id,code,title,description)
          VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(league_id,user_id,code) DO NOTHING`,[leagueId,userId,teamId,code,title,detail]);
      }
    };
    for(const [teamId,results] of resultsByTeam){
      const ordered=results.sort((a,b)=>a.matchday-b.matchday);
      const first=ordered.find(x=>x.won);
      if(first)await award(teamId,'first_win','first_win:'+teamId,40,'Prima vittoria','Prima vittoria registrata per la squadra '+(memberships.rows.find(x=>x.team_id===teamId)?.team_name||'')+'.');
      let streak=0,lastDay=null;
      for(let index=0;index<ordered.length;index++){
        const result=ordered[index];
        if(result.won&&lastDay!==null&&result.matchday===lastDay+1)streak++;
        else streak=result.won?1:0;
        lastDay=result.matchday;
        if(streak===3){await award(teamId,'win_streak_3','win_streak_3:'+teamId+':'+result.id,60,'Tre vittorie consecutive','Tre vittorie consecutive completate alla giornata '+result.matchday+'.');streak=0;}
        if(result.won&&index>0&&ordered[index-1].lost&&result.matchday===ordered[index-1].matchday+1){
          await award(teamId,'comeback_win','comeback_win:'+teamId+':'+result.id,25,'Riscatto immediato','Vittoria dopo una sconfitta nella giornata precedente. Giornata '+result.matchday+'.');
        }
      }
      for(let i=0;i<=ordered.length-5;i++){
        const run=ordered.slice(i,i+5);
        if(run[4].matchday===run[0].matchday+4&&run.every(x=>x.won)){
          await award(teamId,'winning_run_5','winning_run_5:'+teamId,90,'Cinquina perfetta','Cinque vittorie consecutive: una striscia da leggenda.',true);
          break;
        }
        if(run[4].matchday===run[0].matchday+4&&run.every(x=>!x.lost)){
          await award(teamId,'unbeaten_five','unbeaten_five:'+teamId,50,'Muro invalicabile','Cinque giornate consecutive senza sconfitte.',true);
          break;
        }
      }
      if(ordered.filter(x=>x.homeWin).length>=3)await award(teamId,'home_wall','home_wall:'+teamId,35,'Fortezza casalinga','Tre vittorie ottenute tra le mura amiche.',true);
      if(leaguePremium||launchUsers.size){
      if(ordered.filter(x=>x.won).length>=5)await award(teamId,'five_wins','five_wins:'+teamId,30,'Cinque vittorie','Hai raggiunto cinque vittorie nella stagione.',true);
      if(ordered.some(x=>x.awayWin))await award(teamId,'away_win','away_win:'+teamId,20,'Colpo in trasferta','Hai vinto almeno una partita fuori casa.',true);
      for(let i=0;i<=ordered.length-3;i++){const trio=ordered.slice(i,i+3);if(trio[2].matchday===trio[0].matchday+2&&trio.every(x=>!x.lost)){await award(teamId,'unbeaten_three','unbeaten_three:'+teamId+':'+trio[2].id,35,'Tre giornate senza sconfitte','Tre giornate consecutive senza sconfitte.',true);break;}}
    }
      }
    const latestStandings=await client.query(`SELECT sr.team_id,sr.position,sr.goals_for,sr.goals_against,t.name
      FROM fantahub.standings_rows sr JOIN fantahub.standings_snapshots ss ON ss.id=sr.snapshot_id
      JOIN fantahub.teams t ON t.id=sr.team_id
      WHERE ss.league_id=$1 AND ss.imported_at=(SELECT max(imported_at) FROM fantahub.standings_snapshots WHERE league_id=$1)`,[leagueId]);
    if(leaguePremium||launchUsers.size){
    for(const row of latestStandings.rows){if(Number(row.position)<=3)await award(row.team_id,'podium_finish','podium_finish:'+row.team_id,25,'Zona podio','La squadra occupa una posizione sul podio nella classifica registrata.',true);}
    if(latestStandings.rowCount){
      const maxAttack=Math.max(...latestStandings.rows.map(x=>Number(x.goals_for||0)));
      const active=latestStandings.rows.filter(x=>Number(x.goals_for||0)>0);
      for(const row of active.filter(x=>Number(x.goals_for||0)===maxAttack))await award(row.team_id,'best_attack','best_attack:'+row.team_id,20,'Miglior attacco','Miglior numero di gol segnati nella classifica importata.',true);
      const played=latestStandings.rows.filter(x=>Number(x.goals_for||0)+Number(x.goals_against||0)>0);
      if(played.length){const minDefense=Math.min(...played.map(x=>Number(x.goals_against||0)));for(const row of played.filter(x=>Number(x.goals_against||0)===minDefense))await award(row.team_id,'best_defense','best_defense:'+row.team_id,20,'Miglior difesa','Minor numero di gol subiti nella classifica importata.',true);}
    }
    const trades=await client.query(`SELECT id,team_from_id,team_to_id,player_name FROM fantahub.transactions
      WHERE league_id=$1 AND kind='scambio' AND team_from_id IS NOT NULL AND team_to_id IS NOT NULL ORDER BY created_at,id`,[leagueId]);
    const tradeCounts=new Map();
    for(const trade of trades.rows){
      await award(trade.team_from_id,'first_trade','first_trade:'+trade.team_from_id,15,'Primo scambio','Hai concluso uno scambio registrato con '+trade.player_name+'.',true);
      await award(trade.team_to_id,'first_trade','first_trade:'+trade.team_to_id,15,'Primo scambio','Hai concluso uno scambio registrato con '+trade.player_name+'.',true);
      for(const teamId of [trade.team_from_id,trade.team_to_id])tradeCounts.set(teamId,(tradeCounts.get(teamId)||0)+1);
    }
    for(const [teamId,count] of tradeCounts)if(count>=3)await award(teamId,'trader_3','trader_3:'+teamId,35,'Mercato sempre aperto','Hai partecipato ad almeno tre scambi registrati.',true);
    const profits=await client.query(`SELECT team_from_id,sum(profit)::numeric AS total_profit
      FROM fantahub.transactions WHERE league_id=$1 AND kind='plusvalenza' AND profit>0 AND team_from_id IS NOT NULL
      GROUP BY team_from_id HAVING sum(profit)>=25`,[leagueId]);
    for(const row of profits.rows)await award(row.team_from_id,'market_master','market_master:'+row.team_from_id,45,'Re del mercato','Hai accumulato almeno 25 crediti di plusvalenza netta positiva.',true);
    }

    const profits=await client.query(`SELECT DISTINCT ON (team_from_id) team_from_id,player_name,profit,id
      FROM fantahub.transactions WHERE league_id=$1 AND kind='plusvalenza' AND profit>0 AND team_from_id IS NOT NULL
      ORDER BY team_from_id,created_at,id`,[leagueId]);
    for(const row of profits.rows)await award(row.team_from_id,'first_profit','first_profit:'+row.team_from_id,20,'Prima plusvalenza positiva','Prima plusvalenza positiva registrata con '+row.player_name+'.');
    await client.query('COMMIT');
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
}
async function ensureSubscriptionTables(){
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.subscriptions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    scope text NOT NULL CHECK(scope IN ('user','league')),
    user_id uuid REFERENCES fantahub.users(id) ON DELETE CASCADE,
    league_id uuid REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
    plan_code text NOT NULL CHECK(plan_code IN ('individual_premium','league_premium','complete_premium')),
    status text NOT NULL DEFAULT 'inactive' CHECK(status IN ('inactive','active','past_due','cancelled','expired')),
    starts_at timestamptz, ends_at timestamptz, provider text, provider_reference text,
    provider_customer_id text, provider_subscription_id text, provider_price_id text,
    cancel_at_period_end boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((scope='user' AND user_id IS NOT NULL AND league_id IS NULL) OR (scope='league' AND league_id IS NOT NULL AND user_id IS NULL))
  )`);
  await pool.query(`ALTER TABLE fantahub.subscriptions
    ADD COLUMN IF NOT EXISTS provider_customer_id text,
    ADD COLUMN IF NOT EXISTS provider_subscription_id text,
    ADD COLUMN IF NOT EXISTS provider_price_id text,
    ADD COLUMN IF NOT EXISTS provider_subscription_item_id text,
    ADD COLUMN IF NOT EXISTS cancel_at_period_end boolean NOT NULL DEFAULT false,
    DROP CONSTRAINT IF EXISTS subscriptions_plan_code_check,
    ADD CONSTRAINT subscriptions_plan_code_check CHECK(plan_code IN ('individual_premium','league_premium','complete_premium'))`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS subscriptions_provider_subscription_idx
    ON fantahub.subscriptions(provider,provider_subscription_id) WHERE provider_subscription_id IS NOT NULL`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.billing_events (
    provider_event_id text PRIMARY KEY,
    event_type text NOT NULL,
    processed_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.ai_global_daily_usage (
    usage_date date PRIMARY KEY DEFAULT current_date,
    request_count integer NOT NULL DEFAULT 0 CHECK(request_count>=0)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.ai_daily_usage (
    user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    usage_date date NOT NULL DEFAULT current_date,
    request_count integer NOT NULL DEFAULT 0 CHECK(request_count>=0),
    PRIMARY KEY(user_id,usage_date)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.ai_usage (
    user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
    usage_date date NOT NULL DEFAULT current_date,
    request_count integer NOT NULL DEFAULT 0 CHECK(request_count>=0),
    PRIMARY KEY(user_id,league_id,usage_date)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.plan_features (
    plan_code text NOT NULL CHECK(plan_code IN ('free','individual_premium','league_premium','complete_premium')),
    feature_code text NOT NULL,
    enabled boolean NOT NULL DEFAULT true,
    PRIMARY KEY(plan_code,feature_code)
  )`);
  await pool.query(`ALTER TABLE fantahub.plan_features DROP CONSTRAINT IF EXISTS plan_features_plan_code_check,
    ADD CONSTRAINT plan_features_plan_code_check CHECK(plan_code IN ('free','individual_premium','league_premium','complete_premium'))`);
  await pool.query(`INSERT INTO fantahub.plan_features(plan_code,feature_code,enabled) VALUES
    ('free','league_management',true),('free','basic_rosters',true),('free','basic_standings',true),
    ('individual_premium','advanced_ai',true),('individual_premium','personal_analytics',true),('individual_premium','trade_advisor',true),
    ('league_premium','advanced_ai',true),('league_premium','personal_analytics',true),('league_premium','trade_advisor',true),('league_premium','fantalegends',true),('league_premium','league_reports',true),
    ('complete_premium','advanced_ai',true),('complete_premium','personal_analytics',true),('complete_premium','trade_advisor',true),('complete_premium','fantalegends',true),('complete_premium','league_reports',true)
    ON CONFLICT(plan_code,feature_code) DO NOTHING`);
  // One-time repair of confirmed Fantafulcho roles and roster ownership.
  await pool.query('CREATE TABLE IF NOT EXISTS fantahub.app_migrations(name text PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT now())');
  const photoRetryMigration=await pool.connect();
  try{
    await photoRetryMigration.query('BEGIN');
    await photoRetryMigration.query("SELECT pg_advisory_xact_lock(hashtext('fantahub_commons_photo_retry_v2'))");
    const applied=await photoRetryMigration.query("SELECT 1 FROM fantahub.app_migrations WHERE name='commons_photo_retry_v2'");
    if(!applied.rowCount){
      await photoRetryMigration.query('UPDATE fantahub.roster_entries SET photo_attempts=0 WHERE photo_url IS NULL');
      await photoRetryMigration.query("INSERT INTO fantahub.app_migrations(name) VALUES('commons_photo_retry_v2')");
    }
    await photoRetryMigration.query('COMMIT');
  }catch(error){await photoRetryMigration.query('ROLLBACK');throw error;}
  finally{photoRetryMigration.release();}
  const photoRetryV3=await pool.connect();
  try{
    await photoRetryV3.query('BEGIN');
    await photoRetryV3.query("SELECT pg_advisory_xact_lock(hashtext('fantahub_commons_photo_retry_v3'))");
    const applied=await photoRetryV3.query("SELECT 1 FROM fantahub.app_migrations WHERE name='commons_photo_retry_v3'");
    if(!applied.rowCount){
      await photoRetryV3.query('UPDATE fantahub.roster_entries SET photo_attempts=0 WHERE photo_url IS NULL');
      await photoRetryV3.query("INSERT INTO fantahub.app_migrations(name) VALUES('commons_photo_retry_v3')");
    }
    await photoRetryV3.query('COMMIT');
  }catch(error){await photoRetryV3.query('ROLLBACK');throw error;}
  finally{photoRetryV3.release();}
  const rosterMigration=await pool.connect();
  try{
    await rosterMigration.query('BEGIN');
    await rosterMigration.query("SELECT pg_advisory_xact_lock(hashtext('fantahub_fantafulcho_roster_repair_v1'))");
    const applied=await rosterMigration.query("SELECT 1 FROM fantahub.app_migrations WHERE name='fantafulcho_roster_repair_v1'");
    if(!applied.rowCount){
      await rosterMigration.query(`UPDATE fantahub.roster_entries re SET role=m.role
        FROM fantahub.leagues l JOIN fantahub.teams t ON t.league_id=l.id
        CROSS JOIN (VALUES
          ('skorupski','P'),('terracciano','P'),('fazzini','C'),('alajbegovic','C'),('theate','D'),('marcandalli','D')
        ) AS m(player_name,role)
        WHERE lower(l.name)='fantafulcho' AND re.team_id=t.id AND lower(trim(re.player_name))=m.player_name`);
      // Only remove Theate/Marcandalli duplicates whose correct owner was explicitly confirmed.
      // Other duplicate zero-price rows stay editable until an administrator selects "In prestito DA".
      await rosterMigration.query(`DELETE FROM fantahub.roster_entries duplicate
        USING fantahub.leagues l, fantahub.teams correct_team, fantahub.teams other_team,
        (VALUES ('theate','Super Barciolona'),('marcandalli','Cacca Italiana FC')) AS m(player_name,owner_name)
        WHERE lower(l.name)='fantafulcho' AND correct_team.league_id=l.id AND other_team.league_id=l.id
          AND lower(correct_team.name)=lower(m.owner_name) AND other_team.id<>correct_team.id
          AND duplicate.team_id=other_team.id AND lower(trim(duplicate.player_name))=m.player_name
          AND EXISTS(SELECT 1 FROM fantahub.roster_entries canonical WHERE canonical.team_id=correct_team.id
            AND lower(trim(canonical.player_name))=m.player_name)`);
      await rosterMigration.query("INSERT INTO fantahub.app_migrations(name) VALUES('fantafulcho_roster_repair_v1')");
    }
    await rosterMigration.query('COMMIT');
  }catch(error){await rosterMigration.query('ROLLBACK');throw error;}
  finally{rosterMigration.release();}
}

const securityHeaders = () => ({
  'x-content-type-options':'nosniff',
  'x-frame-options':'DENY',
  'referrer-policy':'strict-origin-when-cross-origin',
  'permissions-policy':'camera=(), microphone=(), geolocation=()',
  'cross-origin-opener-policy':'same-origin',
  ...(process.env.NODE_ENV==='production'?{'strict-transport-security':'max-age=31536000'}:{})
});
const send = (res, status, data, headers = {}) => {
  res.writeHead(status, { ...securityHeaders(), 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(data));
};
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const cookie = (token, maxAge) => `fh_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`;
const readBody = req => new Promise((resolve, reject) => {
  let raw = '';
  req.on('data', chunk => { raw += chunk; if (raw.length > MAX_BODY) reject(new Error('BODY_TOO_LARGE')); });
  req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { reject(new Error('INVALID_JSON')); } });
  req.on('error', reject);
});
const mailjetFrom=()=>String(process.env.MAILJET_FROM_EMAIL||process.env.FANTAHUB_EMAIL_FROM||'').trim();
const emailReady=()=>(
  (!!process.env.MAILJET_API_KEY&&!!process.env.MAILJET_SECRET_KEY&&!!mailjetFrom())||
  (!!process.env.RESEND_API_KEY&&!!process.env.FANTAHUB_EMAIL_FROM)
);
async function sendAccountEmail(to,subject,html){
  if(!emailReady())return false;
  // Mailjet è il provider preferito; Resend resta disponibile come fallback.
  if(process.env.MAILJET_API_KEY&&process.env.MAILJET_SECRET_KEY){
    const rawFrom=mailjetFrom();
    const match=rawFrom.match(/^\s*(.*?)\s*<([^<>]+)>\s*$/);
    const fromEmail=(match?match[2]:rawFrom).trim();
    const fromName=(match&&match[1].trim().replace(/^["']|["']$/g,''))||'FantaHub';
    const textPart=String(html).replace(/<\/(p|div|h[1-6]|li|br)>/gi,' ').replace(/<[^>]*>/g,' ').replace(/&nbsp;/g,' ').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim();
    const response=await fetch('https://api.mailjet.com/v3.1/send',{
      method:'POST',
      headers:{authorization:'Basic '+Buffer.from(process.env.MAILJET_API_KEY+':'+process.env.MAILJET_SECRET_KEY).toString('base64'),'content-type':'application/json'},
      body:JSON.stringify({Messages:[{From:{Email:fromEmail,Name:fromName},To:[{Email:to}],Subject:subject,HTMLPart:html,TextPart:textPart}]})
    });
    let result={};try{result=await response.json();}catch{}
    if(!response.ok||result.Messages?.[0]?.Status!=='success')throw new Error('Invio email non riuscito.');
    return true;
  }
  const response=await fetch('https://api.resend.com/emails',{method:'POST',headers:{authorization:'Bearer '+process.env.RESEND_API_KEY,'content-type':'application/json'},body:JSON.stringify({from:process.env.FANTAHUB_EMAIL_FROM,to:[to],subject,html})});
  if(!response.ok)throw new Error('Invio email non riuscito.');
  return true;
}
async function createAccountToken(userId,purpose,expiresHours){
  const token=crypto.randomBytes(32).toString('base64url');
  await pool.query('UPDATE fantahub.account_tokens SET used_at=now() WHERE user_id=$1 AND purpose=$2 AND used_at IS NULL',[userId,purpose]);
  await pool.query('INSERT INTO fantahub.account_tokens(user_id,token_hash,purpose,expires_at) VALUES($1,$2,$3,now()+($4::text||\' hours\')::interval)',[userId,hash(token),purpose,expiresHours]);
  return token;
}
function safeEmailHtml(value){return String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
const appOrigin = () => String(APP_ORIGIN || process.env.RENDER_EXTERNAL_URL || ('https://' + (process.env.RENDER_EXTERNAL_HOSTNAME || 'localhost'))).replace(/\/+$/,'');
const stripeSecret = () => process.env.STRIPE_SECRET_KEY || '';
const stripeWebhookSecret = () => process.env.STRIPE_WEBHOOK_SECRET || '';
const legalConfigured = () => !!process.env.FANTAHUB_LEGAL_NAME && !!process.env.FANTAHUB_PRIVACY_EMAIL && !!process.env.FANTAHUB_LEGAL_ADDRESS && !!process.env.FANTAHUB_TERMS_URL && !!process.env.FANTAHUB_PRIVACY_URL;
const legalPublished = () => process.env.FANTAHUB_LEGAL_PUBLISHED === 'true' && legalConfigured();
const billingConfigured = () => !freeLaunchOpen() && !!stripeSecret() && !!stripeWebhookSecret() && legalPublished();
const stripePrices = () => ({
  individual: Number(process.env.FANTAHUB_INDIVIDUAL_PRICE_CENTS || 0),
  leaguePerParticipant: Number(process.env.FANTAHUB_LEAGUE_PRICE_PER_PARTICIPANT_CENTS || 0),
  completePerParticipant: Number(process.env.FANTAHUB_COMPLETE_PRICE_PER_PARTICIPANT_CENTS || 0)
});
async function stripeApi(path,params,idempotencyKey){
  const headers={authorization:'Bearer '+stripeSecret(),'content-type':'application/x-www-form-urlencoded'};
  if(idempotencyKey)headers['idempotency-key']=idempotencyKey;
  const response=await fetch('https://api.stripe.com/v1'+path,{method:'POST',headers,body:new URLSearchParams(params)});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.error?.message||'Servizio pagamenti momentaneamente non disponibile.');
  return data;
}
async function hasPremium(userId,leagueId){
  const [r,account]=await Promise.all([
    pool.query(`SELECT s.plan_code,s.league_id FROM fantahub.subscriptions s
      WHERE s.status='active' AND (s.ends_at IS NULL OR s.ends_at>now()) AND (
        (s.scope='user' AND s.user_id=$1) OR
        (s.scope='league' AND s.league_id=$2) OR
        (s.scope='league' AND s.plan_code='complete_premium' AND EXISTS(
          SELECT 1 FROM fantahub.league_members lm WHERE lm.league_id=s.league_id AND lm.user_id=$1
        ))
      )`,[userId,leagueId]),
    pool.query('SELECT email,launch_access_until FROM fantahub.users WHERE id=$1',[userId])
  ]);
  const codes=r.rows.map(x=>x.plan_code),completeForMember=codes.includes('complete_premium');
  const completeForLeague=!!leagueId&&r.rows.some(x=>x.plan_code==='complete_premium'&&x.league_id===leagueId);
  const launchUntil=account.rows[0]?.launch_access_until||null;
  const launchAccess=!!launchUntil&&new Date(launchUntil).getTime()>Date.now();
  const platformAdmin=promoAdmin(account.rows[0]);
  return {individual:platformAdmin||launchAccess||completeForMember||codes.includes('individual_premium'),league:!!leagueId&&(platformAdmin||launchAccess||completeForMember||r.rows.some(x=>x.league_id===leagueId&&['league_premium','complete_premium'].includes(x.plan_code))),complete:platformAdmin||completeForLeague||completeForMember,platformAdmin,launchAccess,launchAccessUntil:launchUntil,active:codes};
}
async function hasLegendsAccess(userId){
  const [account,subscription]=await Promise.all([
    pool.query('SELECT email,launch_access_until FROM fantahub.users WHERE id=$1',[userId]),
    pool.query(`SELECT 1 FROM fantahub.subscriptions s
      JOIN fantahub.league_members lm ON lm.league_id=s.league_id
      WHERE lm.user_id=$1 AND s.scope='league'
        AND s.plan_code IN ('league_premium','complete_premium')
        AND s.status='active' AND (s.ends_at IS NULL OR s.ends_at>now())
      LIMIT 1`,[userId])
  ]);
  const user=account.rows[0];
  const launchAccess=!!user?.launch_access_until&&new Date(user.launch_access_until).getTime()>Date.now();
  return !!user&&(promoAdmin(user)||launchAccess||subscription.rowCount>0);
}
async function syncCompleteSubscriptionQuantity(leagueId){
  if(!stripeSecret())return;
  const [members,subscriptions]=await Promise.all([
    pool.query('SELECT count(*)::int AS count FROM fantahub.league_members WHERE league_id=$1',[leagueId]),
    pool.query(`SELECT provider_subscription_item_id FROM fantahub.subscriptions
      WHERE scope='league' AND league_id=$1 AND plan_code='complete_premium' AND status IN ('active','past_due')
      AND provider='stripe' AND provider_subscription_item_id IS NOT NULL`,[leagueId])
  ]);
  const quantity=Math.max(1,Number(members.rows[0]?.count||1));
  for(const row of subscriptions.rows){
    await stripeApi('/subscription_items/'+encodeURIComponent(row.provider_subscription_item_id),{quantity:String(quantity),proration_behavior:'create_prorations'});
  }
}
async function verifyStripeSignature(raw,header){
  if(!stripeWebhookSecret()||!header)return false;
  const parts=Object.fromEntries(String(header).split(',').map(x=>x.split('=')));
  const timestamp=Number(parts.t),signature=parts.v1;
  if(!timestamp||!signature||Math.abs(Date.now()/1000-timestamp)>300)return false;
  const expected=crypto.createHmac('sha256',stripeWebhookSecret()).update(timestamp+'.').update(raw).digest('hex');
  const a=Buffer.from(expected,'hex'),b=Buffer.from(signature,'hex');
  return a.length===b.length&&crypto.timingSafeEqual(a,b);
}
async function readRaw(req){
  const chunks=[];let size=0;
  for await(const chunk of req){size+=chunk.length;if(size>MAX_BODY)throw new Error('BODY_TOO_LARGE');chunks.push(chunk);}
  return Buffer.concat(chunks);
}
async function processStripeEvent(event,db=pool){
  const object=event.data?.object||{},metadata=object.metadata||{};
  if(event.type==='customer.subscription.created'||event.type==='customer.subscription.updated'||event.type==='customer.subscription.deleted'){
    const scope=metadata.scope,plan=metadata.plan_code,userId=metadata.user_id||null,leagueId=metadata.league_id||null;
    if(!['user','league'].includes(scope)||!['individual_premium','league_premium','complete_premium'].includes(plan))return;
    if((scope==='user'&&!userId)||(scope==='league'&&!leagueId))return;
    const status=event.type==='customer.subscription.deleted'?'cancelled':(object.status==='active'?'active':object.status==='past_due'?'past_due':object.status==='canceled'?'cancelled':'inactive');
    const periodEnd=object.current_period_end?new Date(object.current_period_end*1000):null;
    await db.query(`INSERT INTO fantahub.subscriptions(scope,user_id,league_id,plan_code,status,starts_at,ends_at,provider,provider_reference,provider_customer_id,provider_subscription_id,provider_price_id,provider_subscription_item_id,cancel_at_period_end)
      VALUES($1,$2,$3,$4,$5,COALESCE(to_timestamp($6),now()),$7,'stripe',$8,$9,$10,$11,$12,$13)
      ON CONFLICT(provider,provider_subscription_id) WHERE provider_subscription_id IS NOT NULL
      DO UPDATE SET status=EXCLUDED.status,ends_at=EXCLUDED.ends_at,provider_customer_id=EXCLUDED.provider_customer_id,provider_price_id=COALESCE(EXCLUDED.provider_price_id,fantahub.subscriptions.provider_price_id),provider_subscription_item_id=COALESCE(EXCLUDED.provider_subscription_item_id,fantahub.subscriptions.provider_subscription_item_id),cancel_at_period_end=EXCLUDED.cancel_at_period_end`,
      [scope,userId,leagueId,plan,status,object.current_period_start||null,periodEnd,object.id,typeof object.customer==='string'?object.customer:object.customer?.id,object.id,object.items?.data?.[0]?.price?.id||null,object.items?.data?.[0]?.id||null,!!object.cancel_at_period_end]);
  }else if(event.type==='invoice.payment_failed'){
    const subId=typeof object.subscription==='string'?object.subscription:object.subscription?.id;
    if(subId)await db.query("UPDATE fantahub.subscriptions SET status='past_due' WHERE provider='stripe' AND provider_subscription_id=$1",[subId]);
  }else if(event.type==='invoice.paid'){
    const subId=typeof object.subscription==='string'?object.subscription:object.subscription?.id;
    if(subId)await db.query("UPDATE fantahub.subscriptions SET status='active' WHERE provider='stripe' AND provider_subscription_id=$1",[subId]);
  }
}
const getToken = req => (req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith('fh_session='))?.slice(11);
async function userFor(req) {
  const token = getToken(req);
  if (!token || !pool) return null;
  const result = await pool.query(`SELECT u.id,u.email,u.display_name,u.email_verified_at,u.launch_access_until FROM fantahub.sessions s JOIN fantahub.users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now()`, [hash(token)]);
  return result.rows[0] || null;
}
function limited(key, max = 12) {
  const now = Date.now(), old = attempts.get(key);
  if (!old || now - old.start > 10 * 60 * 1000) { attempts.set(key, { start: now, count: 1 }); return false; }
  old.count++; return old.count > max;
}
async function route(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) { try { const source=await readFile(new URL('../index.html',import.meta.url),'utf8'); const nonce=crypto.randomBytes(18).toString('base64'); const html=source.replace(/<script\b(?![^>]*\bsrc=)([^>]*)>/gi,'<script$1 nonce="'+nonce+'">'); const csp="default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self' 'nonce-"+nonce+"' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data: https:; connect-src 'self'; upgrade-insecure-requests"; res.writeHead(200,{...securityHeaders(),'content-type':'text/html; charset=utf-8','cache-control':'no-cache','content-security-policy':csp}); return res.end(html); } catch { return send(res,500,{error:'Frontend non disponibile.'}); } }
  if(req.method==='GET'&&url.pathname.startsWith('/prototype')&&process.env.NODE_ENV==='production')return send(res,404,{error:'Risorsa non trovata.'});
  if(req.method==='GET'&&(url.pathname==='/prototype'||url.pathname==='/prototype/')){try{const html=await readFile(new URL('../prototype/index.html',import.meta.url));res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-cache','x-content-type-options':'nosniff'});return res.end(html);}catch{return send(res,500,{error:'Prototipo non disponibile.'});}}
  if(req.method==='GET'&&url.pathname==='/prototype/prototype.js'){try{const asset=await readFile(new URL('../prototype/prototype.js',import.meta.url));res.writeHead(200,{...securityHeaders(),'content-type':'text/javascript; charset=utf-8','cache-control':'no-cache','x-content-type-options':'nosniff'});return res.end(asset);}catch{return send(res,404,{error:'Risorsa non trovata.'});}}
  if(req.method==='GET'&&url.pathname==='/prototype/prototype.css'){try{const asset=await readFile(new URL('../prototype/prototype.css',import.meta.url));res.writeHead(200,{...securityHeaders(),'content-type':'text/css; charset=utf-8','cache-control':'no-cache','x-content-type-options':'nosniff'});return res.end(asset);}catch{return send(res,404,{error:'Risorsa non trovata.'});}}
  if(req.method==='GET'&&url.pathname==='/command-center.js'){try{const asset=await readFile(new URL('../command-center.js',import.meta.url));res.writeHead(200,{...securityHeaders(),'content-type':'text/javascript; charset=utf-8','cache-control':'no-cache','x-content-type-options':'nosniff'});return res.end(asset);}catch{return send(res,404,{error:'Risorsa non trovata.'});}}
  if(req.method==='GET'&&url.pathname==='/command-center.css'){try{const asset=await readFile(new URL('../command-center.css',import.meta.url));res.writeHead(200,{...securityHeaders(),'content-type':'text/css; charset=utf-8','cache-control':'no-cache','x-content-type-options':'nosniff'});return res.end(asset);}catch{return send(res,404,{error:'Risorsa non trovata.'});}}
  if(req.method==='GET'&&url.pathname==='/fantahub-2.css'){try{const asset=await readFile(new URL('../fantahub-2.css',import.meta.url));res.writeHead(200,{...securityHeaders(),'content-type':'text/css; charset=utf-8','cache-control':'no-cache','x-content-type-options':'nosniff'});return res.end(asset);}catch{return send(res,404,{error:'Risorsa non trovata.'});}}
  if(req.method==='GET'&&url.pathname==='/fantahub-theme.js'){try{const asset=await readFile(new URL('../fantahub-theme.js',import.meta.url));res.writeHead(200,{...securityHeaders(),'content-type':'text/javascript; charset=utf-8','cache-control':'no-cache','x-content-type-options':'nosniff'});return res.end(asset);}catch{return send(res,404,{error:'Risorsa non trovata.'});}}
  if(req.method==='POST'&&url.pathname==='/api/webhooks/stripe'){
    if(!pool||!stripeWebhookSecret())return send(res,503,{error:'Webhook pagamenti non configurato.'});
    let raw;try{raw=await readRaw(req);}catch{return send(res,413,{error:'Evento troppo grande.'});}
    if(!await verifyStripeSignature(raw,req.headers['stripe-signature']))return send(res,400,{error:'Firma Stripe non valida.'});
    let event;try{event=JSON.parse(raw.toString('utf8'));}catch{return send(res,400,{error:'Evento JSON non valido.'});}
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      const inserted=await client.query('INSERT INTO fantahub.billing_events(provider_event_id,event_type) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING provider_event_id',[event.id,event.type]);
      if(inserted.rowCount){await processStripeEvent(event,client);}
      await client.query('COMMIT');
      return send(res,200,{received:true,duplicate:!inserted.rowCount});
    }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
  }
  if (req.method === 'GET' && (url.pathname === '/api/health' || url.pathname === '/api/health/ready')) {
    if(!pool)return send(res,503,{ok:false,service:'fantahub-api',database:'not_configured'});
    try{
      await pool.query('SELECT 1');
      if(url.pathname==='/api/health/ready'){
        const requiredTables=[
          'fantahub.users','fantahub.sessions','fantahub.account_tokens',
          'fantahub.leagues','fantahub.league_members','fantahub.teams','fantahub.team_memberships',
          'fantahub.roster_entries','fantahub.roster_changes','fantahub.imports','fantahub.player_catalog',
          'fantahub.standings_snapshots','fantahub.standings_rows','fantahub.matchdays','fantahub.matches',
          'fantahub.transactions','fantahub.league_invites','fantahub.player_availability','fantahub.player_news_syncs',
          'fantahub.subscriptions','fantahub.plan_features','fantahub.billing_events','fantahub.premium_codes',
          'fantahub.premium_code_redemptions','fantahub.ai_usage','fantahub.ai_daily_usage','fantahub.ai_global_daily_usage',
          'fantahub.app_migrations',
          'fantahub.legends_profiles','fantahub.legends_xp_events','fantahub.legends_trophies',
          'fantahub.legends_daily_checkins','fantahub.legends_game_profiles','fantahub.legends_game_actions','fantahub.legends_game_scouts',
          'fantahub.legends_world_clubs','fantahub.legends_world_players','fantahub.legends_world_actions',
          'fantahub.legends_world_fixtures','fantahub.legends_world_matches','fantahub.legends_world_season_summaries',
          'fantahub.legends_world_division_champions','fantahub.legends_world_challenges','fantahub.legends_world_staff',
          'fantahub.legends_world_scout_reports','fantahub.legends_world_cups','fantahub.legends_world_cup_matches',
          'fantahub.legends_world_youth_cups','fantahub.legends_world_youth_cup_matches',
          'fantahub.legends_world_summer_tournaments','fantahub.legends_world_summer_matches','fantahub.legends_world_supercups'
        ];
        const tables=await pool.query('SELECT required.table_name FROM unnest($1::text[]) AS required(table_name) WHERE to_regclass(required.table_name) IS NULL',[requiredTables]);
        const requiredColumns=[
          ['users','email_verified_at'],['users','launch_access_until'],['users','password_hash'],
          ['sessions','token_hash'],['sessions','expires_at'],['leagues','owner_id'],['leagues','season'],
          ['league_members','role'],['teams','league_id'],['team_memberships','user_id'],
          ['roster_entries','role'],['roster_entries','purchase_price'],['roster_changes','before_data'],['roster_changes','after_data'],
          ['imports','kind'],['imports','checksum'],['imports','row_count'],['player_catalog','role'],['player_catalog','quotation'],
          ['standings_snapshots','imported_at'],['standings_rows','points'],['standings_rows','fantasy_points'],
          ['matchdays','number'],['matches','played'],['matches','home_score'],['matches','away_score'],
          ['transactions','purchase_price_at_sale'],['transactions','profit'],['league_invites','revoked_at'],
          ['player_availability','source'],['player_availability','checked_at'],['player_news_syncs','checked_at'],
          ['subscriptions','provider_subscription_id'],['subscriptions','cancel_at_period_end'],
          ['ai_daily_usage','request_count'],['ai_global_daily_usage','request_count'],
          ['legends_world_clubs','division'],['legends_world_clubs','season'],['legends_world_clubs','medical_level'],
          ['legends_world_clubs','injury_prevention_until'],
          ['legends_world_players','role'],['legends_world_players','overall'],['legends_world_players','potential'],
          ['legends_world_players','owner_user_id'],['legends_world_players','injury_type'],
          ['legends_world_players','injury_severity'],['legends_world_players','rehab_progress'],
          ['legends_world_fixtures','is_home'],['legends_world_matches','is_home'],
          ['legends_world_matches','match_type'],['legends_world_matches','opponent_user_id'],
          ['legends_world_actions','action_day'],['legends_world_actions','coins_delta'],
          ['legends_world_season_summaries','division_after'],['legends_world_division_champions','champion_user_id'],
          ['legends_world_staff','level'],['legends_world_staff','weekly_wage'],['legends_world_staff','last_paid_on'],
          ['legends_world_scout_reports','report_level'],['legends_world_scout_reports','scouted_at'],
          ['legends_world_cups','current_round'],['legends_world_cups','champion_user_id'],
          ['legends_world_cup_matches','winner_user_id'],['legends_world_youth_cups','status'],
          ['legends_world_youth_cup_matches','winner_user_id'],
          ['legends_world_summer_tournaments','total_rounds'],['legends_world_summer_tournaments','champion_user_id'],
          ['legends_world_summer_matches','winner_user_id'],['legends_world_supercups','double_champion']
        ];
        const columns=await pool.query(`SELECT required.table_name,required.column_name
          FROM unnest($1::text[],$2::text[]) AS required(table_name,column_name)
          LEFT JOIN information_schema.columns actual
            ON actual.table_schema='fantahub' AND actual.table_name=required.table_name AND actual.column_name=required.column_name
          WHERE actual.column_name IS NULL`,[requiredColumns.map(x=>x[0]),requiredColumns.map(x=>x[1])]);
        const missingTables=tables.rows.map(x=>x.table_name),missingColumns=columns.rows.map(x=>x.table_name+'.'+x.column_name);
        if(missingTables.length||missingColumns.length)return send(res,503,{ok:false,service:'fantahub-api',database:'connected',schema:'not_ready',missingTables,missingColumns});
        return send(res,200,{ok:true,service:'fantahub-api',database:'connected',schema:'ready',emailConfigured:emailReady(),aiConfigured:!!process.env.OPENAI_API_KEY,billingEnabled:billingConfigured(),launchMode:freeLaunchOpen(),publicOriginConfigured:!!APP_ORIGIN});
      }
      return send(res,200,{ok:true,service:'fantahub-api',database:'connected'});
    }catch{return send(res,503,{ok:false,service:'fantahub-api',database:'unavailable'});}
  }
  if (!pool) return send(res, 503, { error: 'Database non configurato. Imposta FANTAHUB_DATABASE_URL.' });
  // Endpoint pubblico di anteprima: non espone rose, email o dati dei partecipanti.
  const invitePreview=url.pathname.match(/^\/api\/invites\/([A-Za-z0-9_-]{32,})$/);
  if(req.method==='GET' && invitePreview){
    const r=await pool.query(`SELECT i.id,i.expires_at,i.max_uses,i.uses_count,l.id AS league_id,l.name,l.season,
      COALESCE((SELECT json_agg(json_build_object('id',t.id,'name',t.name) ORDER BY t.name) FROM fantahub.teams t WHERE t.league_id=l.id),'[]'::json) AS teams
      FROM fantahub.league_invites i JOIN fantahub.leagues l ON l.id=i.league_id
      WHERE i.token_hash=$1 AND i.revoked_at IS NULL AND i.expires_at>now() AND i.uses_count<i.max_uses`,[hash(invitePreview[1])]);
    if(!r.rowCount)return send(res,404,{error:'Questo invito non è valido, è scaduto o è stato revocato.'});
    const x=r.rows[0];return send(res,200,{league:{id:x.league_id,name:x.name,season:x.season,teams:x.teams}});
  }
  // Scheduler autenticato: riutilizza il normale flusso partita per ogni manager, così
  // restano identiche regole, premi, infortuni, promozioni e protezioni anti-duplicato.
  if(req.method==='POST'&&url.pathname==='/api/internal/legends/scheduler'){
    const configured=String(process.env.FANTAHUB_LEGENDS_SCHEDULER_TOKEN||'');
    const supplied=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'');
    const expectedBuffer=Buffer.from(configured),suppliedBuffer=Buffer.from(supplied);
    if(configured.length<32||expectedBuffer.length!==suppliedBuffer.length||!crypto.timingSafeEqual(expectedBuffer,suppliedBuffer))
      return send(res,404,{error:'Endpoint non disponibile.'});
    const lockClient=await pool.connect(),lockName='fantahub:legends:daily-scheduler';
    let locked=false,played=0,skipped=0,failed=0;
    try{
      const lock=await lockClient.query('SELECT pg_try_advisory_lock(hashtext($1)) AS locked',[lockName]);
      locked=lock.rows[0]?.locked===true;
      if(!locked)return send(res,409,{error:'Un avanzamento automatico è già in corso. Riprova al prossimo ciclo.'});
      const clubs=await lockClient.query(`SELECT c.user_id,c.club_name,c.division,c.season
        FROM fantahub.legends_world_clubs c
        ORDER BY c.division,c.season,c.created_at,c.user_id`);
      const origin=APP_ORIGIN||'http://127.0.0.1:'+PORT;
      const items=[];
      for(const club of clubs.rows){
        const token=crypto.randomBytes(32).toString('base64url'),tokenHash=hash(token);
        try{
          await lockClient.query("INSERT INTO fantahub.sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '2 minutes')",[club.user_id,tokenHash]);
          const response=await fetch('http://127.0.0.1:'+PORT+'/api/legends/world',{
            method:'POST',
            headers:{'content-type':'application/json','cookie':'fh_session='+token,'origin':origin,'x-fh-internal-scheduler':configured},
            body:JSON.stringify({action:'match',tactic:'balanced'}),
            signal:AbortSignal.timeout(30000)
          });
          const result=await response.json().catch(()=>({error:'Risposta del motore non valida.'}));
          if(response.ok){played++;items.push({club:club.club_name,status:'played',detail:result.detail||''});}
          else if(response.status===409){skipped++;items.push({club:club.club_name,status:'skipped',reason:result.error||'Giornata già gestita o non disponibile.'});}
          else if(response.status===403){skipped++;items.push({club:club.club_name,status:'ineligible',reason:result.error||'Accesso Legends non attivo.'});}
          else{failed++;items.push({club:club.club_name,status:'failed',reason:result.error||'Errore del motore.'});}
        }catch(error){failed++;items.push({club:club.club_name,status:'failed',reason:String(error.message||'Errore interno').slice(0,180)});}
        finally{await lockClient.query('DELETE FROM fantahub.sessions WHERE token_hash=$1',[tokenHash]).catch(()=>{});}
      }
      return send(res,failed?500:200,{ok:failed===0,processed:clubs.rowCount,played,skipped,failed,items});
    }finally{
      if(locked)await lockClient.query('SELECT pg_advisory_unlock(hashtext($1))',[lockName]).catch(()=>{});
      lockClient.release();
    }
  }
  if (['POST','PUT','PATCH','DELETE'].includes(req.method)) { const expected=APP_ORIGIN || ((req.headers['x-forwarded-proto'] || 'http') + '://' + req.headers.host); if(req.headers.origin && req.headers.origin !== expected)return send(res,403,{error:'Origine non autorizzata.'}); if(process.env.NODE_ENV==='production'&&getToken(req)&&!req.headers.origin)return send(res,403,{error:'Richiesta senza origine verificabile.'}); }
  const ip = req.socket.remoteAddress || 'unknown';
  // A shared office/school IP can legitimately serve several new managers in one session.
  const requestLimits={'/api/register':20,'/api/login':8,'/api/account/password-reset':10,'/api/account/password-reset/confirm':8,'/api/account/verification':5};
  if(req.method==='POST'&&Object.hasOwn(requestLimits,url.pathname)&&limited(ip+url.pathname,requestLimits[url.pathname]))return send(res,429,{error:'Troppi tentativi. Riprova tra qualche minuto.'});
  let body = {};
  if (['POST','PUT','PATCH'].includes(req.method)) { try { body = await readBody(req); } catch (e) { return send(res, e.message === 'BODY_TOO_LARGE' ? 413 : 400, { error: e.message === 'BODY_TOO_LARGE' ? 'Richiesta troppo grande.' : 'JSON non valido.' }); } }

  if(req.method==='GET'&&url.pathname==='/api/account/verify-email'){
    const token=String(url.searchParams.get('token')||'');
    if(token.length<32)return send(res,400,{error:'Link di verifica non valido.'});
    const client=await pool.connect();try{await client.query('BEGIN');
      const r=await client.query("SELECT user_id FROM fantahub.account_tokens WHERE token_hash=$1 AND purpose='verify_email' AND used_at IS NULL AND expires_at>now() FOR UPDATE",[hash(token)]);
      if(!r.rowCount){await client.query('ROLLBACK');return send(res,400,{error:'Link scaduto o già utilizzato. Richiedi una nuova email di verifica.'});}
      await client.query('UPDATE fantahub.users SET email_verified_at=now(),updated_at=now() WHERE id=$1',[r.rows[0].user_id]);
      await client.query('UPDATE fantahub.account_tokens SET used_at=now() WHERE token_hash=$1',[hash(token)]);
      await client.query('COMMIT');return send(res,200,{ok:true,message:'Indirizzo email verificato. Ora puoi usare tutte le funzioni abilitate al tuo account.'});
    }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
  }
  if(req.method==='POST'&&url.pathname==='/api/account/password-reset'&&limited((req.socket.remoteAddress||'unknown')+':password-reset',5))return send(res,429,{error:'Troppe richieste di recupero. Riprova tra qualche minuto.'});
  if(req.method==='POST'&&url.pathname==='/api/account/password-reset'){
    const email=String(body.email||'').trim().toLowerCase();
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return send(res,400,{error:'Inserisci un indirizzo email valido.'});
    if(!emailReady())return send(res,503,{error:'Recupero password non disponibile: servizio email non configurato.'});
    const r=await pool.query('SELECT id,email FROM fantahub.users WHERE email=$1',[email]);
    if(r.rowCount){try{const token=await createAccountToken(r.rows[0].id,'password_reset',1);const link=appOrigin()+'/?reset='+encodeURIComponent(token);await sendAccountEmail(email,'Reimposta la password FantaHub','<p>Hai richiesto di reimpostare la password.</p><p><a href="'+link+'">Crea una nuova password</a></p><p>Il link scade tra un’ora. Se non hai fatto tu la richiesta, ignora questa email.</p>');}catch(e){console.error('Invio recupero password non riuscito',e.message);}}
    return send(res,200,{ok:true,message:'Se l’account esiste, riceverai un link per reimpostare la password.'});
  }
  if(req.method==='POST'&&url.pathname==='/api/account/password-reset/confirm'){
    const token=String(body.token||''),newPassword=String(body.newPassword||'');
    if(token.length<32||newPassword.length<10||newPassword.length>200)return send(res,400,{error:'Link non valido o password non conforme (almeno 10 caratteri).'});
    const salt=crypto.randomBytes(16),derived=await new Promise((resolve,reject)=>crypto.scrypt(newPassword,salt,64,(err,key)=>err?reject(err):resolve(key)));
    const passwordHash='scrypt:'+salt.toString('hex')+':'+Buffer.from(derived).toString('hex'),client=await pool.connect();
    try{await client.query('BEGIN');
      const r=await client.query("SELECT user_id FROM fantahub.account_tokens WHERE token_hash=$1 AND purpose='password_reset' AND used_at IS NULL AND expires_at>now() FOR UPDATE",[hash(token)]);
      if(!r.rowCount){await client.query('ROLLBACK');return send(res,400,{error:'Link scaduto o già utilizzato. Richiedi un nuovo recupero.'});}
      const userId=r.rows[0].user_id;
      await client.query('UPDATE fantahub.users SET password_hash=$1,updated_at=now() WHERE id=$2',[passwordHash,userId]);
      await client.query('DELETE FROM fantahub.sessions WHERE user_id=$1',[userId]);
      await client.query('UPDATE fantahub.account_tokens SET used_at=now() WHERE user_id=$1 AND purpose=$2 AND used_at IS NULL',[userId,'password_reset']);
      await client.query('COMMIT');return send(res,200,{ok:true,message:'Password reimpostata. Accedi con la nuova password.'});
    }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
  }
  if (req.method === 'POST' && url.pathname === '/api/register') {
    const email = String(body.email || '').trim().toLowerCase(), name = String(body.displayName || '').trim(), password = String(body.password || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || name.length < 2 || name.length > 60 || password.length < 10 || password.length > 200) return send(res, 400, { error: 'Inserisci email valida, nome (2-60 caratteri) e password di almeno 10 caratteri.' });
    if (!legalPublished() && !promoAdmin({email})) return send(res, 503, { error: 'Le registrazioni pubbliche saranno aperte dopo la pubblicazione dei termini e dell’informativa privacy.' });
    const salt = crypto.randomBytes(16), derived = await new Promise((resolve,reject)=>crypto.scrypt(password,salt,64,(err,key)=>err?reject(err):resolve(key)));
    const passwordHash = `scrypt:${salt.toString('hex')}:${Buffer.from(derived).toString('hex')}`;
    try {
      const result = await pool.query('INSERT INTO fantahub.users(email,password_hash,display_name,launch_access_until) VALUES($1,$2,$3,CASE WHEN $4::boolean THEN now()+interval \'12 months\' ELSE NULL END) RETURNING id,email,display_name,email_verified_at,launch_access_until', [email,passwordHash,name,freeLaunchOpen()]);
      const token = crypto.randomBytes(32).toString('base64url');
      await pool.query('INSERT INTO fantahub.sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval \'14 days\')',[result.rows[0].id,hash(token)]);
      let verificationSent=false;
      if(emailReady()){try{const verifyToken=await createAccountToken(result.rows[0].id,'verify_email',24);const link=appOrigin()+'/?verify='+encodeURIComponent(verifyToken);verificationSent=await sendAccountEmail(email,'Conferma la tua email su FantaHub','<p>Ciao '+safeEmailHtml(name)+',</p><p>Conferma il tuo indirizzo email per attivare tutte le funzioni del tuo account.</p><p><a href="'+link+'">Conferma indirizzo email</a></p><p>Il link scade tra 24 ore. Se non hai creato tu l’account, ignora questa email.</p>');}catch(e){console.error('Invio verifica email non riuscito',e.message);}}
      return send(res,201,{user:result.rows[0],verificationSent,emailVerified:!!result.rows[0].email_verified_at},{'set-cookie':cookie(token,SESSION_DAYS*86400)});
    } catch (e) { if(e.code==='23505') return send(res,409,{error:'Questa email è già registrata.'}); throw e; }
  }
  if (req.method === 'POST' && url.pathname === '/api/login') {
    const email=String(body.email||'').trim().toLowerCase(), password=String(body.password||'');
    const result=await pool.query('SELECT id,email,display_name,password_hash,email_verified_at,launch_access_until FROM fantahub.users WHERE email=$1',[email]);
    const row=result.rows[0]; let valid=false;
    if(row?.password_hash?.startsWith('scrypt:')) { const [,saltHex,keyHex]=row.password_hash.split(':'); const actual=await new Promise((resolve,reject)=>crypto.scrypt(password,Buffer.from(saltHex,'hex'),64,(err,key)=>err?reject(err):resolve(key))); valid=crypto.timingSafeEqual(Buffer.from(keyHex,'hex'),Buffer.from(actual)); }
    if(!valid) return send(res,401,{error:'Email o password non corretti.'});
    const token=crypto.randomBytes(32).toString('base64url');
    await pool.query('INSERT INTO fantahub.sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval \'14 days\')',[row.id,hash(token)]);
    return send(res,200,{user:{id:row.id,email:row.email,display_name:row.display_name,email_verified_at:row.email_verified_at,launch_access_until:row.launch_access_until}},{'set-cookie':cookie(token,SESSION_DAYS*86400)});
  }
  if (req.method === 'POST' && url.pathname === '/api/logout') {
    const token=getToken(req); if(token) await pool.query('DELETE FROM fantahub.sessions WHERE token_hash=$1',[hash(token)]);
    return send(res,200,{ok:true},{'set-cookie':cookie('',0)});
  }
  const user=await userFor(req);
  if(req.method==='GET' && url.pathname==='/api/me') return user ? send(res,200,{user}) : send(res,401,{error:'Non autenticato.'});
  if(!user) return send(res,401,{error:'Accedi per continuare.'});
  if(req.method==='POST'&&url.pathname==='/api/account/delete'){
    if(String(body.confirmation||'')!=='ELIMINA')return send(res,400,{error:'Per confermare, scrivi ELIMINA.'});
    const currentPassword=String(body.currentPassword||'');
    const account=await pool.query('SELECT password_hash FROM fantahub.users WHERE id=$1',[user.id]);
    const encoded=account.rows[0]?.password_hash||'';let valid=false;
    if(encoded.startsWith('scrypt:')){const [,saltHex,keyHex]=encoded.split(':');const actual=await new Promise((resolve,reject)=>crypto.scrypt(currentPassword,Buffer.from(saltHex,'hex'),64,(err,key)=>err?reject(err):resolve(key)));const expected=Buffer.from(keyHex,'hex');valid=expected.length===actual.length&&crypto.timingSafeEqual(expected,actual);}
    if(!valid)return send(res,401,{error:'La password attuale non è corretta.'});
    const active=await pool.query(`SELECT s.provider,s.provider_subscription_id,s.status FROM fantahub.subscriptions s
      WHERE s.status IN ('active','past_due') AND s.provider IS DISTINCT FROM 'promo_code' AND ((s.scope='user' AND s.user_id=$1) OR (s.scope='league' AND s.league_id IN (SELECT id FROM fantahub.leagues WHERE owner_id=$1)))`,[user.id]);
    for(const sub of active.rows){
      if(sub.provider!=='stripe'||!sub.provider_subscription_id||!stripeSecret())return send(res,409,{error:'Prima di eliminare l’account devi cancellare o risolvere tutti gli abbonamenti attivi.'});
      const cancel=await fetch('https://api.stripe.com/v1/subscriptions/'+encodeURIComponent(sub.provider_subscription_id),{method:'DELETE',headers:{authorization:'Bearer '+stripeSecret()}});
      if(!cancel.ok)return send(res,502,{error:'Non sono riuscito a cancellare un abbonamento. Nessun dato account è stato eliminato.'});
    }
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      const membershipLeagues=await client.query("SELECT league_id FROM fantahub.league_members WHERE user_id=$1 AND role<>'owner'",[user.id]);
      const owned=await client.query('SELECT id FROM fantahub.leagues WHERE owner_id=$1 FOR UPDATE',[user.id]);
      for(const league of owned.rows){
        const successor=await client.query(`SELECT user_id FROM fantahub.league_members WHERE league_id=$1 AND user_id<>$2
          ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END,created_at LIMIT 1 FOR UPDATE`,[league.id,user.id]);
        if(successor.rowCount){
          await client.query('UPDATE fantahub.leagues SET owner_id=$1 WHERE id=$2',[successor.rows[0].user_id,league.id]);
          await client.query("UPDATE fantahub.league_members SET role='owner' WHERE league_id=$1 AND user_id=$2",[league.id,successor.rows[0].user_id]);
          await client.query('DELETE FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[league.id,user.id]);
        }else{
          await client.query('DELETE FROM fantahub.leagues WHERE id=$1',[league.id]);
        }
      }
      await client.query('DELETE FROM fantahub.league_invites WHERE created_by=$1',[user.id]);
      await client.query('DELETE FROM fantahub.roster_changes WHERE changed_by=$1',[user.id]);
      await client.query('DELETE FROM fantahub.imports WHERE user_id=$1',[user.id]);
      await client.query('DELETE FROM fantahub.subscriptions WHERE (scope=\'user\' AND user_id=$1) OR (scope=\'league\' AND league_id=ANY($2::uuid[]))',[user.id,owned.rows.map(x=>x.id)]);
      await client.query('DELETE FROM fantahub.users WHERE id=$1',[user.id]);
      await client.query('COMMIT');
      for(const row of membershipLeagues.rows){try{await syncCompleteSubscriptionQuantity(row.league_id);}catch(error){console.warn('FantaHub Complete quantity sync failed:',error.message);}}
      return send(res,200,{ok:true,message:'Account eliminato. Le leghe con altri partecipanti sono state trasferite al prossimo amministratore o partecipante; le leghe senza altri membri sono state eliminate.'},{'set-cookie':cookie('',0)});
    }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
  }
  if(req.method==='POST'&&url.pathname==='/api/account/verification'){
    if(limited('verify:'+user.id,3))return send(res,429,{error:'Hai già richiesto più email di verifica. Riprova più tardi.'});
    if(!emailReady())return send(res,503,{error:'Verifica email non disponibile: servizio email non configurato.'});
    if(user.email_verified_at)return send(res,200,{ok:true,message:'Il tuo indirizzo email è già verificato.'});
    const token=await createAccountToken(user.id,'verify_email',24),link=appOrigin()+'/?verify='+encodeURIComponent(token);
    await sendAccountEmail(user.email,'Conferma la tua email su FantaHub','<p>Conferma il tuo indirizzo email.</p><p><a href="'+link+'">Verifica email</a></p><p>Il link scade tra 24 ore.</p>');
    return send(res,200,{ok:true,message:'Ti abbiamo inviato una nuova email di verifica.'});
  }

  const promoCodeRoute=url.pathname.match(/^\/api\/premium-codes(?:\/([0-9a-f-]+))?$/i);
  if(promoCodeRoute){
    if(req.method==='GET'){
      if(!promoAdmin(user))return send(res,403,{error:'Solo il gestore FantaHub può amministrare i codici Premium.'});
      const rows=await pool.query(`SELECT c.id,c.label,c.duration_months,c.max_uses,c.uses_count,c.expires_at,c.revoked_at,c.created_at,
        (SELECT count(*)::int FROM fantahub.premium_code_redemptions r WHERE r.code_id=c.id) AS redeemed
        FROM fantahub.premium_codes c ORDER BY c.created_at DESC LIMIT 100`);
      return send(res,200,{codes:rows.rows});
    }
    if(req.method==='POST'){
      if(!promoAdmin(user))return send(res,403,{error:'Solo il gestore FantaHub può creare codici Premium.'});
      const months=Number(body.months),maxUses=Number(body.maxUses),expiryDays=Number(body.expiryDays||90),label=String(body.label||'').trim().slice(0,80);
      if(!Number.isInteger(months)||months<1||months>24||!Number.isInteger(maxUses)||maxUses<1||maxUses>500||!Number.isInteger(expiryDays)||expiryDays<1||expiryDays>365)return send(res,400,{error:'Durata, numero di utilizzi o scadenza del codice non validi.'});
      const token='FH-'+crypto.randomBytes(5).toString('hex').toUpperCase()+'-'+crypto.randomBytes(3).toString('hex').toUpperCase();
      const saved=await pool.query(`INSERT INTO fantahub.premium_codes(token_hash,label,duration_months,max_uses,expires_at,created_by)
        VALUES($1,$2,$3,$4,now()+($5::text||' days')::interval,$6)
        RETURNING id,label,duration_months,max_uses,uses_count,expires_at,created_at`,[hash(token),label,months,maxUses,expiryDays,user.id]);
      return send(res,201,{code:{...saved.rows[0],token}});
    }
    if(req.method==='DELETE'&&promoCodeRoute[1]){
      if(!promoAdmin(user))return send(res,403,{error:'Solo il gestore FantaHub può disattivare codici Premium.'});
      const r=await pool.query('UPDATE fantahub.premium_codes SET revoked_at=now() WHERE id=$1 AND revoked_at IS NULL RETURNING id',[promoCodeRoute[1]]);
      if(!r.rowCount)return send(res,404,{error:'Codice non trovato o già disattivato.'});
      return send(res,200,{ok:true});
    }
  }
  if(req.method==='POST'&&url.pathname==='/api/premium-codes/redeem'){
    if(limited('premium-code:'+user.id,8))return send(res,429,{error:'Hai provato troppi codici. Riprova più tardi.'});
    const token=String(body.code||'').trim().toUpperCase().replace(/\s+/g,'');
    if(!/^FH-[A-F0-9]{10}-[A-F0-9]{6}$/.test(token))return send(res,400,{error:'Inserisci un codice FantaHub valido.'});
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      const code=await client.query('SELECT * FROM fantahub.premium_codes WHERE token_hash=$1 FOR UPDATE',[hash(token)]);
      if(!code.rowCount){await client.query('ROLLBACK');return send(res,404,{error:'Codice non riconosciuto.'});}
      const item=code.rows[0];
      if(item.revoked_at||(item.expires_at&&new Date(item.expires_at)<=new Date())||Number(item.uses_count)>=Number(item.max_uses)){await client.query('ROLLBACK');return send(res,410,{error:'Questo codice è scaduto, disattivato o ha esaurito gli utilizzi.'});}
      const prior=await client.query('SELECT 1 FROM fantahub.premium_code_redemptions WHERE code_id=$1 AND user_id=$2',[item.id,user.id]);
      if(prior.rowCount){await client.query('ROLLBACK');return send(res,409,{error:'Hai già utilizzato questo codice sul tuo account.'});}
      const sub=await client.query(`INSERT INTO fantahub.subscriptions(scope,user_id,plan_code,status,starts_at,ends_at,provider,provider_reference)
        VALUES('user',$1,'individual_premium','active',now(),now()+($2::text||' months')::interval,'promo_code',$3) RETURNING id,ends_at`,[user.id,item.duration_months,item.id]);
      await client.query('INSERT INTO fantahub.premium_code_redemptions(code_id,user_id,subscription_id,granted_until) VALUES($1,$2,$3,$4)',[item.id,user.id,sub.rows[0].id,sub.rows[0].ends_at]);
      await client.query('UPDATE fantahub.premium_codes SET uses_count=uses_count+1 WHERE id=$1',[item.id]);
      await client.query('COMMIT');
      return send(res,200,{ok:true,premium:true,endsAt:sub.rows[0].ends_at,message:'Codice riscattato! FantaHub Premium è attivo fino al '+new Date(sub.rows[0].ends_at).toLocaleDateString('it-IT')+'.'});
    }catch(error){await client.query('ROLLBACK');if(error.code==='23505')return send(res,409,{error:'Hai già utilizzato questo codice.'});throw error;}
    finally{client.release();}
  }

  if(req.method==='GET'&&url.pathname==='/api/billing/status'){
    const leagueId=String(url.searchParams.get('leagueId')||'');
    if(leagueId){const m=await pool.query('SELECT role FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);if(!m.rowCount)return send(res,404,{error:'Lega non trovata.'});}
    const access=leagueId?await hasPremium(user.id,leagueId):await hasPremium(user.id,null);
    const subs=await pool.query(`SELECT plan_code,status,starts_at,ends_at,cancel_at_period_end,provider FROM fantahub.subscriptions
      WHERE (scope='user' AND user_id=$1) OR (scope='league' AND league_id=$2) ORDER BY created_at DESC LIMIT 10`,[user.id,leagueId||null]);
    const customer=await pool.query(`SELECT s.provider_customer_id FROM fantahub.subscriptions s LEFT JOIN fantahub.leagues l ON l.id=s.league_id WHERE s.provider='stripe'
      AND ((s.scope='user' AND s.user_id=$1) OR (s.scope='league' AND s.league_id=$2 AND l.owner_id=$1)) AND s.provider_customer_id IS NOT NULL ORDER BY s.created_at DESC LIMIT 1`,[user.id,leagueId||null]);
    const prices=stripePrices(),participantCount=leagueId?Number((await pool.query('SELECT count(*)::int AS count FROM fantahub.league_members WHERE league_id=$1',[leagueId])).rows[0]?.count||0):0;return send(res,200,{...access,promoAdmin:promoAdmin(user),freeLaunchOpen:freeLaunchOpen(),subscriptions:subs.rows,participantCount,portalAvailable:!!customer.rowCount,billingConfigured:billingConfigured(),aiConfigured:!!process.env.OPENAI_API_KEY,proEnabled:process.env.FANTAHUB_PRO_ENABLED==='true',prices:{individual:prices.individual,leaguePerParticipant:prices.leaguePerParticipant,leagueTotalCents:participantCount*prices.leaguePerParticipant,completePerParticipant:prices.completePerParticipant,completeTotalCents:participantCount*prices.completePerParticipant},legal:{termsUrl:process.env.FANTAHUB_TERMS_URL||'',privacyUrl:process.env.FANTAHUB_PRIVACY_URL||''}});
  }
  if(req.method==='POST'&&url.pathname==='/api/billing/checkout'){
    if(freeLaunchOpen())return send(res,403,{error:'Durante il lancio non ci sono pagamenti: tutte le funzioni sono gratuite per gli account registrati nel periodo promozionale.'});
    if(!stripeSecret()||!stripeWebhookSecret()||!legalPublished())return send(res,503,{error:'Pagamenti bloccati: completa Stripe, webhook, dati legali e pubblicazione verificata di termini e privacy policy.'});
    if(!user.email_verified_at)return send(res,403,{error:'Verifica prima il tuo indirizzo email per attivare un abbonamento.'});
    const plan=String(body.plan||''),leagueId=String(body.leagueId||'');
    if(plan==='complete_premium'&&process.env.FANTAHUB_PRO_ENABLED!=='true')return send(res,403,{error:'FantaHub Pro sarà attivato in una fase successiva. Per ora sono disponibili le funzioni gratuite e i piani Premium.'});
    if(!['individual_premium','league_premium','complete_premium'].includes(plan))return send(res,400,{error:'Piano non valido.'});
    const scope=plan==='individual_premium'?'user':'league';
    if(scope==='league'){
      const member=await pool.query('SELECT role FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
      if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
      if(member.rows[0].role!=='owner')return send(res,403,{error:'Solo il proprietario della lega può attivare il Premium condiviso.'});
    }
    const active=await hasPremium(user.id,scope==='league'?leagueId:null);
    if((plan==='individual_premium'&&active.individual)||(plan==='league_premium'&&active.league)||(plan==='complete_premium'&&active.complete))return send(res,409,{error:'Questo piano è già attivo.'});
    if(plan==='complete_premium'&&(active.individual||active.league))return send(res,409,{error:'Per evitare doppi addebiti, cancella prima gli abbonamenti Individuale o Lega già attivi.'});
    const prices=stripePrices();
    const participantResult=scope==='league'?await pool.query('SELECT count(*)::int AS count FROM fantahub.league_members WHERE league_id=$1',[leagueId]):null;
    const participantCount=scope==='league'?Math.max(1,Number(participantResult.rows[0]?.count||1)):1;
    const amount=plan==='individual_premium'?prices.individual:plan==='league_premium'?prices.leaguePerParticipant:prices.completePerParticipant;
    const quantity=scope==='league'?participantCount:1,minimumUnitAmount=plan==='individual_premium'?50:100;
    if(!Number.isInteger(amount)||amount<minimumUnitAmount||amount>50000||!Number.isInteger(quantity)||quantity<1||quantity>500||amount*quantity>5000000)return send(res,503,{error:'Prezzo del piano non configurato o inferiore al minimo previsto; controlla anche il numero di partecipanti.'});
    const metadata={scope,plan_code:plan,user_id:scope==='user'?user.id:'',league_id:scope==='league'?leagueId:''};
    const existingCustomer=await pool.query(`SELECT s.provider_customer_id FROM fantahub.subscriptions s
      LEFT JOIN fantahub.leagues l ON l.id=s.league_id
      WHERE s.provider='stripe' AND s.provider_customer_id IS NOT NULL
      AND ((s.scope='user' AND s.user_id=$1) OR (s.scope='league' AND l.owner_id=$1))
      ORDER BY s.created_at DESC LIMIT 1`,[user.id]);
    const params={
      mode:'subscription',success_url:appOrigin()+'/?billing=success',cancel_url:appOrigin()+'/?billing=cancelled',
      ...(existingCustomer.rowCount?{customer:existingCustomer.rows[0].provider_customer_id}:{customer_email:user.email}),client_reference_id:user.id,
      'line_items[0][price_data][currency]':'eur','line_items[0][price_data][unit_amount]':String(amount),
      'line_items[0][price_data][recurring][interval]':'month','line_items[0][quantity]':String(quantity),'line_items[0][price_data][product_data][name]':plan==='individual_premium'?'FantaHub Premium Individuale':plan==='league_premium'?'FantaHub Premium Lega':'FantaHub Pro',
      'subscription_data[metadata][scope]':metadata.scope,'subscription_data[metadata][plan_code]':metadata.plan_code,
      'subscription_data[metadata][user_id]':metadata.user_id,'subscription_data[metadata][league_id]':metadata.league_id,'subscription_data[metadata][participant_count]':String(quantity),
      'metadata[scope]':metadata.scope,'metadata[plan_code]':metadata.plan_code,'metadata[user_id]':metadata.user_id,'metadata[league_id]':metadata.league_id,'metadata[participant_count]':String(quantity)
    };
    const session=await stripeApi('/checkout/sessions',params,hash('fantahub-checkout:'+user.id+':'+plan+':'+(leagueId||'')+':'+new Date().toISOString().slice(0,10)+':'+participantCount));
    return send(res,200,{url:session.url});
  }
  if(req.method==='POST'&&url.pathname==='/api/billing/portal'){
    if(!stripeSecret())return send(res,503,{error:'Portale pagamenti non configurato.'});
    const leagueId=String(body.leagueId||'');
    const r=await pool.query(`SELECT s.provider_customer_id FROM fantahub.subscriptions s LEFT JOIN fantahub.leagues l ON l.id=s.league_id WHERE s.provider='stripe'
      AND s.provider_customer_id IS NOT NULL AND ((s.scope='user' AND s.user_id=$1) OR (s.scope='league' AND s.league_id=$2 AND l.owner_id=$1))
      ORDER BY s.created_at DESC LIMIT 1`,[user.id,leagueId||null]);
    if(!r.rowCount)return send(res,404,{error:'Non trovo un abbonamento da gestire o non sei il proprietario della lega.'});
    const portal=await stripeApi('/billing_portal/sessions',{customer:r.rows[0].provider_customer_id,return_url:appOrigin()+'/?page=premium'});
    return send(res,200,{url:portal.url});
  }

  if(req.method==='POST' && url.pathname==='/api/account/password'){
    const currentPassword=String(body.currentPassword||''),newPassword=String(body.newPassword||'');
    if(newPassword.length<10||newPassword.length>200)return send(res,400,{error:'La nuova password deve contenere almeno 10 caratteri.'});
    const account=await pool.query('SELECT password_hash FROM fantahub.users WHERE id=$1',[user.id]);
    const encoded=account.rows[0]?.password_hash||'';
    let valid=false;
    if(encoded.startsWith('scrypt:')){
      const [,saltHex,keyHex]=encoded.split(':');
      const actual=await new Promise((resolve,reject)=>crypto.scrypt(currentPassword,Buffer.from(saltHex,'hex'),64,(err,key)=>err?reject(err):resolve(key)));
      const expected=Buffer.from(keyHex,'hex');
      valid=expected.length===actual.length&&crypto.timingSafeEqual(expected,actual);
    }
    if(!valid)return send(res,401,{error:'La password attuale non è corretta.'});
    if(currentPassword===newPassword)return send(res,400,{error:'Scegli una password diversa da quella attuale.'});
    const salt=crypto.randomBytes(16),derived=await new Promise((resolve,reject)=>crypto.scrypt(newPassword,salt,64,(err,key)=>err?reject(err):resolve(key)));
    const passwordHash='scrypt:'+salt.toString('hex')+':'+Buffer.from(derived).toString('hex');
    const oldTokenHash=hash(getToken(req)),newToken=crypto.randomBytes(32).toString('base64url'),newTokenHash=hash(newToken),client=await pool.connect();
    try{
      await client.query('BEGIN');
      await client.query('UPDATE fantahub.users SET password_hash=$1,updated_at=now() WHERE id=$2',[passwordHash,user.id]);
      const refreshed=await client.query("UPDATE fantahub.sessions SET token_hash=$1,expires_at=now()+interval '14 days' WHERE user_id=$2 AND token_hash=$3 RETURNING id",[newTokenHash,user.id,oldTokenHash]);
      if(!refreshed.rowCount)throw new Error('Sessione non valida. Accedi di nuovo.');
      await client.query('DELETE FROM fantahub.sessions WHERE user_id=$1 AND token_hash<>$2',[user.id,newTokenHash]);
      await client.query('COMMIT');
      return send(res,200,{ok:true,message:'Password aggiornata. Le altre sessioni sono state chiuse.'},{'set-cookie':cookie(newToken,SESSION_DAYS*86400)});
    }catch(e){await client.query('ROLLBACK');return send(res,401,{error:e.message||'Impossibile aggiornare la password.'});}
    finally{client.release();}
  }

  const acceptInvite=url.pathname.match(/^\/api\/invites\/([A-Za-z0-9_-]{32,})\/accept$/);
  if(req.method==='POST' && acceptInvite){
    const client=await pool.connect();
    try{await client.query('BEGIN');
      const r=await client.query(`SELECT id,league_id FROM fantahub.league_invites WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>now() AND uses_count<max_uses FOR UPDATE`,[hash(acceptInvite[1])]);
      if(!r.rowCount){await client.query('ROLLBACK');return send(res,404,{error:'Invito non valido, scaduto o esaurito.'});}
      const inv=r.rows[0];
      await client.query(`INSERT INTO fantahub.league_members(league_id,user_id,role) VALUES($1,$2,'member') ON CONFLICT(league_id,user_id) DO NOTHING`,[inv.league_id,user.id]);
      await client.query('UPDATE fantahub.league_invites SET uses_count=uses_count+1 WHERE id=$1',[inv.id]);
      await client.query('COMMIT');
      try{await syncCompleteSubscriptionQuantity(inv.league_id);}catch(error){console.warn('FantaHub Complete quantity sync failed:',error.message);}
      return send(res,200,{ok:true,league_id:inv.league_id});
    }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
  }

  if(req.method==='GET' && url.pathname==='/api/leagues') {
    const r=await pool.query(`SELECT l.id,l.name,l.season,l.platform,l.created_at,lm.role,(SELECT count(*)::int FROM fantahub.teams t WHERE t.league_id=l.id) AS team_count FROM fantahub.leagues l JOIN fantahub.league_members lm ON lm.league_id=l.id WHERE lm.user_id=$1 ORDER BY l.created_at DESC`,[user.id]);
    return send(res,200,{leagues:r.rows});
  }
  if(req.method==='POST' && url.pathname==='/api/leagues') {
    const name=String(body.name||'').trim(),season=String(body.season||'').trim();
    if(name.length<2||name.length>80||!/^\d{4}\/\d{2}$/.test(season)) return send(res,400,{error:'Nome lega o stagione non validi (es. 2026/27).'});
    const client=await pool.connect(); try { await client.query('BEGIN');
      const l=await client.query('INSERT INTO fantahub.leagues(name,season,owner_id) VALUES($1,$2,$3) RETURNING id,name,season,platform',[name,season,user.id]);
      await client.query('INSERT INTO fantahub.league_members(league_id,user_id,role) VALUES($1,$2,\'owner\')',[l.rows[0].id,user.id]);
      await client.query('COMMIT'); return send(res,201,{league:l.rows[0]});
    } catch(e){await client.query('ROLLBACK');if(e.code==='23505')return send(res,409,{error:'Hai già una lega con questo nome e stagione.'});throw e;}finally{client.release();}
  }
  const dataStatusMatch=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/data-status$/i);
  if(dataStatusMatch&&req.method==='GET'){
    const leagueId=dataStatusMatch[1];
    const member=await pool.query('SELECT 1 FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
    if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
    const [byKind,totals]=await Promise.all([
      pool.query(`SELECT kind,max(created_at) AS imported_at,sum(row_count)::int AS imported_rows,count(*)::int AS imports
        FROM fantahub.imports WHERE league_id=$1 GROUP BY kind ORDER BY max(created_at) DESC`,[leagueId]),
      pool.query('SELECT max(created_at) AS latest_import_at,COALESCE(sum(row_count),0)::int AS total_rows,count(*)::int AS total_imports FROM fantahub.imports WHERE league_id=$1',[leagueId])
    ]);
    return send(res,200,{latestImportAt:totals.rows[0].latest_import_at,totalRows:totals.rows[0].total_rows,totalImports:totals.rows[0].total_imports,byKind:byKind.rows,source:'user-file-import'});
  }
  const importMatch=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/import$/i);
  if(importMatch && req.method==='POST') {
    const leagueId=importMatch[1], kind=String(body.kind||''), rows=body.rows;
    const member=await pool.query('SELECT role FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
    if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
    if(!['owner','admin'].includes(member.rows[0].role))return send(res,403,{error:'Solo il proprietario o un amministratore può aggiornare i dati della lega.'});
    if(!['rosters','standings','calendar','results'].includes(kind)||!Array.isArray(rows)||rows.length<1||rows.length>1000)return send(res,400,{error:'Importazione non valida. Controlla il tipo di dati e il numero di righe.'});
    const client=await pool.connect();let saved=0,excludedZero=0;
    try{
      await client.query('BEGIN');
      if(kind==='rosters'){
        const clean=[],seen=new Set();
        for(let i=0;i<rows.length;i++){
          const row=rows[i]||{},team=String(row.team||'').trim(),player=String(row.player||'').trim(),role=String(row.role||'').trim().toUpperCase(),loanTo=String(row.loanTo??row.loan_to??'').trim();
          if(!team&&!player&&!role&&(row.price===''||row.price==null))continue;
          if(!team||!player||team.length>80||player.length>100||loanTo.length>80||!['P','D','C','A'].includes(role)||player.toLowerCase()==='totale')throw new Error('Riga '+(i+1)+': squadra, calciatore, ruolo o prestito non valido. Nessun dato è stato modificato.');
          if(loanTo&&loanTo.toLocaleLowerCase('it')===team.toLocaleLowerCase('it'))throw new Error('Riga '+(i+1)+': un calciatore non può essere in prestito alla propria squadra.');
          const rawPrice=row.price===''||row.price==null?null:Number(row.price);
          if(rawPrice!==null&&(!Number.isInteger(rawPrice)||rawPrice<0||rawPrice>100000))throw new Error('Riga '+(i+1)+': il prezzo deve essere un numero intero tra 0 e 100.000.');
          const key=team.toLocaleLowerCase('it')+'|'+player.toLocaleLowerCase('it');
          if(seen.has(key))throw new Error('Riga '+(i+1)+': '+player+' è ripetuto nella squadra '+team+'.');
          seen.add(key);clean.push({team,player,role,price:rawPrice,loanTo});
        }
        if(!clean.length)throw new Error('Non ci sono giocatori validi da importare.');
        await client.query(`INSERT INTO fantahub.roster_changes(league_id,team_id,roster_entry_id,player_name,action,before_data,after_data,changed_by)
          SELECT $1,t.id,re.id,re.player_name,'delete',jsonb_build_object('role',re.role,'purchase_price',re.purchase_price),NULL,$2
          FROM fantahub.roster_entries re JOIN fantahub.teams t ON t.id=re.team_id WHERE t.league_id=$1`,[leagueId,user.id]);
        await client.query('DELETE FROM fantahub.roster_entries re USING fantahub.teams t WHERE re.team_id=t.id AND t.league_id=$1',[leagueId]);
        const ensureTeamId=async name=>{const tr=await client.query('INSERT INTO fantahub.teams(league_id,name) VALUES($1,$2) ON CONFLICT(league_id,name) DO UPDATE SET name=EXCLUDED.name RETURNING id',[leagueId,name]);return tr.rows[0].id;};
        for(const row of clean){
          const teamId=await ensureTeamId(row.team),loanToTeamId=row.loanTo?await ensureTeamId(row.loanTo):null;
          if(loanToTeamId===teamId)throw new Error(row.player+' non può essere in prestito alla stessa squadra proprietaria.');
          const inserted=await client.query('INSERT INTO fantahub.roster_entries(team_id,player_name,role,purchase_price,loan_to_team_id) VALUES($1,$2,$3,$4,$5) RETURNING id,player_name,role,purchase_price,loan_to_team_id',[teamId,row.player,row.role,row.price,loanToTeamId]);
          await client.query("INSERT INTO fantahub.roster_changes(league_id,team_id,roster_entry_id,player_name,action,before_data,after_data,changed_by) VALUES($1,$2,$3,$4,'add',NULL,$5::jsonb,$6)",[leagueId,teamId,inserted.rows[0].id,row.player,JSON.stringify(inserted.rows[0]),user.id]);
          saved++;
        }
      } else if(kind==='standings'){
        const clean=rows.map(r=>({team:String(r.team||'').trim(),position:Number(r.position),points:Number(r.points??0),fantasyPoints:Number(r.fantasyPoints??0),gamesPlayed:Number(r.gamesPlayed??0),wins:Number(r.wins??0),draws:Number(r.draws??0),losses:Number(r.losses??0),goalsFor:Number(r.goalsFor??0),goalsAgainst:Number(r.goalsAgainst??0),goalDifference:Number(r.goalDifference??0)})).filter(r=>r.team&&Number.isInteger(r.position)&&r.position>0&&Number.isFinite(r.points)&&r.points>=0&&Number.isFinite(r.fantasyPoints)&&r.fantasyPoints>=0&&[r.gamesPlayed,r.wins,r.draws,r.losses,r.goalsFor,r.goalsAgainst].every(v=>Number.isInteger(v)&&v>=0)&&Number.isInteger(r.goalDifference));
        if(!clean.length)throw new Error('Classifica non riconosciuta: servono squadra, posizione e punti.');
        const snap=await client.query('INSERT INTO fantahub.standings_snapshots(league_id) VALUES($1) RETURNING id',[leagueId]);
        for(const row of clean){
          const tr=await client.query('INSERT INTO fantahub.teams(league_id,name) VALUES($1,$2) ON CONFLICT(league_id,name) DO UPDATE SET name=EXCLUDED.name RETURNING id',[leagueId,row.team]);
          await client.query('INSERT INTO fantahub.standings_rows(snapshot_id,team_id,position,points,fantasy_points,games_played,wins,draws,losses,goals_for,goals_against,goal_difference) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',[snap.rows[0].id,tr.rows[0].id,row.position,row.points,row.fantasyPoints,row.gamesPlayed,row.wins,row.draws,row.losses,row.goalsFor,row.goalsAgainst,row.goalDifference]);
          saved++;
        }
      } else {
        for(const row of rows){
          const matchday=Number(row.matchday),home=String(row.home||'').trim(),away=String(row.away||'').trim();
          if(!Number.isInteger(matchday)||matchday<1||!home||!away||home.toLowerCase()===away.toLowerCase())continue;
          const h=await client.query('INSERT INTO fantahub.teams(league_id,name) VALUES($1,$2) ON CONFLICT(league_id,name) DO UPDATE SET name=EXCLUDED.name RETURNING id',[leagueId,home]);
          const a=await client.query('INSERT INTO fantahub.teams(league_id,name) VALUES($1,$2) ON CONFLICT(league_id,name) DO UPDATE SET name=EXCLUDED.name RETURNING id',[leagueId,away]);
          const md=await client.query('INSERT INTO fantahub.matchdays(league_id,number) VALUES($1,$2) ON CONFLICT(league_id,number) DO UPDATE SET number=EXCLUDED.number RETURNING id',[leagueId,matchday]);
          const hs=row.homeScore===''||row.homeScore==null?null:Number(row.homeScore),as=row.awayScore===''||row.awayScore==null?null:Number(row.awayScore);
          if(kind==='results'&&(hs===null||as===null))continue;
          const played=kind==='results'||(hs!==null&&as!==null);
          if((hs!==null&&!Number.isFinite(hs))||(as!==null&&!Number.isFinite(as)))continue;
          await client.query(`INSERT INTO fantahub.matches(matchday_id,home_team_id,away_team_id,home_score,away_score,played)
            VALUES($1,$2,$3,$4,$5,$6)
            ON CONFLICT(matchday_id,home_team_id,away_team_id) DO UPDATE SET
            home_score=COALESCE(EXCLUDED.home_score,matches.home_score),
            away_score=COALESCE(EXCLUDED.away_score,matches.away_score),
            played=matches.played OR EXCLUDED.played`,[md.rows[0].id,h.rows[0].id,a.rows[0].id,hs,as,played]);
          saved++;
        }
        if(!saved)throw new Error('Non ho trovato partite valide. Servono giornata, squadra casa e squadra ospite.');
      }
      await client.query('INSERT INTO fantahub.imports(league_id,user_id,kind,status,row_count) VALUES($1,$2,$3,\'completed\',$4)',[leagueId,user.id,kind,saved]);
      await client.query('COMMIT');
      return send(res,200,{ok:true,saved,excludedZero});
    }catch(e){await client.query('ROLLBACK');return send(res,400,{error:e.message||'Importazione non riuscita.'});}
    finally{client.release();}
  }
  // Importazione multi-file: una sola transazione PostgreSQL per l'intero pacchetto.
  const importBatch=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/import\/batch$/i);
  if(importBatch&&req.method==='POST'){
    const leagueId=importBatch[1],items=body.imports;
    const member=await pool.query("SELECT role FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2",[leagueId,user.id]);
    if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
    if(!['owner','admin'].includes(member.rows[0].role))return send(res,403,{error:'Solo il proprietario o un amministratore può importare dati.'});
    if(!Array.isArray(items)||items.length<1||items.length>5)return send(res,400,{error:'Seleziona da 1 a 5 file, uno per categoria.'});
    const kinds=items.map(x=>String(x?.kind||''));
    if(new Set(kinds).size!==kinds.length||kinds.some(k=>!['rosters','standings','calendar','results','listone'].includes(k)))return send(res,400,{error:'Categorie duplicate o non riconosciute.'});
    for(const item of items)if(!Array.isArray(item.rows)||item.rows.length<1||item.rows.length>1000)return send(res,400,{error:'Ogni file deve contenere da 1 a 1.000 righe.'});
    const client=await pool.connect(),summary=[];
    try{
      await client.query('BEGIN');
      for(const item of items){
        const {kind,rows}=item;let saved=0;
        if(kind==='listone'){
          const league=await client.query('SELECT season FROM fantahub.leagues WHERE id=$1',[leagueId]);
          if(!league.rowCount)throw new Error('Lega non trovata.');
          const clean=[],seen=new Set();
          for(let i=0;i<rows.length;i++){
            const row=rows[i]||{},player=String(row.player||'').trim(),role=String(row.role||'').trim().toUpperCase(),club=String(row.club||'').trim();
            const quotation=row.quotation===''||row.quotation==null?null:Number(row.quotation),fvm=row.fvm===''||row.fvm==null?null:Number(row.fvm);
            if(!player||player.length>100||!['P','D','C','A'].includes(role)||club.length>80||[quotation,fvm].some(v=>v!==null&&(!Number.isFinite(v)||v<0||v>10000)))throw new Error('Listone, riga '+(i+1)+': controlla nome, ruolo, squadra e quotazioni.');
            const key=player.toLocaleLowerCase('it');if(seen.has(key))continue;seen.add(key);clean.push({player,role,club,quotation,fvm});
          }
          if(!clean.length)throw new Error('Il CSV del listone non contiene giocatori riconoscibili.');
          const season=String(league.rows[0].season||'');
          await client.query('DELETE FROM fantahub.player_catalog WHERE league_id=$1 AND season=$2',[leagueId,season]);
          for(const row of clean){
            await client.query(`INSERT INTO fantahub.player_catalog(league_id,season,player_name,role,club,quotation,fvm)
              VALUES($1,$2,$3,$4,$5,$6,$7)
              ON CONFLICT(league_id,season,player_name) DO UPDATE SET role=EXCLUDED.role,club=EXCLUDED.club,quotation=EXCLUDED.quotation,fvm=EXCLUDED.fvm,updated_at=now()`,
              [leagueId,season,row.player,row.role,row.club,row.quotation,row.fvm]);saved++;
          }
          await client.query(`UPDATE fantahub.roster_entries re SET role=pc.role FROM fantahub.player_catalog pc
            WHERE pc.league_id=$1 AND pc.season=$2 AND lower(trim(pc.player_name))=lower(trim(re.player_name))
              AND EXISTS(SELECT 1 FROM fantahub.teams t WHERE t.id=re.team_id AND t.league_id=$1)`,[leagueId,season]);
        }else if(kind==='rosters'){
          const clean=[],seen=new Set();
          for(let i=0;i<rows.length;i++){
            const row=rows[i]||{},team=String(row.team||'').trim(),player=String(row.player||'').trim(),role=String(row.role||'').trim().toUpperCase(),loanTo=String(row.loanTo??row.loan_to??'').trim();
            if(!team&&!player&&!role&&(row.price===''||row.price==null))continue;
            if(!team||!player||team.length>80||player.length>100||loanTo.length>80||!['P','D','C','A'].includes(role)||player.toLowerCase()==='totale')throw new Error('Rose, riga '+(i+1)+': squadra, calciatore, ruolo o prestito non valido.');
            if(loanTo&&loanTo.toLocaleLowerCase('it')===team.toLocaleLowerCase('it'))throw new Error('Rose, riga '+(i+1)+': un calciatore non può essere in prestito alla propria squadra.');
            const price=row.price===''||row.price==null?null:Number(row.price);
            if(price!==null&&(!Number.isInteger(price)||price<0||price>100000))throw new Error('Rose, riga '+(i+1)+': il prezzo deve essere un numero intero tra 0 e 100.000.');
            const key=team.toLocaleLowerCase('it')+'|'+player.toLocaleLowerCase('it');
            if(seen.has(key))throw new Error('Rose, riga '+(i+1)+': '+player+' è duplicato nella squadra '+team+'.');
            seen.add(key);clean.push({team,player,role,price,loanTo});
          }
          if(!clean.length)throw new Error('Il file rose non contiene calciatori validi.');
          await client.query(`INSERT INTO fantahub.roster_changes(league_id,team_id,roster_entry_id,player_name,action,before_data,after_data,changed_by)
            SELECT $1,t.id,re.id,re.player_name,'delete',jsonb_build_object('role',re.role,'purchase_price',re.purchase_price),NULL,$2
            FROM fantahub.roster_entries re JOIN fantahub.teams t ON t.id=re.team_id WHERE t.league_id=$1`,[leagueId,user.id]);
          await client.query('DELETE FROM fantahub.roster_entries re USING fantahub.teams t WHERE re.team_id=t.id AND t.league_id=$1',[leagueId]);
          const ensureTeamId=async name=>{const tr=await client.query('INSERT INTO fantahub.teams(league_id,name) VALUES($1,$2) ON CONFLICT(league_id,name) DO UPDATE SET name=EXCLUDED.name RETURNING id',[leagueId,name]);return tr.rows[0].id;};
          for(const row of clean){
            const teamId=await ensureTeamId(row.team),loanToTeamId=row.loanTo?await ensureTeamId(row.loanTo):null;
            if(loanToTeamId===teamId)throw new Error(row.player+' non può essere in prestito alla stessa squadra proprietaria.');
            const added=await client.query('INSERT INTO fantahub.roster_entries(team_id,player_name,role,purchase_price,loan_to_team_id) VALUES($1,$2,$3,$4,$5) RETURNING id,player_name,role,purchase_price,loan_to_team_id',[teamId,row.player,row.role,row.price,loanToTeamId]);
            await client.query("INSERT INTO fantahub.roster_changes(league_id,team_id,roster_entry_id,player_name,action,before_data,after_data,changed_by) VALUES($1,$2,$3,$4,'add',NULL,$5::jsonb,$6)",[leagueId,teamId,added.rows[0].id,row.player,JSON.stringify(added.rows[0]),user.id]);
            saved++;
          }
        }else if(kind==='standings'){
          const clean=[],seen=new Set();
          for(let i=0;i<rows.length;i++){
            const r=rows[i]||{},team=String(r.team||'').trim(),position=Number(r.position),points=Number(r.points??0),fantasy=Number(r.fantasyPoints??0),games=Number(r.gamesPlayed??0),wins=Number(r.wins??0),draws=Number(r.draws??0),losses=Number(r.losses??0),gf=Number(r.goalsFor??0),ga=Number(r.goalsAgainst??0),gd=Number(r.goalDifference??(gf-ga));
            if(!team||team.length>80||!Number.isInteger(position)||position<1||!Number.isFinite(points)||points<0||!Number.isFinite(fantasy)||fantasy<0||![games,wins,draws,losses,gf,ga,gd].every(Number.isInteger)||[games,wins,draws,losses,gf,ga].some(v=>v<0))throw new Error('Classifica, riga '+(i+1)+': dati non validi.');
            if(seen.has(team.toLocaleLowerCase('it'))||clean.some(x=>x.position===position))throw new Error('Classifica: squadra o posizione duplicata ('+team+').');
            seen.add(team.toLocaleLowerCase('it'));clean.push({team,position,points,fantasy,games,wins,draws,losses,gf,ga,gd});
          }
          const snap=await client.query('INSERT INTO fantahub.standings_snapshots(league_id) VALUES($1) RETURNING id',[leagueId]);
          for(const row of clean){const tr=await client.query('INSERT INTO fantahub.teams(league_id,name) VALUES($1,$2) ON CONFLICT(league_id,name) DO UPDATE SET name=EXCLUDED.name RETURNING id',[leagueId,row.team]);await client.query('INSERT INTO fantahub.standings_rows(snapshot_id,team_id,position,points,fantasy_points,games_played,wins,draws,losses,goals_for,goals_against,goal_difference) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',[snap.rows[0].id,tr.rows[0].id,row.position,row.points,row.fantasy,row.games,row.wins,row.draws,row.losses,row.gf,row.ga,row.gd]);saved++;}
        }else{
          for(let i=0;i<rows.length;i++){
            const row=rows[i]||{},matchday=Number(row.matchday),home=String(row.home||'').trim(),away=String(row.away||'').trim();
            if(!Number.isInteger(matchday)||matchday<1||matchday>60||!home||!away||home.length>80||away.length>80||home.toLocaleLowerCase('it')===away.toLocaleLowerCase('it'))throw new Error((kind==='calendar'?'Calendario':'Risultati')+', riga '+(i+1)+': giornata o squadre non valide.');
            const hs=row.homeScore===''||row.homeScore==null?null:Number(row.homeScore),as=row.awayScore===''||row.awayScore==null?null:Number(row.awayScore);
            if((hs===null)!==(as===null)||(hs!==null&&(!Number.isFinite(hs)||!Number.isFinite(as)||hs<0||as<0))||(kind==='results'&&hs===null))throw new Error((kind==='results'?'Risultati':'Calendario')+', riga '+(i+1)+': punteggi non validi o incompleti.');
            const h=await client.query('INSERT INTO fantahub.teams(league_id,name) VALUES($1,$2) ON CONFLICT(league_id,name) DO UPDATE SET name=EXCLUDED.name RETURNING id',[leagueId,home]),a=await client.query('INSERT INTO fantahub.teams(league_id,name) VALUES($1,$2) ON CONFLICT(league_id,name) DO UPDATE SET name=EXCLUDED.name RETURNING id',[leagueId,away]),md=await client.query('INSERT INTO fantahub.matchdays(league_id,number) VALUES($1,$2) ON CONFLICT(league_id,number) DO UPDATE SET number=EXCLUDED.number RETURNING id',[leagueId,matchday]);
            await client.query(`INSERT INTO fantahub.matches(matchday_id,home_team_id,away_team_id,home_score,away_score,played) VALUES($1,$2,$3,$4,$5,$6)
              ON CONFLICT(matchday_id,home_team_id,away_team_id) DO UPDATE SET home_score=COALESCE(EXCLUDED.home_score,matches.home_score),away_score=COALESCE(EXCLUDED.away_score,matches.away_score),played=matches.played OR EXCLUDED.played`,[md.rows[0].id,h.rows[0].id,a.rows[0].id,hs,as,hs!==null]);saved++;
          }
        }
        if(!saved)throw new Error('Il file '+kind+' non contiene righe valide.');
        await client.query('INSERT INTO fantahub.imports(league_id,user_id,kind,status,row_count) VALUES($1,$2,$3,\'completed\',$4)',[leagueId,user.id,kind,saved]);
        summary.push({kind,saved});
      }
      await client.query('COMMIT');return send(res,200,{ok:true,atomic:true,imports:summary,totalSaved:summary.reduce((n,x)=>n+x.saved,0)});
    }catch(e){await client.query('ROLLBACK');return send(res,400,{error:(e.message||'Importazione non riuscita.')+' Nessun file del pacchetto è stato applicato.'});}
    finally{client.release();}
  }
  // Modifica manuale delle rose: lettura per tutti i membri, scrittura solo per owner/admin.
  const rosterEditMatch=url.pathname.match(/^\/api\/teams\/([0-9a-f-]+)\/roster(?:\/([0-9a-f-]+))?$/i);
  if(rosterEditMatch){
    const teamId=rosterEditMatch[1],entryId=rosterEditMatch[2]||null;
    const access=await pool.query("SELECT t.league_id,lm.role FROM fantahub.teams t JOIN fantahub.league_members lm ON lm.league_id=t.league_id WHERE t.id=$1 AND lm.user_id=$2",[teamId,user.id]);
    if(!access.rowCount)return send(res,404,{error:'Squadra non trovata.'});
    const leagueId=access.rows[0].league_id,admin=['owner','admin'].includes(access.rows[0].role);
    if(req.method==='GET'){
      const r=await pool.query("SELECT re.id,re.player_name,re.role,re.purchase_price,re.loan_to_team_id,lt.name AS loan_to_team_name FROM fantahub.roster_entries re LEFT JOIN fantahub.teams lt ON lt.id=re.loan_to_team_id WHERE re.team_id=$1 ORDER BY CASE re.role WHEN 'P' THEN 1 WHEN 'D' THEN 2 WHEN 'C' THEN 3 ELSE 4 END,re.player_name",[teamId]);
      return send(res,200,{players:r.rows});
    }
    if(!admin)return send(res,403,{error:'Solo il proprietario o un amministratore può modificare le rose.'});
    if(req.method==='POST'||req.method==='PUT'){
      const player=String(body.player||body.player_name||'').trim(),role=String(body.role||'').toUpperCase(),price=Number(body.price??body.purchase_price),photoUrl=body.photoUrl===undefined?null:String(body.photoUrl||'').trim();
      const hasLoanFrom=Object.prototype.hasOwnProperty.call(body,'loanFromTeamId');
      const loanFromTeamId=hasLoanFrom?(body.loanFromTeamId||null):null;
      const rosterTeamId=String(body.rosterTeamId||teamId);
      const loanToTeamId=body.loanToTeamId===undefined?(body.loan_to_team_id||null):(body.loanToTeamId||null);
      if(!player||player.length>100||!['P','D','C','A'].includes(role)||!Number.isInteger(price)||price<0||price>100000||loanToTeamId===teamId)return send(res,400,{error:'Inserisci nome, ruolo e prezzo validi e una squadra di prestito diversa dalla proprietaria.'});
      if(photoUrl!==null&&photoUrl!==''&&(!/^https:\/\//i.test(photoUrl)||photoUrl.length>1000))return send(res,400,{error:'L’immagine deve avere un indirizzo HTTPS valido.'});
      if(loanToTeamId){const target=await pool.query('SELECT id FROM fantahub.teams WHERE id=$1 AND league_id=$2',[loanToTeamId,leagueId]);if(!target.rowCount)return send(res,400,{error:'La squadra che riceve il prestito non appartiene a questa lega.'});}
      const client=await pool.connect();
      try{
        await client.query('BEGIN');
        let r;
        if(req.method==='POST'){
          r=await client.query("INSERT INTO fantahub.roster_entries(team_id,player_name,role,purchase_price,loan_to_team_id,photo_url) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,player_name,role,purchase_price,loan_to_team_id,photo_url",[teamId,player,role,price,loanToTeamId,photoUrl||null]);
          await client.query("INSERT INTO fantahub.roster_changes(league_id,team_id,roster_entry_id,player_name,action,before_data,after_data,changed_by) VALUES($1,$2,$3,$4,'add',NULL,$5::jsonb,$6)",[leagueId,teamId,r.rows[0].id,player,JSON.stringify(r.rows[0]),user.id]);
          await client.query('COMMIT');return send(res,201,{player:r.rows[0]});
        }
        if(!entryId){await client.query('ROLLBACK');return send(res,400,{error:'Giocatore da modificare non specificato.'});}
        const old=await client.query("SELECT id,team_id,player_name,role,purchase_price,loan_to_team_id FROM fantahub.roster_entries WHERE id=$1 AND team_id=$2 FOR UPDATE",[entryId,teamId]);
        if(!old.rowCount){await client.query('ROLLBACK');return send(res,404,{error:'Giocatore non trovato.'});}
        if(req.method==='PUT'){
          let effectiveOwner=teamId,effectiveLoanTo;
          if(hasLoanFrom){
            effectiveOwner=loanFromTeamId||rosterTeamId;
            effectiveLoanTo=loanFromTeamId?rosterTeamId:null;
            if(effectiveOwner===effectiveLoanTo){await client.query('ROLLBACK');return send(res,400,{error:'La squadra proprietaria e quella che riceve il prestito devono essere diverse.'});}
            const validTeams=await client.query('SELECT id FROM fantahub.teams WHERE id=ANY($1::uuid[]) AND league_id=$2',[effectiveLoanTo?[effectiveOwner,effectiveLoanTo]:[effectiveOwner],leagueId]);
            const expectedCount=effectiveLoanTo?2:1;
            if(validTeams.rowCount!==expectedCount){await client.query('ROLLBACK');return send(res,400,{error:'La squadra selezionata non appartiene a questa lega.'});}
          }else{
            effectiveLoanTo=body.loanToTeamId===undefined?old.rows[0].loan_to_team_id:loanToTeamId;
            if(effectiveLoanTo===teamId){await client.query('ROLLBACK');return send(res,400,{error:'La squadra in prestito deve essere diversa dalla squadra proprietaria.'});}
            if(effectiveLoanTo){const target=await client.query('SELECT id FROM fantahub.teams WHERE id=$1 AND league_id=$2',[effectiveLoanTo,leagueId]);if(!target.rowCount){await client.query('ROLLBACK');return send(res,400,{error:'La squadra che riceve il prestito non appartiene a questa lega.'});}}
          }
          const duplicate=await client.query("SELECT id,team_id,player_name,role,purchase_price,loan_to_team_id FROM fantahub.roster_entries WHERE team_id=$1 AND lower(player_name)=lower($2) AND id<>$3 FOR UPDATE",[effectiveOwner,player,entryId]);
          if(duplicate.rowCount){
            const canonical=duplicate.rows[0];
            r=await client.query("UPDATE fantahub.roster_entries SET player_name=$1,role=$2,purchase_price=$3,loan_to_team_id=$4,photo_url=COALESCE($6,photo_url),photo_credit=CASE WHEN $6 IS NOT NULL THEN NULL ELSE photo_credit END,photo_license=CASE WHEN $6 IS NOT NULL THEN NULL ELSE photo_license END,photo_source_url=CASE WHEN $6 IS NOT NULL THEN NULL ELSE photo_source_url END,photo_checked_at=CASE WHEN $6 IS NOT NULL THEN NULL ELSE photo_checked_at END WHERE id=$5 RETURNING id,team_id,player_name,role,purchase_price,loan_to_team_id,photo_url",[player,role,price,effectiveLoanTo,canonical.id,photoUrl]);
            await client.query("DELETE FROM fantahub.roster_entries WHERE id=$1 AND team_id=$2",[entryId,teamId]);
            await client.query("INSERT INTO fantahub.roster_changes(league_id,team_id,roster_entry_id,player_name,action,before_data,after_data,changed_by) VALUES($1,$2,$3,$4,'update',$5::jsonb,$6::jsonb,$7)",[leagueId,effectiveOwner,canonical.id,player,JSON.stringify(canonical),JSON.stringify(r.rows[0]),user.id]);
            await client.query("INSERT INTO fantahub.roster_changes(league_id,team_id,roster_entry_id,player_name,action,before_data,after_data,changed_by) VALUES($1,$2,$3,$4,'delete',$5::jsonb,NULL,$6)",[leagueId,teamId,entryId,old.rows[0].player_name,JSON.stringify(old.rows[0]),user.id]);
          }else{
            r=await client.query("UPDATE fantahub.roster_entries SET team_id=$1,player_name=$2,role=$3,purchase_price=$4,loan_to_team_id=$5,photo_url=COALESCE($8,photo_url),photo_credit=CASE WHEN $8 IS NOT NULL THEN NULL ELSE photo_credit END,photo_license=CASE WHEN $8 IS NOT NULL THEN NULL ELSE photo_license END,photo_source_url=CASE WHEN $8 IS NOT NULL THEN NULL ELSE photo_source_url END,photo_checked_at=CASE WHEN $8 IS NOT NULL THEN NULL ELSE photo_checked_at END WHERE id=$6 AND team_id=$7 RETURNING id,team_id,player_name,role,purchase_price,loan_to_team_id,photo_url",[effectiveOwner,player,role,price,effectiveLoanTo,entryId,teamId,photoUrl]);
            await client.query("INSERT INTO fantahub.roster_changes(league_id,team_id,roster_entry_id,player_name,action,before_data,after_data,changed_by) VALUES($1,$2,$3,$4,'update',$5::jsonb,$6::jsonb,$7)",[leagueId,teamId,entryId,player,JSON.stringify(old.rows[0]),JSON.stringify(r.rows[0]),user.id]);
          }
          await client.query('COMMIT');return send(res,200,{player:r.rows[0],mergedDuplicate:duplicate.rowCount>0});
        }
        if(req.method==='DELETE'){
          await client.query('DELETE FROM fantahub.roster_entries WHERE id=$1 AND team_id=$2',[entryId,teamId]);
          await client.query("INSERT INTO fantahub.roster_changes(league_id,team_id,roster_entry_id,player_name,action,before_data,after_data,changed_by) VALUES($1,$2,$3,$4,'delete',$5::jsonb,NULL,$6)",[leagueId,teamId,entryId,old.rows[0].player_name,JSON.stringify(old.rows[0]),user.id]);
          await client.query('COMMIT');return send(res,200,{ok:true});
        }
        await client.query('ROLLBACK');
      }catch(e){await client.query('ROLLBACK');if(e.code==='23505')return send(res,409,{error:'Questo giocatore è già presente nella rosa.'});throw e;}
      finally{client.release();}
    }
  }
  const teamEditMatch=url.pathname.match(/^\/api\/teams\/([0-9a-f-]+)$/i);
  if(teamEditMatch&&req.method==='PATCH'){
    const teamId=teamEditMatch[1],name=body.name===undefined?null:String(body.name).trim(),badge=body.badgeEmoji===undefined?null:String(body.badgeEmoji).trim(),primary=body.primaryColor===undefined?null:String(body.primaryColor).trim().toLowerCase(),secondary=body.secondaryColor===undefined?null:String(body.secondaryColor).trim().toLowerCase(),pattern=body.kitPattern===undefined?null:String(body.kitPattern).trim().toLowerCase();
    if(name!==null&&(name.length<2||name.length>80))return send(res,400,{error:'Nome squadra non valido.'});
    if(badge!==null&&([...badge].length<1||[...badge].length>4))return send(res,400,{error:'Scegli un simbolo o una emoji breve.'});
    if(primary!==null&&!/^#[0-9a-f]{6}$/.test(primary)||secondary!==null&&!/^#[0-9a-f]{6}$/.test(secondary))return send(res,400,{error:'I colori devono essere codici esadecimali nel formato #RRGGBB.'});
    if(pattern!==null&&!['solid','vertical','horizontal','diagonal'].includes(pattern))return send(res,400,{error:'Motivo maglia non valido.'});
    const r=await pool.query("UPDATE fantahub.teams t SET name=COALESCE($1,t.name),badge_emoji=COALESCE($2,t.badge_emoji),primary_color=COALESCE($3,t.primary_color),secondary_color=COALESCE($4,t.secondary_color),kit_pattern=COALESCE($5,t.kit_pattern) FROM fantahub.league_members lm WHERE t.id=$6 AND lm.league_id=t.league_id AND lm.user_id=$7 AND lm.role IN ('owner','admin') RETURNING t.id,t.name,t.league_id,t.badge_emoji,t.primary_color,t.secondary_color,t.kit_pattern",[name,badge,primary,secondary,pattern,teamId,user.id]);
    if(!r.rowCount)return send(res,404,{error:'Squadra non trovata o permessi insufficienti.'});
    return send(res,200,{team:r.rows[0]});
  }
  const matchCreate=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/matches$/i);
  if(matchCreate&&req.method==='POST'){
    const leagueId=matchCreate[1],matchday=Number(body.matchday),home=String(body.homeTeamId||''),away=String(body.awayTeamId||'');
    const admin=await pool.query("SELECT 1 FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2 AND role IN ('owner','admin')",[leagueId,user.id]);
    if(!admin.rowCount)return send(res,403,{error:'Solo il proprietario o un amministratore può modificare il calendario.'});
    if(!Number.isInteger(matchday)||matchday<1||matchday>60||!home||!away||home===away)return send(res,400,{error:'Giornata o squadre non valide.'});
    const teams=await pool.query('SELECT id FROM fantahub.teams WHERE league_id=$1 AND id=ANY($2::uuid[])',[leagueId,[home,away]]);
    if(teams.rowCount!==2)return send(res,400,{error:'Le due squadre devono appartenere alla lega.'});
    const md=await pool.query('INSERT INTO fantahub.matchdays(league_id,number) VALUES($1,$2) ON CONFLICT(league_id,number) DO UPDATE SET number=EXCLUDED.number RETURNING id',[leagueId,matchday]);
    const hs=body.homeScore===''||body.homeScore==null?null:Number(body.homeScore),as=body.awayScore===''||body.awayScore==null?null:Number(body.awayScore);
    if((hs!==null&&(!Number.isFinite(hs)||hs<0))||(as!==null&&(!Number.isFinite(as)||as<0))||(hs===null)!==(as===null))return send(res,400,{error:'Inserisci entrambi i punteggi oppure lascia entrambi vuoti.'});
    try{
      const r=await pool.query('INSERT INTO fantahub.matches(matchday_id,home_team_id,away_team_id,home_score,away_score,played) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',[md.rows[0].id,home,away,hs,as,hs!==null]);
      return send(res,201,{ok:true,id:r.rows[0].id});
    }catch(e){if(e.code==='23505')return send(res,409,{error:'Questa partita è già presente nella giornata.'});throw e;}
  }
  const matchEdit=url.pathname.match(/^\/api\/matches\/([0-9a-f-]+)$/i);
  if(matchEdit&&(req.method==='PATCH'||req.method==='DELETE')){
    const matchId=matchEdit[1];
    const access=await pool.query("SELECT md.league_id FROM fantahub.matches m JOIN fantahub.matchdays md ON md.id=m.matchday_id JOIN fantahub.league_members lm ON lm.league_id=md.league_id WHERE m.id=$1 AND lm.user_id=$2 AND lm.role IN ('owner','admin')",[matchId,user.id]);
    if(!access.rowCount)return send(res,404,{error:'Partita non trovata o permessi insufficienti.'});
    if(req.method==='DELETE'){await pool.query('DELETE FROM fantahub.matches WHERE id=$1',[matchId]);return send(res,200,{ok:true});}
    const leagueId=access.rows[0].league_id;
    const hs=body.homeScore===''||body.homeScore==null?null:Number(body.homeScore),as=body.awayScore===''||body.awayScore==null?null:Number(body.awayScore);
    if((hs!==null&&(!Number.isFinite(hs)||hs<0))||(as!==null&&(!Number.isFinite(as)||as<0))||(hs===null)!==(as===null))return send(res,400,{error:'Inserisci entrambi i punteggi oppure lascia entrambi vuoti.'});
    const current=await pool.query('SELECT home_team_id,away_team_id,matchday_id FROM fantahub.matches WHERE id=$1',[matchId]);
    const home=String(body.homeTeamId||current.rows[0].home_team_id),away=String(body.awayTeamId||current.rows[0].away_team_id);
    if(home===away)return send(res,400,{error:'Una squadra non può affrontare se stessa.'});
    const teams=await pool.query('SELECT id FROM fantahub.teams WHERE league_id=$1 AND id=ANY($2::uuid[])',[leagueId,[home,away]]);
    if(teams.rowCount!==2)return send(res,400,{error:'Le squadre selezionate devono appartenere alla lega.'});
    let matchdayId=current.rows[0].matchday_id;
    if(body.matchday!==undefined){
      const n=Number(body.matchday);
      if(!Number.isInteger(n)||n<1||n>60)return send(res,400,{error:'Numero giornata non valido.'});
      const md=await pool.query('INSERT INTO fantahub.matchdays(league_id,number) VALUES($1,$2) ON CONFLICT(league_id,number) DO UPDATE SET number=EXCLUDED.number RETURNING id',[leagueId,n]);
      matchdayId=md.rows[0].id;
    }
    try{
      await pool.query('UPDATE fantahub.matches SET matchday_id=$1,home_team_id=$2,away_team_id=$3,home_score=$4,away_score=$5,played=$6 WHERE id=$7',[matchdayId,home,away,hs,as,hs!==null,matchId]);
      return send(res,200,{ok:true});
    }catch(e){if(e.code==='23505')return send(res,409,{error:'Questa partita esiste già nella giornata selezionata.'});throw e;}
  }
  const standingsEdit=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/standings$/i);
  if(standingsEdit&&req.method==='PUT'){
    const leagueId=standingsEdit[1],rows=body.rows;
    const admin=await pool.query("SELECT 1 FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2 AND role IN ('owner','admin')",[leagueId,user.id]);
    if(!admin.rowCount)return send(res,403,{error:'Solo il proprietario o un amministratore può modificare la classifica.'});
    if(!Array.isArray(rows)||!rows.length||rows.length>100)return send(res,400,{error:'Inserisci almeno una squadra in classifica.'});
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      const snap=await client.query('INSERT INTO fantahub.standings_snapshots(league_id) VALUES($1) RETURNING id',[leagueId]);
      let saved=0;
      for(const row of rows){
        const teamId=String(row.teamId||''),position=Number(row.position),points=Number(row.points),fantasy=Number(row.fantasyPoints??0),games=Number(row.gamesPlayed??0),wins=Number(row.wins??0),draws=Number(row.draws??0),losses=Number(row.losses??0),gf=Number(row.goalsFor??0),ga=Number(row.goalsAgainst??0),gd=Number(row.goalDifference??(gf-ga));
        if(!Number.isInteger(position)||position<1||!Number.isFinite(points)||points<0||!Number.isFinite(fantasy)||fantasy<0||![games,wins,draws,losses,gf,ga,gd].every(Number.isInteger)||[games,wins,draws,losses,gf,ga].some(v=>v<0))continue;
        const t=await client.query('SELECT id FROM fantahub.teams WHERE id=$1 AND league_id=$2',[teamId,leagueId]);
        if(!t.rowCount)continue;
        await client.query('INSERT INTO fantahub.standings_rows(snapshot_id,team_id,position,points,fantasy_points,games_played,wins,draws,losses,goals_for,goals_against,goal_difference) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',[snap.rows[0].id,teamId,position,points,fantasy,games,wins,draws,losses,gf,ga,gd]);
        saved++;
      }
      if(!saved)throw new Error('Nessuna riga di classifica valida.');
      await client.query('COMMIT');return send(res,200,{ok:true,saved});
    }catch(e){await client.query('ROLLBACK');return send(res,400,{error:e.message||'Classifica non aggiornata.'});}
    finally{client.release();}
  }
  const photoSync=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/player-images\/sync$/i);
  if(photoSync&&req.method==='POST'){
    const leagueId=photoSync[1];
    const admin=await pool.query("SELECT 1 FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2 AND role IN ('owner','admin')",[leagueId,user.id]);
    if(!admin.rowCount)return send(res,403,{error:'Solo il proprietario o un amministratore può avviare la ricerca delle foto.'});
    const limit=Math.min(40,Math.max(1,Number(body.limit)||40));
    const selected=await pool.query(`SELECT re.id,re.player_name FROM fantahub.roster_entries re
      JOIN fantahub.teams t ON t.id=re.team_id
      WHERE t.league_id=$1 AND re.photo_url IS NULL AND (COALESCE(re.photo_attempts,0)<3 OR re.photo_checked_at<now()-interval '1 day')
      ORDER BY COALESCE(re.photo_attempts,0),re.photo_checked_at NULLS FIRST,re.player_name LIMIT $2`,[leagueId,limit]);
    let updated=0,notFound=0,failed=0;
    let cursor=0;
    const workers=Array.from({length:Math.min(4,selected.rows.length)},async()=>{
      while(cursor<selected.rows.length){
        const row=selected.rows[cursor++];
        try{
          const portrait=await findLicensedCommonsPortrait(row.player_name);
          if(portrait){
            const saved=await pool.query(`UPDATE fantahub.roster_entries re SET photo_url=$1,photo_credit=$2,photo_license=$3,photo_source_url=$4,photo_checked_at=now(),photo_attempts=photo_attempts+1
              FROM fantahub.teams t WHERE re.id=$5 AND re.team_id=t.id AND t.league_id=$6 AND re.photo_url IS NULL
              RETURNING re.id`,[portrait.photoUrl,portrait.photoCredit,portrait.photoLicense,portrait.photoSourceUrl,row.id,leagueId]);
            if(saved.rowCount)updated++;
          }else{
            await pool.query('UPDATE fantahub.roster_entries SET photo_checked_at=now(),photo_attempts=photo_attempts+1 WHERE id=$1 AND photo_url IS NULL',[row.id]);
            notFound++;
          }
        }catch(error){
          failed++;
          await pool.query('UPDATE fantahub.roster_entries SET photo_checked_at=now(),photo_attempts=photo_attempts+1 WHERE id=$1 AND photo_url IS NULL',[row.id]);
          console.warn('Commons portrait lookup failed for',row.player_name,error.message);
        }
      }
    });
    await Promise.all(workers);
    const remaining=await pool.query(`SELECT count(*)::int AS count FROM fantahub.roster_entries re
      JOIN fantahub.teams t ON t.id=re.team_id WHERE t.league_id=$1 AND re.photo_url IS NULL AND COALESCE(re.photo_attempts,0)<3`,[leagueId]);
    return send(res,200,{ok:true,checked:selected.rowCount,updated,notFound,failed,remaining:remaining.rows[0].count,
      message:'Ricerca completata. I giocatori senza foto possono essere riprovati fino a tre volte; le immagini vengono salvate solo con licenza libera verificata.'});
  }
  if(req.method==='GET'&&url.pathname==='/api/player-photo'){
    const raw=String(url.searchParams.get('url')||'');
    let target;
    try{target=new URL(raw);}catch{return send(res,400,{error:'Indirizzo immagine non valido.'});}
    if(target.protocol!=='https:'||target.hostname!=='upload.wikimedia.org'||target.username||target.password)return send(res,400,{error:'Sono ammesse solo immagini Wikimedia Commons verificate.'});
    try{
      let response=await fetch(target.href,{headers:{'User-Agent':'FantaHub/1.1 (player portrait proxy)','Accept':'image/avif,image/webp,image/png,image/jpeg'},signal:AbortSignal.timeout(10000),redirect:'manual'});
      if(response.status>=300&&response.status<400){
        const location=response.headers.get('location');
        if(!location)return send(res,502,{error:'Fonte immagine non disponibile.'});
        const redirected=new URL(location,target.href);
        if(redirected.protocol!=='https:'||redirected.hostname!=='upload.wikimedia.org')return send(res,502,{error:'Reindirizzamento immagine non autorizzato.'});
        response=await fetch(redirected.href,{headers:{'User-Agent':'FantaHub/1.1 (player portrait proxy)','Accept':'image/avif,image/webp,image/png,image/jpeg'},signal:AbortSignal.timeout(10000),redirect:'manual'});
      }
      const type=String(response.headers.get('content-type')||'').split(';')[0].toLowerCase();
      if(!response.ok||!['image/jpeg','image/png','image/webp','image/avif'].includes(type))return send(res,502,{error:'La fonte non ha restituito una fotografia valida.'});
      const bytes=Buffer.from(await response.arrayBuffer());
      if(!bytes.length||bytes.length>5*1024*1024)return send(res,502,{error:'Dimensione immagine non valida.'});
      res.writeHead(200,{...securityHeaders(),'content-type':type,'content-length':bytes.length,'cache-control':'public, max-age=86400, stale-while-revalidate=604800','x-content-type-options':'nosniff'});
      return res.end(bytes);
    }catch(error){return send(res,502,{error:'Immagine temporaneamente non disponibile.'});}
  }
  const availabilityNewsSync=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/player-availability\/news-sync$/i);
  if(availabilityNewsSync&&req.method==='POST'){
    const leagueId=availabilityNewsSync[1],teamId=String(url.searchParams.get('teamId')||'');
    const member=await pool.query('SELECT 1 FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
    if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
    const team=await pool.query('SELECT id FROM fantahub.teams WHERE league_id=$1 AND id=$2',[leagueId,teamId]);
    if(!team.rowCount)return send(res,400,{error:'Squadra non valida.'});
    const previous=await pool.query('SELECT checked_at,players_checked,signals_found FROM fantahub.player_news_syncs WHERE league_id=$1 AND team_id=$2',[leagueId,teamId]);
    if(previous.rowCount&&Date.now()-new Date(previous.rows[0].checked_at).getTime()<3*60*60*1000){
      return send(res,200,{ok:true,skipped:true,checked:previous.rows[0].players_checked,signals:previous.rows[0].signals_found,checkedAt:previous.rows[0].checked_at,nextCheckAfterHours:3});
    }
    const roster=await pool.query(`SELECT DISTINCT re.player_name,COALESCE(pc.club,'') AS club
      FROM fantahub.roster_entries re JOIN fantahub.teams t ON t.id=re.team_id
      LEFT JOIN fantahub.player_catalog pc ON pc.league_id=$1 AND pc.season=(SELECT season FROM fantahub.leagues WHERE id=$1)
        AND lower(trim(pc.player_name))=lower(trim(re.player_name))
      WHERE t.id=$2 AND re.player_name IS NOT NULL AND trim(re.player_name)<>'' ORDER BY re.player_name LIMIT 100`,[leagueId,teamId]);
    const checkedAt=new Date(),expiresAt=new Date(checkedAt.getTime()+36*60*60*1000);
    let cursor=0,signals=0;
    const worker=async()=>{
      while(cursor<roster.rows.length){
        const row=roster.rows[cursor++],name=String(row.player_name||'').trim(),tokens=normalizePlayerText(name).split(' ').filter(Boolean);
        if(!name||!tokens.length)continue;
        const club=String(row.club||'').trim();
        const playerQuery='"'+name.replace(/"/g,'')+'"'+(club?' "'+club.replace(/"/g,'')+'"':'');
        const terms='(infortunio OR infortunato OR convocati OR convocazione OR squalifica OR espulso OR indisponibile OR recuperato OR dubbio OR rientra OR "torna in gruppo" OR "salta la gara")';
        const feedUrl='https://news.google.com/rss/search?q='+encodeURIComponent(playerQuery+' '+terms+' when:14d')+'&hl=it&gl=IT&ceid=IT:it';
        try{
          const response=await fetch(feedUrl,{headers:{'User-Agent':'Mozilla/5.0 (compatible; FantaHubNews/1.0)','Accept':'application/rss+xml, application/xml, text/xml'},signal:AbortSignal.timeout(6500)});
          if(!response.ok)continue;
          const xml=await response.text(),items=parseNewsRss(xml).slice(0,12);
          const candidates=items.filter(item=>{
            const published=new Date(item.pubDate);
            const recent=Number.isNaN(published.getTime())||checkedAt-published<=10*24*60*60*1000;
            const title=normalizePlayerText(item.title),searchable=normalizePlayerText(item.title+' '+item.description),searchTokens=searchable.split(' ');
            const fullNameMatch=tokens.every(token=>searchTokens.includes(token));
            const clubTokens=normalizePlayerText(club).split(' ').filter(token=>token.length>2);
            const surnameAndClubMatch=!!clubTokens.length&&searchTokens.includes(tokens[tokens.length-1])&&clubTokens.every(token=>searchTokens.includes(token));
            const playerMention=tokens.length===1?searchTokens.includes(tokens[0]):(fullNameMatch||surnameAndClubMatch);
            return recent&&playerMention;
          }).map(item=>({...item,status:classifyPlayerNews(item.title)})).filter(item=>item.status);
          if(!candidates.length)continue;
          const priority={suspended:5,red_card:5,injured:4,doubtful:3,available:2};
          // The newest clear report wins. Severity is only a tie-breaker, so an old injury
          // headline cannot override a more recent official call-up or recovery report.
          candidates.sort((a,b)=>(new Date(b.pubDate).getTime()||0)-(new Date(a.pubDate).getTime()||0)||(priority[b.status]||0)-(priority[a.status]||0));
          const evidence=candidates[0],domain=(()=>{try{return new URL(evidence.link).hostname.replace(/^www\./,'');}catch{return 'Google News';}})();
          const publisher=String(evidence.source||domain).replace(/[<>]/g,'').slice(0,70);
          const source=('FantaHub News · '+publisher+' · '+evidence.link).slice(0,240);
          const reason=('Segnale rilevato in una notizia recente: '+evidence.title).slice(0,240);
          const saved=await pool.query(`INSERT INTO fantahub.player_availability(league_id,player_name,status,reason,source,checked_at,expires_at,updated_by)
            VALUES($1,$2,$3,$4,$5,$6,$7,NULL)
            ON CONFLICT(league_id,player_name) DO UPDATE SET status=EXCLUDED.status,reason=EXCLUDED.reason,source=EXCLUDED.source,checked_at=EXCLUDED.checked_at,expires_at=EXCLUDED.expires_at,updated_by=NULL
            WHERE fantahub.player_availability.updated_by IS NULL OR fantahub.player_availability.source LIKE 'FantaHub News%'`,[leagueId,name,evidence.status,reason,source,checkedAt,expiresAt]);
          if(saved.rowCount)signals++;
        }catch(error){/* Una fonte non disponibile non deve bloccare gli altri calciatori. */}
      }
    };
    await Promise.all(Array.from({length:Math.min(8,roster.rows.length)},()=>worker()));
    await pool.query(`INSERT INTO fantahub.player_news_syncs(league_id,team_id,checked_at,players_checked,signals_found)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT(league_id,team_id) DO UPDATE SET checked_at=EXCLUDED.checked_at,players_checked=EXCLUDED.players_checked,signals_found=EXCLUDED.signals_found`,
      [leagueId,teamId,checkedAt,roster.rows.length,signals]);
    return send(res,200,{ok:true,skipped:false,checked:roster.rows.length,signals,checkedAt:checkedAt.toISOString(),expiresAt:expiresAt.toISOString(),source:'Google News RSS · notizie degli ultimi 7 giorni'});
  }
  const availabilitySync=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/player-availability\/sync$/i);
  if(availabilitySync&&req.method==='POST'){
    const leagueId=availabilitySync[1],member=await pool.query("SELECT role,season FROM fantahub.league_members lm JOIN fantahub.leagues l ON l.id=lm.league_id WHERE lm.league_id=$1 AND lm.user_id=$2",[leagueId,user.id]);
    if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
    if(!['owner','admin'].includes(member.rows[0].role))return send(res,403,{error:'Solo il proprietario o un amministratore può sincronizzare le disponibilità.'});
    const apiKey=String(process.env.API_FOOTBALL_KEY||'').trim();
    if(!apiKey)return send(res,503,{error:'Feed automatico non configurato. Per attivarlo serve API_FOOTBALL_KEY con copertura della stagione 2026/27. Puoi continuare a registrare gli stati verificati manualmente.'});
    const seasonMatch=String(member.rows[0].season||'').match(/^(20\d{2})/);
    if(!seasonMatch)return send(res,400,{error:'La stagione della lega non è riconosciuta.'});
    const season=Number(seasonMatch[1]),headers={'x-apisports-key':apiKey,'Accept':'application/json'};
    try{
      const leagueResponse=await fetch('https://v3.football.api-sports.io/leagues?id=135&season='+season,{headers,signal:AbortSignal.timeout(15000)});
      if(!leagueResponse.ok)return send(res,502,{error:'Il provider non ha risposto alla verifica della copertura.'});
      const leagueData=await leagueResponse.json(),leagueItem=leagueData.response?.[0],seasonInfo=leagueItem?.seasons?.find(item=>Number(item.year)===season);
      if(seasonInfo?.coverage?.injuries!==true)return send(res,409,{error:'Il piano API non copre gli indisponibili della Serie A '+season+'/'+String(season+1).slice(-2)+'. Nessun dato è stato modificato. Verifica la copertura della stagione nel provider.'});
      const injuryResponse=await fetch('https://v3.football.api-sports.io/injuries?league=135&season='+season+'&timezone=Europe%2FRome',{headers,signal:AbortSignal.timeout(20000)});
      if(!injuryResponse.ok)return send(res,502,{error:'Il provider non ha restituito il report indisponibili.'});
      const injuryData=await injuryResponse.json();
      if(injuryData.errors&&Object.keys(injuryData.errors).length)return send(res,502,{error:'Il provider ha rifiutato la richiesta. Controlla piano, chiave e copertura.'});
      const injuries=Array.isArray(injuryData.response)?injuryData.response:[];
      const normalize=value=>String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('it').replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ');
      const roster=await pool.query(`SELECT DISTINCT re.player_name FROM fantahub.roster_entries re
        JOIN fantahub.teams t ON t.id=re.team_id WHERE t.league_id=$1`,[leagueId]);
      const byName=new Map();
      for(const item of injuries){
        const name=String(item.player?.name||'').trim();
        if(!name)continue;
        const reason=String(item.player?.reason||item.player?.type||'Indisponibile per la prossima gara').slice(0,240);
        const type=String(item.player?.type||'').toLowerCase(),why=reason.toLowerCase();
        const status=/suspend|squalific/i.test(type+' '+why)?'suspended':/red.?card|espuls/i.test(type+' '+why)?'red_card':/questionable|doubt/i.test(type+' '+why)?'doubtful':'injured';
        byName.set(normalize(name),{status,reason,team:String(item.team?.name||'')});
      }
      const checkedAt=new Date(),expiresAt=new Date(checkedAt.getTime()+24*60*60*1000),source='API-Football · Serie A '+season+'/'+String(season+1).slice(-2);
      const client=await pool.connect();let saved=0,unmatched=0;
      try{
        await client.query('BEGIN');
        for(const row of roster.rows){
          const matched=byName.get(normalize(row.player_name));
          const status=matched?.status||'available',reason=matched?.reason||'Nessuna indisponibilità segnalata dal provider';
          if(matched)byName.delete(normalize(row.player_name));
          await client.query(`INSERT INTO fantahub.player_availability(league_id,player_name,status,reason,source,checked_at,expires_at,updated_by)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8)
            ON CONFLICT(league_id,player_name) DO UPDATE SET status=EXCLUDED.status,reason=EXCLUDED.reason,source=EXCLUDED.source,checked_at=EXCLUDED.checked_at,expires_at=EXCLUDED.expires_at,updated_by=EXCLUDED.updated_by`,
            [leagueId,row.player_name,status,reason,source,checkedAt,expiresAt,user.id]);
          saved++;
        }
        unmatched=byName.size;
        await client.query('COMMIT');
      }catch(error){await client.query('ROLLBACK');throw error;}
      finally{client.release();}
      const blocked=await pool.query("SELECT count(*)::int AS count FROM fantahub.player_availability WHERE league_id=$1 AND status IN ('injured','suspended','red_card') AND expires_at>now()",[leagueId]);
      return send(res,200,{ok:true,saved,injuryRecords:injuries.length,blocked:Number(blocked.rows[0].count),unmatched,checkedAt:checkedAt.toISOString(),expiresAt:expiresAt.toISOString(),source});
    }catch(error){
      console.warn('API-Football availability sync failed:',error.message);
      return send(res,502,{error:'Sincronizzazione non riuscita. Nessun aggiornamento parziale è stato salvato.'});
    }
  }
  const playerAvailability=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/player-availability$/i);
  if(playerAvailability&&req.method==='GET'){
    const leagueId=playerAvailability[1],member=await pool.query('SELECT 1 FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
    if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
    const [result,sync]=await Promise.all([
      pool.query(`SELECT player_name,status,reason,source,checked_at,expires_at,
        (expires_at IS NOT NULL AND expires_at<=now()) AS expired
        FROM fantahub.player_availability WHERE league_id=$1 ORDER BY player_name`,[leagueId]),
      url.searchParams.get('teamId')
        ?pool.query('SELECT checked_at,players_checked,signals_found FROM fantahub.player_news_syncs WHERE league_id=$1 AND team_id=$2',[leagueId,String(url.searchParams.get('teamId'))])
        :Promise.resolve({rows:[]})
    ]);
    return send(res,200,{rows:result.rows,newsSync:sync.rows[0]||null});
  }
  if(playerAvailability&&req.method==='PUT'){
    const leagueId=playerAvailability[1],member=await pool.query("SELECT role FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2",[leagueId,user.id]);
    if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
    if(!['owner','admin'].includes(member.rows[0].role))return send(res,403,{error:'Solo il proprietario o un amministratore può aggiornare le disponibilità.'});
    const playerName=String(body.playerName||'').trim(),status=String(body.status||''),reason=String(body.reason||'').trim().slice(0,240),source=String(body.source||'').trim().slice(0,240),expiresAt=body.expiresAt?new Date(body.expiresAt):null;
    if(!playerName||playerName.length>100||!['available','injured','suspended','red_card','doubtful'].includes(status))return send(res,400,{error:'Calciatore o stato non valido.'});
    if(expiresAt&&Number.isNaN(expiresAt.getTime()))return send(res,400,{error:'Data di fine non valida.'});
    if(!source)return send(res,400,{error:'Indica la fonte della verifica per registrare la disponibilità del calciatore.'});
    const roster=await pool.query(`SELECT 1 FROM fantahub.roster_entries re JOIN fantahub.teams t ON t.id=re.team_id
      WHERE t.league_id=$1 AND lower(trim(re.player_name))=lower(trim($2)) LIMIT 1`,[leagueId,playerName]);
    if(!roster.rowCount)return send(res,400,{error:'Il calciatore non risulta in nessuna rosa della lega.'});
    const saved=await pool.query(`INSERT INTO fantahub.player_availability(league_id,player_name,status,reason,source,checked_at,expires_at,updated_by)
      VALUES($1,$2,$3,$4,$5,now(),$6,$7)
      ON CONFLICT(league_id,player_name) DO UPDATE SET status=EXCLUDED.status,reason=EXCLUDED.reason,source=EXCLUDED.source,checked_at=now(),expires_at=EXCLUDED.expires_at,updated_by=EXCLUDED.updated_by
      RETURNING player_name,status,reason,source,checked_at,expires_at`,[leagueId,playerName,status,reason,source,expiresAt,user.id]);
    return send(res,200,{ok:true,availability:saved.rows[0]});
  }
  const playerCatalog=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/player-catalog$/i);
  if(playerCatalog&&req.method==='GET'){
    const leagueId=playerCatalog[1],member=await pool.query('SELECT 1 FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
    if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
    const result=await pool.query('SELECT pc.player_name,pc.role,pc.club,pc.quotation,pc.fvm,pc.season,pc.updated_at FROM fantahub.player_catalog pc JOIN fantahub.leagues l ON l.id=pc.league_id AND l.season=pc.season WHERE pc.league_id=$1 ORDER BY pc.role,pc.player_name',[leagueId]);
    return send(res,200,{rows:result.rows});
  }
  const allRosters=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/rosters$/i);
  if(req.method==='GET'&&allRosters){
    const leagueId=allRosters[1],m=await pool.query('SELECT 1 FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
    if(!m.rowCount)return send(res,404,{error:'Lega non trovata.'});
    const r=await pool.query("SELECT COALESCE(lt.id,t.id) AS team_id,COALESCE(lt.name,t.name) AS team_name,t.id AS owner_team_id,t.name AS owner_team_name,lt.id AS loan_to_team_id,lt.name AS loan_to_team_name,(lt.id IS NOT NULL) AS on_loan,re.id,re.player_name,re.role,re.purchase_price,re.photo_url,re.photo_credit,re.photo_license,re.photo_source_url,pa.status AS availability_status,pa.reason AS availability_reason,pa.checked_at AS availability_checked_at FROM fantahub.teams t LEFT JOIN fantahub.roster_entries re ON re.team_id=t.id LEFT JOIN fantahub.teams lt ON lt.id=re.loan_to_team_id AND lt.league_id=$1 LEFT JOIN fantahub.player_availability pa ON pa.league_id=$1 AND lower(trim(pa.player_name))=lower(trim(re.player_name)) AND (pa.expires_at IS NULL OR pa.expires_at>now()) WHERE t.league_id=$1 AND (re.id IS NULL OR NOT EXISTS (SELECT 1 FROM fantahub.roster_entries loan_owner WHERE loan_owner.team_id<>t.id AND loan_owner.loan_to_team_id=t.id AND lower(loan_owner.player_name)=lower(re.player_name))) ORDER BY COALESCE(lt.name,t.name),CASE re.role WHEN 'P' THEN 1 WHEN 'D' THEN 2 WHEN 'C' THEN 3 WHEN 'A' THEN 4 ELSE 5 END,re.player_name",[leagueId]);
    return send(res,200,{rows:r.rows});
  }
  const rosterHistory=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/roster-history$/i);
  if(rosterHistory&&req.method==='GET'){
    const leagueId=rosterHistory[1],member=await pool.query('SELECT 1 FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
    if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
    const limit=Math.min(200,Math.max(1,Number(url.searchParams.get('limit'))||100));
    const r=await pool.query(`SELECT rc.id,rc.player_name,rc.action,rc.before_data,rc.after_data,rc.created_at,t.name AS team_name,u.display_name AS changed_by
      FROM fantahub.roster_changes rc JOIN fantahub.teams t ON t.id=rc.team_id JOIN fantahub.users u ON u.id=rc.changed_by
      WHERE rc.league_id=$1 ORDER BY rc.created_at DESC LIMIT $2`,[leagueId,limit]);
    return send(res,200,{changes:r.rows});
  }
  const standingsRead=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/standings$/i);
  if(req.method==='GET'&&standingsRead){
    const leagueId=standingsRead[1],member=await pool.query('SELECT 1 FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
    if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
    const r=await pool.query("SELECT sr.position,sr.team_id,t.name AS team_name,sr.points,sr.fantasy_points,sr.games_played,sr.wins,sr.draws,sr.losses,sr.goals_for,sr.goals_against,sr.goal_difference,s.imported_at FROM fantahub.standings_rows sr JOIN fantahub.standings_snapshots s ON s.id=sr.snapshot_id JOIN fantahub.teams t ON t.id=sr.team_id WHERE s.league_id=$1 AND s.imported_at=(SELECT max(imported_at) FROM fantahub.standings_snapshots WHERE league_id=$1) ORDER BY sr.position",[leagueId]);
    return send(res,200,{rows:r.rows,imported_at:r.rows[0]?.imported_at||null});
  }
  const calendarRead=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/calendar$/i);
  if(req.method==='GET'&&calendarRead){
    const leagueId=calendarRead[1],member=await pool.query('SELECT 1 FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
    if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
    const r=await pool.query("SELECT m.id,md.number AS matchday,m.home_team_id,m.away_team_id,h.name AS home_team,a.name AS away_team,m.home_score,m.away_score,m.played FROM fantahub.matches m JOIN fantahub.matchdays md ON md.id=m.matchday_id JOIN fantahub.teams h ON h.id=m.home_team_id JOIN fantahub.teams a ON a.id=m.away_team_id WHERE md.league_id=$1 ORDER BY md.number,h.name,a.name",[leagueId]);
    return send(res,200,{matches:r.rows});
  }
  const transactionsBatch=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/transactions\/batch$/i);
  if(transactionsBatch&&req.method==='POST'){
    const leagueId=transactionsBatch[1],member=await pool.query('SELECT role FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
    if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
    if(!['owner','admin'].includes(member.rows[0].role))return send(res,403,{error:'Solo il proprietario o un amministratore può importare operazioni.'});
    const operations=body.operations;
    if(!Array.isArray(operations)||operations.length<1||operations.length>300)return send(res,400,{error:'Il file deve contenere da 1 a 300 operazioni.'});
    const clean=[];
    for(let i=0;i<operations.length;i++){
      const row=operations[i]||{},player=String(row.player||'').trim(),kind=String(row.kind||'').trim().toLowerCase(),credits=Number(row.credits),role=String(row.role||'').trim().toUpperCase(),from=row.teamFrom||null,to=row.teamTo||null;
      if(!player||player.length>100||!Number.isInteger(credits)||credits<0||credits>100000||!['scambio','acquisto','svincolo','plusvalenza'].includes(kind))return send(res,400,{error:'Operazione '+(i+1)+': controlla giocatore, tipo e crediti interi.'});
      if(kind==='scambio'&&(!from||!to||from===to))return send(res,400,{error:'Operazione '+(i+1)+': per uno scambio servono squadra cedente e ricevente diverse.'});
      if(kind==='svincolo'&&!from)return send(res,400,{error:'Operazione '+(i+1)+': seleziona la squadra da cui svincolare.'});
      if(kind==='plusvalenza'&&!from)return send(res,400,{error:'Operazione '+(i+1)+': seleziona la squadra che cede il calciatore.'});
      if(kind==='acquisto'&&(!to||!['P','D','C','A'].includes(role)))return send(res,400,{error:'Operazione '+(i+1)+': per un acquisto servono squadra ricevente e ruolo.'});
      clean.push({player,kind,credits,role,from,to,index:i+1});
    }
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      for(const row of clean){
        let purchasePriceAtSale=null,realizedProfit=null;
        for(const id of [row.from,row.to].filter(Boolean)){
          const team=await client.query('SELECT 1 FROM fantahub.teams WHERE id=$1 AND league_id=$2',[id,leagueId]);
          if(!team.rowCount)throw new Error('Operazione '+row.index+': una squadra non appartiene a questa lega.');
        }
        if(row.kind==='scambio'){
          const moved=await client.query('UPDATE fantahub.roster_entries SET team_id=$1 WHERE team_id=$2 AND lower(player_name)=lower($3) RETURNING id,player_name,role,purchase_price',[row.to,row.from,row.player]);
          if(!moved.rowCount)throw new Error('Operazione '+row.index+': '+row.player+' non risulta nella rosa cedente.');
          const beforeSnapshot=JSON.stringify({...moved.rows[0],team_id:row.from}),afterSnapshot=JSON.stringify({...moved.rows[0],team_id:row.to});
          await client.query("INSERT INTO fantahub.roster_changes(league_id,team_id,roster_entry_id,player_name,action,before_data,after_data,changed_by) VALUES($1,$2,$3,$4,'delete',$5::jsonb,NULL,$6)",[leagueId,row.from,moved.rows[0].id,row.player,beforeSnapshot,user.id]);
          await client.query("INSERT INTO fantahub.roster_changes(league_id,team_id,roster_entry_id,player_name,action,before_data,after_data,changed_by) VALUES($1,$2,$3,$4,'add',NULL,$5::jsonb,$6)",[leagueId,row.to,moved.rows[0].id,row.player,afterSnapshot,user.id]);
        }else if(row.kind==='svincolo'){
          const removed=await client.query('DELETE FROM fantahub.roster_entries WHERE team_id=$1 AND lower(player_name)=lower($2) RETURNING id,player_name,role,purchase_price',[row.from,row.player]);
          if(!removed.rowCount)throw new Error('Operazione '+row.index+': '+row.player+' non risulta nella squadra indicata.');
          await client.query("INSERT INTO fantahub.roster_changes(league_id,team_id,roster_entry_id,player_name,action,before_data,after_data,changed_by) VALUES($1,$2,$3,$4,'delete',$5::jsonb,NULL,$6)",[leagueId,row.from,removed.rows[0].id,row.player,JSON.stringify(removed.rows[0]),user.id]);
        }else if(row.kind==='plusvalenza'){
          const sold=await client.query('DELETE FROM fantahub.roster_entries WHERE team_id=$1 AND lower(player_name)=lower($2) RETURNING id,player_name,role,purchase_price',[row.from,row.player]);
          if(!sold.rowCount)throw new Error('Operazione '+row.index+': '+row.player+' non risulta nella rosa della squadra indicata.');
          purchasePriceAtSale=sold.rows[0].purchase_price===null?null:Number(sold.rows[0].purchase_price);realizedProfit=purchasePriceAtSale===null?null:row.credits-purchasePriceAtSale;
          await client.query("INSERT INTO fantahub.roster_changes(league_id,team_id,roster_entry_id,player_name,action,before_data,after_data,changed_by) VALUES($1,$2,$3,$4,'delete',$5::jsonb,NULL,$6)",[leagueId,row.from,sold.rows[0].id,row.player,JSON.stringify(sold.rows[0]),user.id]);
        }else if(row.kind==='acquisto'){
          const added=await client.query('INSERT INTO fantahub.roster_entries(team_id,player_name,role,purchase_price) VALUES($1,$2,$3,$4) RETURNING id,player_name,role,purchase_price',[row.to,row.player,row.role,row.credits]);
          await client.query("INSERT INTO fantahub.roster_changes(league_id,team_id,roster_entry_id,player_name,action,before_data,after_data,changed_by) VALUES($1,$2,$3,$4,'add',NULL,$5::jsonb,$6)",[leagueId,row.to,added.rows[0].id,row.player,JSON.stringify(added.rows[0]),user.id]);
        }
        await client.query('INSERT INTO fantahub.transactions(league_id,team_from_id,team_to_id,player_name,credits,kind,confirmed,purchase_price_at_sale,profit) VALUES($1,$2,$3,$4,$5,$6,true,$7,$8)',[leagueId,row.from,row.to,row.player,row.credits,row.kind,purchasePriceAtSale,realizedProfit]);
      }
      await client.query('COMMIT');
      return send(res,200,{ok:true,saved:clean.length});
    }catch(e){
      await client.query('ROLLBACK');
      if(e.code==='23505')return send(res,409,{error:'Importazione annullata: un giocatore risulta già presente nella squadra di destinazione.'});
      return send(res,400,{error:e.message||'Importazione annullata.'});
    }finally{client.release();}
  }
  const transactionsRead=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/transactions$/i);
  if(transactionsRead){
    const leagueId=transactionsRead[1],member=await pool.query('SELECT role FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
    if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
    if(req.method==='GET'){
      const r=await pool.query("SELECT x.id,x.player_name,x.credits,x.kind,x.confirmed,x.created_at,x.purchase_price_at_sale,x.profit,tf.name AS team_from,tt.name AS team_to FROM fantahub.transactions x LEFT JOIN fantahub.teams tf ON tf.id=x.team_from_id LEFT JOIN fantahub.teams tt ON tt.id=x.team_to_id WHERE x.league_id=$1 ORDER BY x.created_at DESC LIMIT 200",[leagueId]);
      return send(res,200,{transactions:r.rows});
    }
    if(req.method==='POST'){
      if(!['owner','admin'].includes(member.rows[0].role))return send(res,403,{error:'Solo il proprietario o un amministratore può registrare operazioni di mercato.'});
      const player=String(body.player||'').trim(),credits=Number(body.credits),kind=String(body.kind||'scambio'),role=String(body.role||'').toUpperCase(),from=body.teamFrom||null,to=body.teamTo||null;
      if(!player||player.length>100||!Number.isInteger(credits)||credits<0||credits>100000||!['scambio','acquisto','svincolo','plusvalenza'].includes(kind))return send(res,400,{error:'Controlla giocatore, crediti interi e tipo di operazione.'});
      for(const id of [from,to].filter(Boolean)){const t=await pool.query('SELECT 1 FROM fantahub.teams WHERE id=$1 AND league_id=$2',[id,leagueId]);if(!t.rowCount)return send(res,400,{error:'Una squadra selezionata non appartiene a questa lega.'});}
      if(kind==='scambio'&&(!from||!to||from===to))return send(res,400,{error:'Per uno scambio scegli squadra cedente e ricevente.'});
      if(kind==='svincolo'&&!from)return send(res,400,{error:'Per uno svincolo scegli la squadra da cui rimuovere il giocatore.'});
      if(kind==='plusvalenza'&&!from)return send(res,400,{error:'Per una plusvalenza scegli la squadra che cede il calciatore.'});
      if(kind==='acquisto'&&(!to||!['P','D','C','A'].includes(role)))return send(res,400,{error:'Per un acquisto scegli squadra, ruolo e prezzo.'});
      const client=await pool.connect();
      try{
        await client.query('BEGIN');
        let purchasePriceAtSale=null,realizedProfit=null;
        if(kind==='scambio'){
          const moved=await client.query('UPDATE fantahub.roster_entries SET team_id=$1 WHERE team_id=$2 AND lower(player_name)=lower($3) RETURNING id,player_name,role,purchase_price',[to,from,player]);
          if(!moved.rowCount)throw new Error('Il giocatore non risulta nella rosa della squadra cedente.');
          const beforeSnapshot=JSON.stringify({...moved.rows[0],team_id:from}),afterSnapshot=JSON.stringify({...moved.rows[0],team_id:to});
          await client.query("INSERT INTO fantahub.roster_changes(league_id,team_id,roster_entry_id,player_name,action,before_data,after_data,changed_by) VALUES($1,$2,$3,$4,'delete',$5::jsonb,NULL,$6)",[leagueId,from,moved.rows[0].id,player,beforeSnapshot,user.id]);
          await client.query("INSERT INTO fantahub.roster_changes(league_id,team_id,roster_entry_id,player_name,action,before_data,after_data,changed_by) VALUES($1,$2,$3,$4,'add',NULL,$5::jsonb,$6)",[leagueId,to,moved.rows[0].id,player,afterSnapshot,user.id]);
        }else if(kind==='svincolo'){
          const removed=await client.query('DELETE FROM fantahub.roster_entries WHERE team_id=$1 AND lower(player_name)=lower($2) RETURNING id,player_name,role,purchase_price',[from,player]);
          if(!removed.rowCount)throw new Error('Il giocatore non risulta nella rosa indicata.');
          await client.query("INSERT INTO fantahub.roster_changes(league_id,team_id,roster_entry_id,player_name,action,before_data,after_data,changed_by) VALUES($1,$2,$3,$4,'delete',$5::jsonb,NULL,$6)",[leagueId,from,removed.rows[0].id,player,JSON.stringify(removed.rows[0]),user.id]);
        }else if(kind==='plusvalenza'){
          const sold=await client.query('DELETE FROM fantahub.roster_entries WHERE team_id=$1 AND lower(player_name)=lower($2) RETURNING id,player_name,role,purchase_price',[from,player]);
          if(!sold.rowCount)throw new Error('Il giocatore non risulta nella rosa della squadra indicata.');
          purchasePriceAtSale=sold.rows[0].purchase_price===null?null:Number(sold.rows[0].purchase_price);realizedProfit=purchasePriceAtSale===null?null:credits-purchasePriceAtSale;
          await client.query("INSERT INTO fantahub.roster_changes(league_id,team_id,roster_entry_id,player_name,action,before_data,after_data,changed_by) VALUES($1,$2,$3,$4,'delete',$5::jsonb,NULL,$6)",[leagueId,from,sold.rows[0].id,player,JSON.stringify(sold.rows[0]),user.id]);
        }else if(kind==='acquisto'){
          const added=await client.query('INSERT INTO fantahub.roster_entries(team_id,player_name,role,purchase_price) VALUES($1,$2,$3,$4) RETURNING id,player_name,role,purchase_price',[to,player,role,credits]);
          await client.query("INSERT INTO fantahub.roster_changes(league_id,team_id,roster_entry_id,player_name,action,before_data,after_data,changed_by) VALUES($1,$2,$3,$4,'add',NULL,$5::jsonb,$6)",[leagueId,to,added.rows[0].id,player,JSON.stringify(added.rows[0]),user.id]);
        }
        const r=await client.query('INSERT INTO fantahub.transactions(league_id,team_from_id,team_to_id,player_name,credits,kind,confirmed,purchase_price_at_sale,profit) VALUES($1,$2,$3,$4,$5,$6,true,$7,$8) RETURNING id',[leagueId,from,to,player,credits,kind,purchasePriceAtSale,realizedProfit]);
        await client.query('COMMIT');return send(res,201,{ok:true,id:r.rows[0].id});
      }catch(e){await client.query('ROLLBACK');if(e.code==='23505')return send(res,409,{error:'Il giocatore è già presente nella rosa di destinazione.'});return send(res,400,{error:e.message||'Operazione non riuscita.'});}
      finally{client.release();}
    }
  }
  const membersMatch=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/members(?:\/([0-9a-f-]+))?$/i);
  if(membersMatch){
    const leagueId=membersMatch[1],targetUser=membersMatch[2]||null;
    const current=await pool.query('SELECT role FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
    if(!current.rowCount)return send(res,404,{error:'Lega non trovata.'});
    if(!['owner','admin'].includes(current.rows[0].role))return send(res,403,{error:'Solo proprietario e amministratori possono vedere i ruoli.'});
    if(req.method==='GET'&&!targetUser){
      const r=await pool.query(`SELECT lm.user_id,lm.role,lm.created_at,COALESCE(lp.nickname,u.display_name) AS display_name
        FROM fantahub.league_members lm JOIN fantahub.users u ON u.id=lm.user_id
        LEFT JOIN fantahub.legends_profiles lp ON lp.league_id=lm.league_id AND lp.user_id=lm.user_id
        WHERE lm.league_id=$1 ORDER BY CASE lm.role WHEN 'owner' THEN 1 WHEN 'admin' THEN 2 ELSE 3 END,display_name`,[leagueId]);
      return send(res,200,{members:r.rows});
    }
    if(req.method==='PATCH'&&targetUser){
      if(current.rows[0].role!=='owner')return send(res,403,{error:'Solo il proprietario può assegnare o revocare il ruolo amministratore.'});
      const role=String(body.role||'');
      if(!['admin','member'].includes(role))return send(res,400,{error:'Il ruolo può essere amministratore o partecipante.'});
      if(targetUser===user.id)return send(res,400,{error:'Non puoi modificare il tuo ruolo di proprietario.'});
      const r=await pool.query(`UPDATE fantahub.league_members SET role=$1 WHERE league_id=$2 AND user_id=$3 AND role<>'owner' RETURNING user_id,role`,[role,leagueId,targetUser]);
      if(!r.rowCount)return send(res,404,{error:'Partecipante non trovato.'});
      return send(res,200,{member:r.rows[0]});
    }
  }
  const teamsMatch=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/teams$/i);
  if(teamsMatch) {
    const leagueId=teamsMatch[1];
    const member=await pool.query('SELECT 1 FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
    if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
    if(req.method==='GET') {const r=await pool.query(`SELECT t.id,t.name,t.badge_emoji,t.primary_color,t.secondary_color,t.kit_pattern,count(tm.user_id)::int AS coaches, bool_or(tm.user_id=$2) AS selected_by_me FROM fantahub.teams t LEFT JOIN fantahub.team_memberships tm ON tm.team_id=t.id WHERE t.league_id=$1 GROUP BY t.id ORDER BY t.name`,[leagueId,user.id]);return send(res,200,{teams:r.rows});}
    if(req.method==='POST') {const role=await pool.query('SELECT role FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);if(!['owner','admin'].includes(role.rows[0]?.role))return send(res,403,{error:'Solo un amministratore può creare o modificare le squadre.'});const name=String(body.name||'').trim();if(name.length<2||name.length>80)return send(res,400,{error:'Nome squadra non valido.'});try{const r=await pool.query('INSERT INTO fantahub.teams(league_id,name) VALUES($1,$2) RETURNING id,name',[leagueId,name]);return send(res,201,{team:r.rows[0]});}catch(e){if(e.code==='23505')return send(res,409,{error:'Squadra già presente in questa lega.'});throw e;}}
  }
  const inviteList=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/invites$/i);
  if(inviteList){const leagueId=inviteList[1];const role=await pool.query('SELECT role FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);if(!role.rowCount)return send(res,404,{error:'Lega non trovata.'});if(!['owner','admin'].includes(role.rows[0].role))return send(res,403,{error:'Solo gli amministratori possono gestire gli inviti.'});
    if(req.method==='GET'){const r=await pool.query(`SELECT id,expires_at,max_uses,uses_count,revoked_at,created_at FROM fantahub.league_invites WHERE league_id=$1 ORDER BY created_at DESC`,[leagueId]);return send(res,200,{invites:r.rows});}
    if(req.method==='POST'){const days=Math.min(90,Math.max(1,Number(body.days)||14)),maxUses=Math.min(500,Math.max(1,Number(body.maxUses)||50));const token=crypto.randomBytes(32).toString('base64url');const r=await pool.query(`INSERT INTO fantahub.league_invites(league_id,token_hash,created_by,expires_at,max_uses) VALUES($1,$2,$3,now()+($4::text||' days')::interval,$5) RETURNING id,expires_at,max_uses`,[leagueId,hash(token),user.id,days,maxUses]);return send(res,201,{invite:{...r.rows[0],token}});}
  }
  const revokeInvite=url.pathname.match(/^\/api\/invites\/([0-9a-f-]+)$/i);
  if(req.method==='DELETE' && revokeInvite){const r=await pool.query(`UPDATE fantahub.league_invites i SET revoked_at=now() FROM fantahub.league_members lm WHERE i.id=$1 AND lm.league_id=i.league_id AND lm.user_id=$2 AND lm.role IN ('owner','admin') RETURNING i.id`,[revokeInvite[1],user.id]);if(!r.rowCount)return send(res,404,{error:'Invito non trovato o permessi insufficienti.'});return send(res,200,{ok:true});}
  const legendsRoute=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/legends(?:\/(?:profile|daily-checkin))?$/i);
  if(legendsRoute){
    const leagueId=legendsRoute[1],member=await pool.query('SELECT 1 FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
    if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
    if(req.method==='POST'&&url.pathname.endsWith('/daily-checkin')){
      const membership=await pool.query('SELECT team_id FROM fantahub.team_memberships WHERE user_id=$1 AND team_id IN (SELECT id FROM fantahub.teams WHERE league_id=$2) ORDER BY created_at LIMIT 1',[user.id,leagueId]);
      if(!membership.rowCount)return send(res,409,{error:'Collega una squadra alla tua utenza per partecipare alle Legends.'});
      const client=await pool.connect();
      try{
        await client.query('BEGIN');
        const prior=await client.query('SELECT last_checkin,streak,total_checkins,(last_checkin=CURRENT_DATE) AS checked_today FROM fantahub.legends_daily_checkins WHERE league_id=$1 AND user_id=$2 FOR UPDATE',[leagueId,user.id]);
        const old=prior.rows[0],today=await client.query("SELECT CURRENT_DATE::text AS today");
        const day=today.rows[0].today;
        if(old&&old.checked_today){await client.query('ROLLBACK');return send(res,409,{error:'Hai già riscosso la ricompensa di oggi.',checkedIn:true,streak:Number(old.streak),total:Number(old.total_checkins)});}
        const consecutive=old&&await client.query("SELECT ($1::date=CURRENT_DATE-1) AS yes",[old.last_checkin]);
        const streak=old?(consecutive.rows[0].yes?Number(old.streak)+1:1):1;
        const total=Number(old?.total_checkins||0)+1;
        await client.query(`INSERT INTO fantahub.legends_daily_checkins(league_id,user_id,last_checkin,streak,total_checkins)
          VALUES($1,$2,CURRENT_DATE,$3,$4) ON CONFLICT(league_id,user_id) DO UPDATE SET last_checkin=CURRENT_DATE,streak=EXCLUDED.streak,total_checkins=EXCLUDED.total_checkins`,[leagueId,user.id,streak,total]);
        const points=10+(streak%7===0?35:0);
        await client.query(`INSERT INTO fantahub.legends_xp_events(league_id,user_id,team_id,source_key,mission_code,points,title,detail)
          VALUES($1,$2,$3,$4,'daily_checkin',$5,$6,$7) ON CONFLICT(league_id,user_id,source_key) DO NOTHING`,[leagueId,user.id,membership.rows[0].team_id,'daily_checkin:'+day,points,streak%7===0?'Settimana perfetta':'Presenza quotidiana',streak%7===0?'Sette giorni consecutivi: bonus fedeltà incluso.':'Hai effettuato il check-in giornaliero.']);
        if(total===1)await client.query(`INSERT INTO fantahub.legends_trophies(league_id,user_id,team_id,code,title,description)
          VALUES($1,$2,$3,'daily_regular','Sempre in campo','Hai effettuato il tuo primo accesso giornaliero.') ON CONFLICT DO NOTHING`,[leagueId,user.id,membership.rows[0].team_id]);
        await client.query('COMMIT');
        return send(res,200,{ok:true,checkedIn:true,streak,total,points,message:streak%7===0?'Bonus fedeltà settimanale!':'Presenza registrata: +10 XP.'});
      }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    }
    if(req.method==='POST'&&url.pathname.endsWith('/profile')){
      const nickname=String(body.nickname||'').trim();
      if(nickname.length<2||nickname.length>24)return send(res,400,{error:'Il soprannome deve contenere da 2 a 24 caratteri.'});
      const r=await pool.query(`INSERT INTO fantahub.legends_profiles(league_id,user_id,nickname) VALUES($1,$2,$3)
        ON CONFLICT(league_id,user_id) DO UPDATE SET nickname=EXCLUDED.nickname,updated_at=now() RETURNING nickname`,[leagueId,user.id,nickname]);
      return send(res,200,{profile:r.rows[0]});
    }
    if(req.method==='GET'&&!url.pathname.endsWith('/profile')){
      const checkin=await pool.query("SELECT last_checkin::text AS last_checkin,streak,total_checkins,(last_checkin=CURRENT_DATE) AS checked_in_today FROM fantahub.legends_daily_checkins WHERE league_id=$1 AND user_id=$2",[leagueId,user.id]);
      await refreshLegendsForLeague(leagueId);
      const leaderboard=await pool.query(`SELECT lm.user_id,COALESCE(lp.nickname,u.display_name) AS display_name,
        COALESCE((SELECT sum(x.points)::int FROM fantahub.legends_xp_events x WHERE x.league_id=lm.league_id AND x.user_id=lm.user_id),0) AS xp,
        COALESCE((SELECT count(*)::int FROM fantahub.legends_trophies tr WHERE tr.league_id=lm.league_id AND tr.user_id=lm.user_id),0) AS trophies,
        COALESCE((SELECT json_agg(json_build_object('id',t.id,'name',t.name) ORDER BY t.name) FROM fantahub.team_memberships tm JOIN fantahub.teams t ON t.id=tm.team_id WHERE t.league_id=lm.league_id AND tm.user_id=lm.user_id),'[]'::json) AS teams
        FROM fantahub.league_members lm JOIN fantahub.users u ON u.id=lm.user_id
        LEFT JOIN fantahub.legends_profiles lp ON lp.league_id=lm.league_id AND lp.user_id=lm.user_id
        WHERE lm.league_id=$1 ORDER BY xp DESC,display_name`,[leagueId]);
      const events=await pool.query(`SELECT x.id,x.mission_code,x.points,x.title,x.detail,x.created_at,t.name AS team_name
        FROM fantahub.legends_xp_events x JOIN fantahub.teams t ON t.id=x.team_id
        WHERE x.league_id=$1 AND x.user_id=$2 ORDER BY x.created_at DESC LIMIT 20`,[leagueId,user.id]);
      const trophies=await pool.query(`SELECT code,title,description,earned_at FROM fantahub.legends_trophies
        WHERE league_id=$1 AND user_id=$2 ORDER BY earned_at DESC`,[leagueId,user.id]);
      const profile=await pool.query('SELECT nickname FROM fantahub.legends_profiles WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
      const planAccess=await hasPremium(user.id,leagueId);
      return send(res,200,{leaguePremium:planAccess.league,individualPremium:planAccess.individual,leaderboard:leaderboard.rows,events:events.rows,trophies:trophies.rows,profile:profile.rows[0]||null,checkin:checkin.rows[0]||null,missions:[
        {code:'first_win',title:'Prima vittoria',description:'Vinci la tua prima partita registrata.',points:40},
        {code:'daily_checkin',title:'Presenza quotidiana',description:'Entra ogni giorno e riscuoti 10 XP. Ogni settimo giorno consecutivo ottieni 35 XP bonus.',points:10},

        {code:'win_streak_3',title:'Tre vittorie consecutive',description:'Vinci tre giornate consecutive.',points:60},
        {code:'comeback_win',title:'Riscatto immediato',description:'Vinci dopo una sconfitta nella giornata precedente.',points:25},
        {code:'unbeaten_three',title:'Tre giornate senza sconfitte',description:'Resta imbattuto per tre giornate consecutive.',points:35,premium:true},
        {code:'five_wins',title:'Cinque vittorie',description:'Raggiungi cinque vittorie nella stagione.',points:30,premium:true},
        {code:'away_win',title:'Colpo in trasferta',description:'Vinci almeno una partita fuori casa.',points:20,premium:true},
        {code:'home_wall',title:'Fortezza casalinga',description:'Ottieni tre vittorie in casa.',points:35,premium:true},
        {code:'winning_run_5',title:'Cinquina perfetta',description:'Vinci cinque giornate consecutive.',points:90,premium:true},
        {code:'unbeaten_five',title:'Muro invalicabile',description:'Resta imbattuto per cinque giornate consecutive.',points:50,premium:true},
        {code:'podium_finish',title:'Zona podio',description:'Entra nelle prime tre posizioni della classifica importata.',points:25,premium:true},
        {code:'best_attack',title:'Miglior attacco',description:'Registra il miglior numero di gol segnati.',points:20,premium:true},
        {code:'best_defense',title:'Miglior difesa',description:'Registra il minor numero di gol subiti tra le squadre con dati.',points:20,premium:true},
        {code:'first_trade',title:'Primo scambio',description:'Concludi uno scambio registrato nel mercato.',points:15,premium:true},
        {code:'trader_3',title:'Mercato sempre aperto',description:'Partecipa ad almeno tre scambi registrati.',points:35,premium:true},
        {code:'first_profit',title:'Prima plusvalenza positiva',description:'Registra una cessione con utile netto positivo.',points:20},
        {code:'market_master',title:'Re del mercato',description:'Accumula almeno 25 crediti di plusvalenze positive.',points:45,premium:true}
      ]});
    }
  }

  const lineupMatch=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/recommended-lineup$/i);
  if(req.method==='GET'&&lineupMatch){
    const leagueId=lineupMatch[1],member=await pool.query('SELECT 1 FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
    if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
    const teamId=String(url.searchParams.get('teamId')||''),team=await pool.query('SELECT id,name FROM fantahub.teams WHERE league_id=$1 AND id=$2',[leagueId,teamId]);
    if(!team.rowCount)return send(res,400,{error:'Seleziona una squadra valida.'});
    const allowed=['3-4-3','3-5-2','4-3-3','4-4-2','4-5-1','5-3-2','5-4-1'],requested=String(url.searchParams.get('formation')||'auto');
    if(requested!=='auto'&&!allowed.includes(requested))return send(res,400,{error:'Modulo non valido.'});
    const rr=await pool.query(`SELECT re.id,re.player_name,re.role,re.purchase_price,re.photo_url,pc.quotation,pc.fvm,pa.status AS availability_status,pa.reason AS availability_reason,pa.source AS availability_source,pa.checked_at AS availability_checked_at FROM fantahub.roster_entries re JOIN fantahub.teams owner ON owner.id=re.team_id LEFT JOIN fantahub.teams loan ON loan.id=re.loan_to_team_id AND loan.league_id=$1 LEFT JOIN fantahub.player_catalog pc ON pc.league_id=$1 AND pc.season=(SELECT season FROM fantahub.leagues WHERE id=$1) AND lower(trim(pc.player_name))=lower(trim(re.player_name)) LEFT JOIN fantahub.player_availability pa ON pa.league_id=$1 AND lower(trim(pa.player_name))=lower(trim(re.player_name)) AND (pa.expires_at IS NULL OR pa.expires_at>now()) WHERE owner.league_id=$1 AND (owner.id=$2 OR loan.id=$2) AND NOT(owner.id<>$2 AND EXISTS(SELECT 1 FROM fantahub.roster_entries d WHERE d.team_id=$2 AND lower(d.player_name)=lower(re.player_name))) ORDER BY re.player_name`,[leagueId,teamId]);
    const players=rr.rows.map(p=>({...p,score:p.fvm!=null?Number(p.fvm)*100:p.quotation!=null?Number(p.quotation)*10:Number(p.purchase_price||0),score_source:p.fvm!=null?'FVM listone':p.quotation!=null?'Quotazione listone':'Prezzo d’asta'})),unavailable=players.filter(p=>['injured','suspended','red_card'].includes(p.availability_status)),doubtful=players.filter(p=>p.availability_status==='doubtful'),eligible=players.filter(p=>p.availability_status==='available'),unverified=players.filter(p=>!p.availability_status);
    const forms=requested==='auto'?allowed:[requested],chosen=forms.map(formation=>{const [d,c,a]=formation.split('-').map(Number),n={P:0,D:0,C:0,A:0};eligible.forEach(p=>n[p.role]++);const missing=Math.max(0,1-n.P)+Math.max(0,d-n.D)+Math.max(0,c-n.C)+Math.max(0,a-n.A),slots=[['P',1],['D',d],['C',c],['A',a]],bestScore=slots.reduce((sum,[role,count])=>sum+eligible.filter(p=>p.role===role).sort((x,y)=>y.score-x.score||x.player_name.localeCompare(y.player_name)).slice(0,count).reduce((n,p)=>n+Number(p.score||0),0),0);return{formation,score:missing*100000-bestScore};}).sort((a,b)=>a.score-b.score||allowed.indexOf(a.formation)-allowed.indexOf(b.formation))[0];
    const [d,c,a]=chosen.formation.split('-').map(Number),starters=[],bench=[];
    for(const [role,count] of [['P',1],['D',d],['C',c],['A',a]]){const g=eligible.filter(p=>p.role===role).sort((x,y)=>y.score-x.score||x.player_name.localeCompare(y.player_name));starters.push(...g.slice(0,count));bench.push(...g.slice(count));}
    return send(res,200,{team:team.rows[0],formation:chosen.formation,complete:starters.length===11,starters,bench:[...bench,...doubtful].sort((a,b)=>b.score-a.score),unavailable:unavailable.map(p=>({player_name:p.player_name,status:p.availability_status,reason:p.availability_reason,source:p.availability_source,checked_at:p.availability_checked_at})),unverified:unverified.map(p=>({player_name:p.player_name,role:p.role})),doubtful:doubtful.map(p=>({player_name:p.player_name,status:p.availability_status,reason:p.availability_reason})),available:eligible.length,method:'FVM listone della stagione attiva, poi quotazione e prezzo d’asta. Negli undici entrano solo i calciatori con disponibilità verificata; infortunati, squalificati ed espulsi sono esclusi, i dubbi restano in panchina e i non verificati non vengono schierati.'});
  }
  const opponentMatch=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/opponent-study$/i);
  if(req.method==='GET'&&opponentMatch){
    const leagueId=opponentMatch[1],member=await pool.query('SELECT 1 FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
    if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
    const teamId=String(url.searchParams.get('teamId')||''),opponentId=String(url.searchParams.get('opponentId')||'');
    if(!teamId||!opponentId||teamId===opponentId)return send(res,400,{error:'Seleziona due squadre diverse.'});
    const ts=await pool.query('SELECT id,name FROM fantahub.teams WHERE league_id=$1 AND id=ANY($2::uuid[])',[leagueId,[teamId,opponentId]]);
    if(ts.rowCount!==2)return send(res,400,{error:'Squadra non valida.'});
    const [ms,rs,ss,players]=await Promise.all([
      pool.query(`SELECT md.number AS matchday,m.home_team_id,m.away_team_id,m.home_score,m.away_score,h.name AS home_team,a.name AS away_team FROM fantahub.matches m JOIN fantahub.matchdays md ON md.id=m.matchday_id JOIN fantahub.teams h ON h.id=m.home_team_id JOIN fantahub.teams a ON a.id=m.away_team_id WHERE md.league_id=$1 AND m.played=true AND m.home_score IS NOT NULL AND m.away_score IS NOT NULL AND (m.home_team_id=$2 OR m.away_team_id=$2 OR m.home_team_id=$3 OR m.away_team_id=$3) ORDER BY md.number DESC`,[leagueId,teamId,opponentId]),
      pool.query(`SELECT COALESCE(loan.id,owner.id) AS team_id,re.role,count(*)::int AS count,COALESCE(sum(re.purchase_price),0)::numeric AS credits FROM fantahub.roster_entries re JOIN fantahub.teams owner ON owner.id=re.team_id LEFT JOIN fantahub.teams loan ON loan.id=re.loan_to_team_id AND loan.league_id=$1 WHERE owner.league_id=$1 AND (owner.id=ANY($2::uuid[]) OR loan.id=ANY($2::uuid[])) GROUP BY COALESCE(loan.id,owner.id),re.role`,[leagueId,[teamId,opponentId]]),
      pool.query(`SELECT sr.team_id,sr.position,sr.points,sr.fantasy_points,sr.goals_for,sr.goals_against,sr.wins,sr.draws,sr.losses FROM fantahub.standings_rows sr JOIN fantahub.standings_snapshots ss ON ss.id=sr.snapshot_id WHERE ss.league_id=$1 AND ss.imported_at=(SELECT max(imported_at) FROM fantahub.standings_snapshots WHERE league_id=$1) AND sr.team_id=ANY($2::uuid[])`,[leagueId,[teamId,opponentId]]),
      pool.query(`SELECT COALESCE(loan.id,owner.id) AS team_id,re.player_name,re.role,re.purchase_price,pc.quotation,pc.fvm FROM fantahub.roster_entries re JOIN fantahub.teams owner ON owner.id=re.team_id LEFT JOIN fantahub.teams loan ON loan.id=re.loan_to_team_id AND loan.league_id=$1 LEFT JOIN fantahub.player_catalog pc ON pc.league_id=$1 AND pc.season=(SELECT season FROM fantahub.leagues WHERE id=$1) AND lower(trim(pc.player_name))=lower(trim(re.player_name)) WHERE owner.league_id=$1 AND (owner.id=ANY($2::uuid[]) OR loan.id=ANY($2::uuid[])) ORDER BY COALESCE(loan.id,owner.id),re.role,re.player_name`,[leagueId,[teamId,opponentId]])
    ]);
    const metrics=id=>{const g=ms.rows.filter(m=>m.home_team_id===id||m.away_team_id===id).sort((a,b)=>Number(a.matchday)-Number(b.matchday)),gf=g.map(m=>Number(m.home_team_id===id?m.home_score:m.away_score)),ga=g.map(m=>Number(m.home_team_id===id?m.away_score:m.home_score)),w=g.filter((m,i)=>gf[i]>ga[i]).length,d=g.filter((m,i)=>gf[i]===ga[i]).length;return{played:g.length,wins:w,draws:d,losses:g.length-w-d,goalsFor:gf.reduce((a,b)=>a+b,0),goalsAgainst:ga.reduce((a,b)=>a+b,0),avgFor:g.length?Number((gf.reduce((a,b)=>a+b,0)/g.length).toFixed(2)):0,avgAgainst:g.length?Number((ga.reduce((a,b)=>a+b,0)/g.length).toFixed(2)):0,recent:g.slice(-5).map((m,i,arr)=>{const index=g.length-arr.length+i;return{matchday:m.matchday,result:gf[index]>ga[index]?'V':gf[index]<ga[index]?'P':'N',score:m.home_team_id===id?m.home_score+'-'+m.away_score:m.away_score+'-'+m.home_score,opponent:m.home_team_id===id?m.away_team:m.home_team};})};};
    const squad=id=>Object.fromEntries(['P','D','C','A'].map(role=>[role,rs.rows.filter(r=>r.team_id===id&&r.role===role).reduce((a,r)=>a+Number(r.count),0)]));
    const headToHead=ms.rows.filter(m=>(m.home_team_id===teamId&&m.away_team_id===opponentId)||(m.home_team_id===opponentId&&m.away_team_id===teamId)).sort((a,b)=>Number(a.matchday)-Number(b.matchday)).map(m=>({matchday:m.matchday,homeTeam:m.home_team,awayTeam:m.away_team,homeScore:Number(m.home_score),awayScore:Number(m.away_score),teamScore:Number(m.home_team_id===teamId?m.home_score:m.away_score),opponentScore:Number(m.home_team_id===teamId?m.away_score:m.home_score)}));
    const squadDetails=id=>{const rows=rs.rows.filter(r=>r.team_id===id),total=rows.reduce((n,r)=>n+Number(r.count),0),credits=rows.reduce((n,r)=>n+Number(r.credits||0),0),roles=squad(id);return{total,credits:Number(credits.toFixed(2)),roles,roleShares:Object.fromEntries(['P','D','C','A'].map(role=>[role,total?Number((roles[role]/total*100).toFixed(1)):0]))};};
    return send(res,200,{team:ts.rows.find(t=>t.id===teamId),opponent:ts.rows.find(t=>t.id===opponentId),teamStats:metrics(teamId),opponentStats:metrics(opponentId),teamSquad:squad(teamId),opponentSquad:squad(opponentId),teamSquadDetails:squadDetails(teamId),opponentSquadDetails:squadDetails(opponentId),teamPlayers:players.rows.filter(x=>x.team_id===teamId),opponentPlayers:players.rows.filter(x=>x.team_id===opponentId),headToHead,standings:ss.rows});
  }
  // Legends Manager is a separate game world: it never reads or writes real fantasy rosters.
  if(url.pathname==='/api/legends/world'){
    if(!await hasLegendsAccess(user.id))return send(res,403,{error:'Legends Manager è incluso in Premium Lega e Pro. Durante il lancio è disponibile per gli account con accesso promozionale.'});
    const client=await pool.connect();
    try{
      if(req.method==='GET'){
        await client.query('BEGIN');
        await client.query("INSERT INTO fantahub.legends_world_clubs(user_id,club_name) VALUES($1,$2) ON CONFLICT(user_id) DO NOTHING",[user.id,'Nuovo Club']);
        await client.query('SELECT user_id FROM fantahub.legends_world_clubs WHERE user_id=$1 FOR UPDATE',[user.id]);
        const firstNames={
          P:['Elio','Tomas','Nilo','Kian','Ruben','Aldo','Miro','Sven','Eron','Loris','Tarek','Dario','Ivo','Naren','Vito','Silan','Arel','Kiro','Oren','Marek'],
          D:['Aren','Milo','Tarek','Ilan','Neris','Oren','Kiro','Silan','Aven','Rian','Eris','Nolan','Daren','Lio','Soren','Marek','Timo','Arel','Vey','Kalen'],
          C:['Lio','Soren','Marek','Ivo','Daren','Eron','Nilo','Kalen','Timo','Arel','Vito','Ruben','Aven','Rian','Nico','Tomas','Eli','Rayan','Ilan','Kael'],
          A:['Kael','Dario','Milo','Aren','Taren','Loris','Nico','Eli','Rayan','Tomas','Ilan','Sven','Varek','Nilo','Aster','Kian','Aldo','Miro','Eron','Tarek']
        };
        const surnames={P:['Varek','Aster','Arven','Solari','Vey'],D:['Voss','Radian','Soren','Veyra','Meros'],C:['Valis','Daven','Nareth','Orlan','Dast'],A:['Venn','Iven','Kel','Kael','Neran']};
        const seed=Object.entries(firstNames).flatMap(([role,names])=>names.flatMap((first,index)=>surnames[role].map((last,j)=>[role,first+' '+last,index*5+j])));        const marketSize=await client.query('SELECT count(*)::int AS n FROM fantahub.legends_world_players');
        if(Number(marketSize.rows[0].n)<100){
          const marketRows=seed.map(([role,name,n])=>{const overall=54+(n%15)*2;return{name,role,age:18+(n*3%16),overall,potential:Math.min(96,overall+7+(n%5)*3),value:250+(overall-50)*28,wage:5+Math.floor((overall-50)*1.5)};});
          await client.query("INSERT INTO fantahub.legends_world_players(player_name,role,age,overall,potential,market_value,weekly_wage) SELECT * FROM unnest($1::text[],$2::text[],$3::int[],$4::int[],$5::int[],$6::int[],$7::int[]) ON CONFLICT(player_name) DO NOTHING",
            [marketRows.map(x=>x.name),marketRows.map(x=>x.role),marketRows.map(x=>x.age),marketRows.map(x=>x.overall),marketRows.map(x=>x.potential),marketRows.map(x=>x.value),marketRows.map(x=>x.wage)]);
        }
        const owned=await client.query('SELECT count(*)::int AS n FROM fantahub.legends_world_players WHERE owner_user_id=$1',[user.id]);
        if(!Number(owned.rows[0].n)){
          for(const [role,count] of [['P',3],['D',5],['C',6],['A',4]]){
            const available=await client.query("SELECT id FROM fantahub.legends_world_players WHERE owner_user_id IS NULL AND role=$1 ORDER BY overall ASC,potential ASC LIMIT $2 FOR UPDATE SKIP LOCKED",[role,count]);
            if(available.rowCount<count)throw new Error('Il mercato virtuale non ha abbastanza calciatori per creare la rosa iniziale.');
            for(const player of available.rows)await client.query('UPDATE fantahub.legends_world_players SET owner_user_id=$2 WHERE id=$1',[player.id,user.id]);
          }
        }
        const payroll=await client.query("SELECT id,staff_name,staff_role,weekly_wage,last_paid_on,GREATEST(0,((CURRENT_DATE-last_paid_on)/7))::int AS weeks_due FROM fantahub.legends_world_staff WHERE user_id=$1 AND last_paid_on<=CURRENT_DATE-7 FOR UPDATE",[user.id]);
        for(const member of payroll.rows){
          const weeks=Number(member.weeks_due),due=Number(member.weekly_wage)*weeks;
          if(!weeks)continue;
          const balance=Number((await client.query('SELECT coins FROM fantahub.legends_world_clubs WHERE user_id=$1',[user.id])).rows[0].coins);
          if(balance>=due){
            await client.query('UPDATE fantahub.legends_world_clubs SET coins=coins-$2,updated_at=now() WHERE user_id=$1',[user.id,due]);
            await client.query('UPDATE fantahub.legends_world_staff SET last_paid_on=last_paid_on+($2::int*7) WHERE id=$1',[member.id,weeks]);
            await client.query('INSERT INTO fantahub.legends_world_actions(user_id,action_code,detail,coins_delta,reputation_delta) VALUES($1,$2,$3,$4,0)',[user.id,'staff_wage_'+member.id,'Stipendio pagato a '+member.staff_name+': '+due+' monete per '+weeks+' settimana/e.',-due]);
          }else{
            await client.query('DELETE FROM fantahub.legends_world_staff WHERE id=$1',[member.id]);
            await client.query('INSERT INTO fantahub.legends_world_actions(user_id,action_code,detail,coins_delta,reputation_delta) VALUES($1,$2,$3,0,0)',[user.id,'staff_unpaid_'+member.id,member.staff_name+' ha lasciato il club: fondi insufficienti per pagare '+due+' monete di stipendio arretrato.']);
          }
        }
        await client.query('COMMIT');
        const [profile,players,market,matches,actions,leaderboard]=await Promise.all([
          pool.query('SELECT * FROM fantahub.legends_world_clubs WHERE user_id=$1',[user.id]),
          pool.query("SELECT id,player_name,role,age,overall,potential,market_value,weekly_wage,fitness,injury_days,injury_type,injury_severity,rehab_progress FROM fantahub.legends_world_players WHERE owner_user_id=$1 ORDER BY CASE role WHEN 'P' THEN 1 WHEN 'D' THEN 2 WHEN 'C' THEN 3 ELSE 4 END,overall DESC",[user.id]),
          pool.query('SELECT id,player_name,role,age,overall,potential,market_value,weekly_wage FROM fantahub.legends_world_players WHERE owner_user_id IS NULL ORDER BY overall DESC,potential DESC LIMIT 20'),
          pool.query('SELECT * FROM fantahub.legends_world_matches WHERE user_id=$1 ORDER BY played_at DESC LIMIT 8',[user.id]),
          pool.query('SELECT detail,coins_delta,reputation_delta,created_at FROM fantahub.legends_world_actions WHERE user_id=$1 ORDER BY created_at DESC LIMIT 10',[user.id]),
          pool.query('SELECT c.user_id,c.club_name,c.level,c.reputation,c.division,u.display_name FROM fantahub.legends_world_clubs c JOIN fantahub.users u ON u.id=c.user_id ORDER BY c.reputation DESC,c.level DESC LIMIT 10')
        ]);
        const incomingChallenges=await pool.query("SELECT ch.id,ch.created_at,c.club_name,u.display_name FROM fantahub.legends_world_challenges ch JOIN fantahub.legends_world_clubs c ON c.user_id=ch.challenger_id JOIN fantahub.users u ON u.id=ch.challenger_id WHERE ch.opponent_id=$1 AND ch.status='pending' ORDER BY ch.created_at DESC LIMIT 10",[user.id]);
        const sentChallenges=await pool.query("SELECT ch.id,ch.created_at,c.club_name,u.display_name FROM fantahub.legends_world_challenges ch JOIN fantahub.legends_world_clubs c ON c.user_id=ch.opponent_id JOIN fantahub.users u ON u.id=ch.opponent_id WHERE ch.challenger_id=$1 AND ch.status='pending' ORDER BY ch.created_at DESC LIMIT 10",[user.id]);
        const staff=await pool.query('SELECT staff_role,staff_name,level,weekly_wage,hired_at,last_paid_on FROM fantahub.legends_world_staff WHERE user_id=$1 ORDER BY staff_role',[user.id]);
        const scoutReports=await pool.query(`SELECT r.player_id,r.report_level,r.scouted_at,p.player_name,p.role,p.age,p.overall,
          GREATEST(p.overall,p.potential-CASE r.report_level WHEN 1 THEN 12 WHEN 2 THEN 6 ELSE 0 END)::int AS potential_min,
          LEAST(99,p.potential+CASE r.report_level WHEN 1 THEN 4 WHEN 2 THEN 2 ELSE 0 END)::int AS potential_max,
          p.market_value FROM fantahub.legends_world_scout_reports r JOIN fantahub.legends_world_players p ON p.id=r.player_id
          WHERE r.user_id=$1 AND p.owner_user_id IS NULL ORDER BY r.scouted_at DESC LIMIT 12`,[user.id]);
        const seasonHistory=await pool.query('SELECT season,division_before,division_after,points,wins,draws,losses,reward_coins,ended_at FROM fantahub.legends_world_season_summaries WHERE user_id=$1 ORDER BY season DESC LIMIT 5',[user.id]);
        const hallOfFame=await pool.query(`WITH awards AS (
          SELECT season,division,'Campionato'::text AS competition,champion_user_id AS user_id,points::int AS points
            FROM fantahub.legends_world_division_champions
          UNION ALL
          SELECT season,division,'Coppa Legends',champion_user_id,NULL::int
            FROM fantahub.legends_world_cups WHERE status='completed' AND champion_user_id IS NOT NULL
          UNION ALL
          SELECT season,division,'Coppa Primavera',champion_user_id,NULL::int
            FROM fantahub.legends_world_youth_cups WHERE status='completed' AND champion_user_id IS NOT NULL
          UNION ALL
          SELECT season,division,'Supercoppa',winner_user_id,NULL::int
            FROM fantahub.legends_world_supercups
          UNION ALL
          SELECT season,division,'Torneo Estivo',champion_user_id,NULL::int
            FROM fantahub.legends_world_summer_tournaments WHERE status='completed' AND champion_user_id IS NOT NULL
        )
        SELECT a.season,a.division,a.competition,a.points,u.display_name AS manager_name,c.club_name
        FROM awards a
        JOIN fantahub.users u ON u.id=a.user_id
        JOIN fantahub.legends_world_clubs c ON c.user_id=a.user_id
        ORDER BY a.season DESC,a.division ASC,a.competition ASC
        LIMIT 60`);
        const p=profile.rows[0];
        const cupResult=await pool.query("SELECT cp.id,cp.season,cp.division,cp.current_round,cp.status,cp.champion_user_id,u.display_name AS champion_name,c.club_name AS champion_club FROM fantahub.legends_world_cups cp LEFT JOIN fantahub.users u ON u.id=cp.champion_user_id LEFT JOIN fantahub.legends_world_clubs c ON c.user_id=cp.champion_user_id WHERE cp.season=$1 AND cp.division=$2",[p.season,p.division]);
        const cupMatches= cupResult.rowCount ? await pool.query("SELECT round,match_no,home_name,away_name,home_score,away_score,winner_user_id,played_at FROM fantahub.legends_world_cup_matches WHERE cup_id=$1 ORDER BY round DESC,match_no",[cupResult.rows[0].id]) : {rows:[]};
        let superCup=null;
        const previousSeason=seasonHistory.rows[0];
        if(previousSeason){
          const [leagueChampion,cupChampion,superCupMatch,seasonCompletion]=await Promise.all([
            pool.query(`SELECT dc.champion_user_id,dc.points,dc.played,u.display_name,c.club_name
              FROM fantahub.legends_world_division_champions dc
              JOIN fantahub.users u ON u.id=dc.champion_user_id
              JOIN fantahub.legends_world_clubs c ON c.user_id=dc.champion_user_id
              WHERE dc.season=$1 AND dc.division=$2`,[previousSeason.season,previousSeason.division_before]),
            pool.query(`SELECT cp.champion_user_id,cp.status,u.display_name,c.club_name
              FROM fantahub.legends_world_cups cp
              LEFT JOIN fantahub.users u ON u.id=cp.champion_user_id
              LEFT JOIN fantahub.legends_world_clubs c ON c.user_id=cp.champion_user_id
              WHERE cp.season=$1 AND cp.division=$2`,[previousSeason.season,previousSeason.division_before]),
            pool.query(`SELECT sc.*,winner.display_name AS winner_name,winner_club.club_name AS winner_club
              FROM fantahub.legends_world_supercups sc
              JOIN fantahub.users winner ON winner.id=sc.winner_user_id
              JOIN fantahub.legends_world_clubs winner_club ON winner_club.user_id=sc.winner_user_id
              WHERE sc.season=$1 AND sc.division=$2`,[previousSeason.season,previousSeason.division_before]),
            pool.query(`SELECT count(*)::int AS total,
                count(*) FILTER(WHERE ss.user_id IS NOT NULL)::int AS finalized
              FROM (
                SELECT user_id FROM fantahub.legends_world_clubs WHERE division=$1 AND season=$2
                UNION
                SELECT user_id FROM fantahub.legends_world_season_summaries WHERE division_before=$1 AND season=$2
              ) cohort
              LEFT JOIN fantahub.legends_world_season_summaries ss
                ON ss.user_id=cohort.user_id AND ss.season=$2 AND ss.division_before=$1`,
              [previousSeason.division_before,previousSeason.season])
          ]);
          const league=leagueChampion.rows[0]||null,cup=cupChampion.rows[0]||null,result=superCupMatch.rows[0]||null;
          const allManagersFinished=Number(seasonCompletion.rows[0]?.total||0)>0&&
            Number(seasonCompletion.rows[0]?.total)===Number(seasonCompletion.rows[0]?.finalized);
          superCup={season:Number(previousSeason.season),division:previousSeason.division_before,
            leagueChampion:allManagersFinished?league:null,cupChampion:cup,result,seasonComplete:allManagersFinished,
            available:allManagersFinished&&!!league&&!!cup&&cup.status==='completed'&&!result};
        }
        const youthCupResult=await pool.query("SELECT cp.id,cp.season,cp.division,cp.current_round,cp.status,cp.champion_user_id,u.display_name AS champion_name,c.club_name AS champion_club FROM fantahub.legends_world_youth_cups cp LEFT JOIN fantahub.users u ON u.id=cp.champion_user_id LEFT JOIN fantahub.legends_world_clubs c ON c.user_id=cp.champion_user_id WHERE cp.season=$1 AND cp.division=$2",[p.season,p.division]);
        const youthCupMatches=youthCupResult.rowCount?await pool.query("SELECT round,match_no,home_user_id,away_user_id,home_name,away_name,home_score,away_score,winner_user_id,played_at FROM fantahub.legends_world_youth_cup_matches WHERE cup_id=$1 ORDER BY round DESC,match_no",[youthCupResult.rows[0].id]):{rows:[]};
        const summerTournamentResult=await pool.query("SELECT st.*,u.display_name AS champion_name,c.club_name AS champion_club FROM fantahub.legends_world_summer_tournaments st LEFT JOIN fantahub.users u ON u.id=st.champion_user_id LEFT JOIN fantahub.legends_world_clubs c ON c.user_id=st.champion_user_id WHERE st.season=$1 AND st.division=$2",[p.season,p.division]);
        const summerTournamentMatches=summerTournamentResult.rowCount?await pool.query("SELECT round,match_no,home_user_id,away_user_id,home_name,away_name,home_power,away_power,home_score,away_score,winner_user_id,played_at FROM fantahub.legends_world_summer_matches WHERE tournament_id=$1 ORDER BY round,match_no",[summerTournamentResult.rows[0].id]):{rows:[]};
        const summerTable=summerTournamentResult.rowCount?await pool.query(`WITH table_rows AS (
          SELECT c.user_id,c.club_name,count(m.id)::int AS played,
            count(m.id) FILTER(WHERE
              (m.home_user_id=c.user_id AND m.home_score>m.away_score)
              OR (m.away_user_id=c.user_id AND m.away_score>m.home_score)
            )::int AS wins,
            count(m.id) FILTER(WHERE m.home_score=m.away_score)::int AS draws,
            COALESCE(sum(CASE WHEN m.home_user_id=c.user_id THEN m.home_score-m.away_score WHEN m.away_user_id=c.user_id THEN m.away_score-m.home_score ELSE 0 END),0)::int AS goal_difference,
            COALESCE(sum(CASE WHEN m.home_user_id=c.user_id THEN m.home_score WHEN m.away_user_id=c.user_id THEN m.away_score ELSE 0 END),0)::int AS goals_for
          FROM fantahub.legends_world_clubs c
          JOIN fantahub.users u ON u.id=c.user_id
          LEFT JOIN fantahub.legends_world_summer_matches m ON m.tournament_id=$1 AND (m.home_user_id=c.user_id OR m.away_user_id=c.user_id)
          WHERE c.division=$2 AND c.season=$3
          GROUP BY c.user_id,c.club_name
        )
        SELECT table_rows.*,wins*3+draws AS points,row_number() OVER(ORDER BY wins*3+draws DESC,goal_difference DESC,goals_for DESC,user_id ASC)::int AS rank
        FROM table_rows ORDER BY rank`,[summerTournamentResult.rows[0].id,p.division,p.season]):{rows:[]};
        const currentDivisionActivity=await pool.query("SELECT count(m.id)::int AS n FROM fantahub.legends_world_clubs c JOIN fantahub.legends_world_matches m ON m.user_id=c.user_id AND m.season=c.season AND m.match_type='league' WHERE c.division=$1 AND c.season=$2",[p.division,p.season]);
        const summerTournament={...(summerTournamentResult.rows[0]||{}),
          season:Number(p.season),division:p.division,
          champion_user_id:summerTournamentResult.rows[0]?.champion_user_id||null,
          available:!!previousSeason&&Number(p.season)===Number(previousSeason.season)+1&&Number(currentDivisionActivity.rows[0].n)===0&&!summerTournamentResult.rowCount,
          matches:summerTournamentMatches.rows,table:summerTable.rows};

        const divisionClubs=await pool.query(`SELECT c.user_id,c.club_name,c.stadium_level,c.training_level,
          COALESCE(round(avg(pl.overall*pl.fitness/100.0)),55)::int AS average_power,
          COALESCE((SELECT st.level FROM fantahub.legends_world_staff st WHERE st.user_id=c.user_id AND st.staff_role='coach'),0)::int AS coach_level
          FROM fantahub.legends_world_clubs c
          LEFT JOIN fantahub.legends_world_players pl ON pl.owner_user_id=c.user_id AND pl.injury_days=0
          WHERE c.division=$1 AND c.season=$2
          GROUP BY c.user_id,c.club_name,c.stadium_level,c.training_level
          ORDER BY c.created_at,c.user_id`,[p.division,p.season]);
        const clubsById=new Map(divisionClubs.rows.map(club=>[club.user_id,club]));
        const participants=divisionClubs.rows.map(club=>club.user_id);
        if(participants.length%2)participants.push(null);
        const firstHalf=[];
        if(participants.length>=2){
          const fixed=participants[0];
          let rotating=participants.slice(1);
          for(let round=0;round<participants.length-1;round++){
            const pairings=[];
            const arranged=[fixed,...rotating];
            for(let index=0;index<arranged.length/2;index++){
              const left=arranged[index],right=arranged[arranged.length-1-index];
              if(left&&right)pairings.push(round%2===0?{home:left,away:right}:{home:right,away:left});
            }
            firstHalf.push(pairings);
            rotating=[rotating[rotating.length-1],...rotating.slice(0,-1)];
          }
        }
        const roundRobin=[...firstHalf,...firstHalf.map(round=>round.map(pair=>({home:pair.away,away:pair.home})))];
        const virtualOpponents=['Atletico Nebula','Sporting Aurora','Dynamo Solaris','Real Vesper','FC Orion','Union Aether','Olympia Nova','Racing Comet'];
        const fixtureUsers=[],fixtureDays=[],fixtureNames=[],fixturePowers=[],fixtureHomes=[];
        for(const club of divisionClubs.rows){
          const clubId=club.user_id;
          for(let day=1;day<=36;day++){
            const pairing=roundRobin[day-1]?.find(pair=>pair.home===clubId||pair.away===clubId);
            const opponentId=pairing?(pairing.home===clubId?pairing.away:pairing.home):null;
            const opponent=opponentId?clubsById.get(opponentId):null;
            const roundsPerLeg=firstHalf.length;
            const virtualIndex=day<=roundsPerLeg?day-1:day<=roundsPerLeg*2?day-roundsPerLeg-1:day-roundsPerLeg*2-1;
            const opponentName=opponent?.club_name||virtualOpponents[virtualIndex%virtualOpponents.length];
            const opponentPower=opponent
              ?Math.round(Number(opponent.average_power)+Number(opponent.stadium_level)*1.5+Number(opponent.training_level)+Number(opponent.coach_level)*2)
              :55+(((virtualIndex+1)*7)%25);
            const virtualHome=day<=roundsPerLeg?day%2===1:day<=roundsPerLeg*2?(day-roundsPerLeg)%2===0:day%2===1;
            fixtureUsers.push(clubId);fixtureDays.push(day);fixtureNames.push(opponentName);fixturePowers.push(opponentPower);fixtureHomes.push(pairing?pairing.home===clubId:virtualHome);
          }
        }
        if(fixtureUsers.length)await pool.query(`INSERT INTO fantahub.legends_world_fixtures(user_id,season,matchday,opponent_name,opponent_power,is_home)
          SELECT x.user_id,$1,x.matchday,x.opponent_name,x.opponent_power,x.is_home
          FROM unnest($2::uuid[],$3::int[],$4::text[],$5::int[],$6::boolean[]) AS x(user_id,matchday,opponent_name,opponent_power,is_home)
          ON CONFLICT(user_id,season,matchday) DO UPDATE SET opponent_name=EXCLUDED.opponent_name,opponent_power=EXCLUDED.opponent_power,is_home=EXCLUDED.is_home
          WHERE NOT EXISTS(SELECT 1 FROM fantahub.legends_world_matches m
            WHERE m.user_id=EXCLUDED.user_id AND m.season=EXCLUDED.season AND m.match_type='league' AND m.matchday=EXCLUDED.matchday)`,
          [p.season,fixtureUsers,fixtureDays,fixtureNames,fixturePowers,fixtureHomes]);
        const fixtures=await pool.query("SELECT f.matchday,f.opponent_name,f.opponent_power,f.is_home,(m.id IS NOT NULL) AS played,m.home_score,m.away_score,m.outcome FROM fantahub.legends_world_fixtures f LEFT JOIN fantahub.legends_world_matches m ON m.user_id=f.user_id AND m.season=f.season AND m.match_type='league' AND m.matchday=f.matchday WHERE f.user_id=$1 AND f.season=$2 ORDER BY f.matchday",[user.id,p.season]);
        const divisionTable=await pool.query(`WITH standings AS (
          SELECT c.user_id,c.club_name,c.level,c.reputation,
            COALESCE(ss.division_before,c.division) AS division,ss.division_after,
            (ss.user_id IS NOT NULL) AS season_completed,c.created_at,
            count(m.id)::int AS played,
            count(m.id) FILTER(WHERE m.outcome='W')::int AS wins,
            count(m.id) FILTER(WHERE m.outcome='D')::int AS draws,
            count(m.id) FILTER(WHERE m.outcome='L')::int AS losses,
            COALESCE(sum(CASE WHEN m.outcome='W' THEN 3 WHEN m.outcome='D' THEN 1 ELSE 0 END),0)::int AS points,
            COALESCE(sum(CASE WHEN m.is_home THEN m.home_score-m.away_score ELSE m.away_score-m.home_score END),0)::int AS goal_difference,
            COALESCE(sum(CASE WHEN m.is_home THEN m.home_score ELSE m.away_score END),0)::int AS goals_for
          FROM fantahub.legends_world_clubs c
          JOIN fantahub.users u ON u.id=c.user_id
          LEFT JOIN fantahub.legends_world_season_summaries ss
            ON ss.user_id=c.user_id AND ss.season=$2 AND ss.division_before=$1
          LEFT JOIN fantahub.legends_world_matches m
            ON m.user_id=c.user_id AND m.season=$2 AND m.match_type='league'
          WHERE (c.division=$1 AND c.season=$2) OR ss.user_id IS NOT NULL
          GROUP BY c.user_id,c.club_name,c.level,c.reputation,ss.division_before,ss.division_after,ss.user_id,c.division,c.created_at
        )
        SELECT standings.*,
          row_number() OVER(ORDER BY points DESC,wins DESC,goal_difference DESC,goals_for DESC,created_at ASC,user_id ASC)::int AS division_rank,
          count(*) OVER()::int AS division_size
        FROM standings
        ORDER BY division_rank LIMIT 20`,[p.division,p.season]);
        const squad=players.rows,counts={P:0,D:0,C:0,A:0};
        for(const x of squad)if(counts[x.role]!==undefined)counts[x.role]++;
        const power=squad.length?Math.round(squad.reduce((n,x)=>n+Number(x.overall)*Number(x.fitness)/100,0)/squad.length+Number(p.stadium_level)*1.5+Number(p.training_level)):0;
        const playedToday=await pool.query("SELECT 1 FROM fantahub.legends_world_actions WHERE user_id=$1 AND action_code='match' AND action_day=CURRENT_DATE",[user.id]);
        const trainedToday=await pool.query("SELECT 1 FROM fantahub.legends_world_actions WHERE user_id=$1 AND action_code='train' AND action_day=CURRENT_DATE",[user.id]);
        const academyDoneToday=await pool.query("SELECT 1 FROM fantahub.legends_world_actions WHERE user_id=$1 AND action_code='academy' AND action_day=CURRENT_DATE",[user.id]);
        const youthDoneToday=await pool.query("SELECT 1 FROM fantahub.legends_world_actions WHERE user_id=$1 AND action_code='youth_development' AND action_day=CURRENT_DATE",[user.id]);
        const youthAvailable=await pool.query("SELECT count(*)::int AS n FROM fantahub.legends_world_players WHERE owner_user_id=$1 AND age<=21 AND overall<potential AND injury_days=0",[user.id]);
        const academyPotential=await pool.query("SELECT count(*)::int AS n FROM fantahub.legends_world_players WHERE owner_user_id IS NULL AND age<=21 AND potential-overall>=10");
        const injuredCount=squad.filter(x=>Number(x.injury_days)>0).length;
        return send(res,200,{profile:p,players:squad,market:market.rows,matches:matches.rows,actions:actions.rows,leaderboard:leaderboard.rows,divisionTable:divisionTable.rows,staff:staff.rows,seasonHistory:seasonHistory.rows,hallOfFame:hallOfFame.rows,fixtures:fixtures.rows,nextFixture:fixtures.rows.find(fixture=>!fixture.played)||null,counts,power,injuredCount,academyAvailable:Number(academyPotential.rows[0].n)>0,academyDoneToday:!!academyDoneToday.rowCount,youthDoneToday:!!youthDoneToday.rowCount,youthAvailable:Number(youthAvailable.rows[0].n)>0,playedToday:!!playedToday.rowCount,trainedToday:!!trainedToday.rowCount,challenges:{incoming:incomingChallenges.rows,sent:sentChallenges.rows},cup:cupResult.rows[0]||null,cupMatches:cupMatches.rows,superCup,youthCup:youthCupResult.rows[0]||null,youthCupMatches:youthCupMatches.rows,summerTournament,universe:'fictional-independent',scoutReports:scoutReports.rows});
      }
      if(req.method==='POST'){
        const scheduledMatch=!!process.env.FANTAHUB_LEGENDS_SCHEDULER_TOKEN&&req.headers['x-fh-internal-scheduler']===process.env.FANTAHUB_LEGENDS_SCHEDULER_TOKEN;
        await client.query('BEGIN');
        await client.query("INSERT INTO fantahub.legends_world_clubs(user_id,club_name) VALUES($1,$2) ON CONFLICT(user_id) DO NOTHING",[user.id,'Nuovo Club']);
        const action=String(body.action||'');
        if(['match','cup','youth_cup','supercup','summer_tournament'].includes(action)){
          const state=action==='supercup'
            ?await client.query('SELECT division_before AS division,season FROM fantahub.legends_world_season_summaries WHERE user_id=$1 ORDER BY season DESC LIMIT 1',[user.id])
            :await client.query('SELECT division,season FROM fantahub.legends_world_clubs WHERE user_id=$1',[user.id]);
          if(state.rowCount){
            const lockPrefix={
              match:'legends-world-match:',
              cup:'legends-cup:',
              youth_cup:'legends-youth-cup:',
              supercup:'legends-supercup:',
              summer_tournament:'legends-summer-tournament:'
            }[action];
            await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[lockPrefix+state.rows[0].division+':'+state.rows[0].season]);
          }
        }
        const q=await client.query('SELECT * FROM fantahub.legends_world_clubs WHERE user_id=$1 FOR UPDATE',[user.id]),p=q.rows[0];
        const rep=Number(p.reputation);
        let coinsDelta=0,repDelta=0,detail='',actionCode=action,seasonDelta=0,divisionOverride=null;
        if(action==='cup'){
          await client.query("INSERT INTO fantahub.legends_world_cups(season,division) VALUES($1,$2) ON CONFLICT(season,division) DO NOTHING",[p.season,p.division]);
          const cupResult=await client.query("SELECT * FROM fantahub.legends_world_cups WHERE season=$1 AND division=$2 FOR UPDATE",[p.season,p.division]);
          const cup=cupResult.rows[0];
          if(cup.status==='completed'){await client.query('ROLLBACK');return send(res,409,{error:'La Coppa Legends di questa stagione è già terminata.'});}
          let round=Number(cup.current_round);
          const existing=await client.query('SELECT * FROM fantahub.legends_world_cup_matches WHERE cup_id=$1 AND round=$2 ORDER BY match_no',[cup.id,round]);
          let participants=[];
          if(existing.rowCount){
            participants=existing.rows.map(x=>x.winner_user_id);
            if(participants.length===1){
              await client.query("UPDATE fantahub.legends_world_cups SET status='completed',champion_user_id=$2,updated_at=now() WHERE id=$1",[cup.id,participants[0]]);
              const champion=await client.query('SELECT club_name FROM fantahub.legends_world_clubs WHERE user_id=$1',[participants[0]]);
              detail='Coppa Legends conquistata da '+(champion.rows[0]?.club_name||'un club')+'. Il torneo è concluso.';
              actionCode='cup_champion_'+cup.id;
            }else{
              round++;
              await client.query('UPDATE fantahub.legends_world_cups SET current_round=$2,updated_at=now() WHERE id=$1',[cup.id,round]);
            }
          }else{
            const clubs=await client.query(`SELECT c.user_id,c.club_name,c.reputation,
              COALESCE(round(avg(pl.overall*pl.fitness/100.0)),0)::int+round(c.stadium_level*1.5)+c.training_level AS power
              FROM fantahub.legends_world_clubs c LEFT JOIN fantahub.legends_world_players pl ON pl.owner_user_id=c.user_id AND pl.injury_days=0
              WHERE c.division=$1 AND c.season=$2 GROUP BY c.user_id,c.club_name,c.reputation,c.stadium_level,c.training_level
              ORDER BY c.reputation DESC,power DESC,c.user_id ASC`,[p.division,p.season]);
            if(clubs.rowCount<2){await client.query('ROLLBACK');return send(res,409,{error:'La Coppa Legends richiede almeno due club nella tua divisione.'});}
            participants=clubs.rows;
          }
          if(participants.length>1){
            let entrants=[];
            if(existing.rowCount){
              const ids=participants;
              const rows=await client.query(`SELECT c.user_id,c.club_name,c.reputation,
                COALESCE(round(avg(pl.overall*pl.fitness/100.0)),0)::int+round(c.stadium_level*1.5)+c.training_level AS power
                FROM fantahub.legends_world_clubs c LEFT JOIN fantahub.legends_world_players pl ON pl.owner_user_id=c.user_id AND pl.injury_days=0
                WHERE c.user_id=ANY($1::uuid[]) GROUP BY c.user_id,c.club_name,c.reputation,c.stadium_level,c.training_level
                ORDER BY c.reputation DESC,power DESC,c.created_at ASC`,[ids]);
              entrants=rows.rows;
            }else entrants=participants;
            const pairs=[];
            if(entrants.length%2===1){const bye=entrants.shift();pairs.push([bye,null]);}
            while(entrants.length){pairs.push([entrants.shift(),entrants.pop()]);}
            for(let index=0;index<pairs.length;index++){
              const [home,away]=pairs[index];
              if(!away){
                await client.query(`INSERT INTO fantahub.legends_world_cup_matches(cup_id,round,match_no,home_user_id,home_name,away_name,home_power,winner_user_id)
                  VALUES($1,$2,$3,$4,$5,'BYE',$6,$4)`,[cup.id,round,index+1,home.user_id,home.club_name,home.power]);
                continue;
              }
              const homePower=Number(home.power),awayPower=Number(away.power);
              const homeScore=Math.max(0,Math.min(5,Math.round(1.25+(homePower-awayPower)/13+Math.random()*1.6)));
              const awayScore=Math.max(0,Math.min(5,Math.round(1.2+(awayPower-homePower)/13+Math.random()*1.6)));
              const winner=homeScore===awayScore?(Math.random()<0.5?home:away):(homeScore>awayScore?home:away);
              await client.query(`INSERT INTO fantahub.legends_world_cup_matches(cup_id,round,match_no,home_user_id,away_user_id,home_name,away_name,home_power,away_power,home_score,away_score,winner_user_id)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,[cup.id,round,index+1,home.user_id,away.user_id,home.club_name,away.club_name,homePower,awayPower,homeScore,awayScore,winner.user_id]);
              await client.query('UPDATE fantahub.legends_world_clubs SET coins=coins+80,updated_at=now() WHERE user_id=$1',[winner.user_id]);
              await client.query('UPDATE fantahub.legends_world_clubs SET coins=coins+40,updated_at=now() WHERE user_id=$1',[winner.user_id===home.user_id?away.user_id:home.user_id]);
            }
            const winners=await client.query('SELECT winner_user_id FROM fantahub.legends_world_cup_matches WHERE cup_id=$1 AND round=$2 ORDER BY match_no',[cup.id,round]);
            if(winners.rowCount===1){
              await client.query("UPDATE fantahub.legends_world_cups SET status='completed',champion_user_id=$2,updated_at=now() WHERE id=$1",[cup.id,winners.rows[0].winner_user_id]);
              const champion=await client.query('SELECT club_name FROM fantahub.legends_world_clubs WHERE user_id=$1',[winners.rows[0].winner_user_id]);
              detail='Coppa Legends conquistata da '+(champion.rows[0]?.club_name||'un club')+'. +80 monete al campione.';
              actionCode='cup_champion_'+cup.id;
              coinsDelta=0;
            }else{
              detail='Coppa Legends: turno '+round+' completato. '+winners.rowCount+' club qualificati. Premi di nuovo per giocare il turno successivo.';
              actionCode='cup_'+cup.id+'_round_'+round;
            }
          }else if(!detail){
            detail='Coppa Legends: turno '+round+' completato.';
            actionCode='cup_'+cup.id+'_round_'+round;
          }
        }else if(action==='summer_tournament'){
          const history=await client.query('SELECT season FROM fantahub.legends_world_season_summaries WHERE user_id=$1 ORDER BY season DESC LIMIT 1',[user.id]);
          if(!history.rowCount||Number(p.season)!==Number(history.rows[0].season)+1){
            await client.query('ROLLBACK');return send(res,409,{error:'Il Torneo Estivo si apre tra due stagioni: completa il campionato e inizia la nuova stagione.'});
          }
          const existing=await client.query('SELECT id FROM fantahub.legends_world_summer_tournaments WHERE season=$1 AND division=$2',[p.season,p.division]);
          if(existing.rowCount){await client.query('ROLLBACK');return send(res,409,{error:'Il Torneo Estivo di questa divisione è già stato disputato.'});}
          const activity=await client.query("SELECT count(m.id)::int AS n FROM fantahub.legends_world_clubs c JOIN fantahub.legends_world_matches m ON m.user_id=c.user_id AND m.season=c.season AND m.match_type='league' WHERE c.division=$1 AND c.season=$2",[p.division,p.season]);
          if(Number(activity.rows[0].n)>0){await client.query('ROLLBACK');return send(res,409,{error:'Il Torneo Estivo deve essere completato prima della prima giornata di campionato.'});}
          const clubs=await client.query(`SELECT c.user_id,c.club_name,c.stadium_level,c.training_level,c.academy_level,c.reputation,
            COALESCE(round(avg(pl.overall*pl.fitness/100.0)),45)::int
              +round(c.stadium_level*1.5)::int+c.training_level+round(c.academy_level*.5)::int AS power
            FROM fantahub.legends_world_clubs c
            LEFT JOIN fantahub.legends_world_players pl ON pl.owner_user_id=c.user_id AND pl.injury_days=0
            WHERE c.division=$1 AND c.season=$2
            GROUP BY c.user_id,c.club_name,c.stadium_level,c.training_level,c.academy_level,c.reputation
            ORDER BY c.created_at,c.user_id`,[p.division,p.season]);
          if(clubs.rowCount<2){await client.query('ROLLBACK');return send(res,409,{error:'Il Torneo Estivo richiede almeno due club nella divisione.'});}
          const participants=clubs.rows.slice(),ring=participants.slice();
          if(ring.length%2)ring.push(null);
          const totalRounds=ring.length-1;
          const tournament=await client.query(`INSERT INTO fantahub.legends_world_summer_tournaments(season,division,current_round,total_rounds)
            VALUES($1,$2,$3,$3) RETURNING id`,[p.season,p.division,totalRounds]);
          const tournamentId=tournament.rows[0].id;
          const byId=new Map(participants.map(club=>[String(club.user_id),club]));
          let rotating=ring.slice(1);
          for(let round=1;round<=totalRounds;round++){
            const arranged=[ring[0],...rotating];
            for(let index=0;index<arranged.length/2;index++){
              let home=arranged[index],away=arranged[arranged.length-1-index];
              if(!home||!away)continue;
              if(round%2===0)[home,away]=[away,home];
              const homePower=Number(home.power),awayPower=Number(away.power);
              const homeScore=Math.max(0,Math.min(5,Math.round(1.2+(homePower-awayPower)/13+Math.random()*1.7)));
              const awayScore=Math.max(0,Math.min(5,Math.round(1.2+(awayPower-homePower)/13+Math.random()*1.7)));
              const winnerId=homeScore>awayScore?home.user_id:awayScore>homeScore?away.user_id:(Math.random()<.5?home.user_id:away.user_id);
              await client.query(`INSERT INTO fantahub.legends_world_summer_matches(
                tournament_id,round,match_no,home_user_id,away_user_id,home_name,away_name,home_power,away_power,home_score,away_score,winner_user_id)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
                [tournamentId,round,index+1,home.user_id,away.user_id,home.club_name,away.club_name,homePower,awayPower,homeScore,awayScore,winnerId]);
            }
            rotating=[rotating[rotating.length-1],...rotating.slice(0,-1)];
          }
          const table=await client.query(`SELECT c.user_id,c.club_name,
            COALESCE(sum(CASE WHEN m.home_user_id=c.user_id THEN CASE WHEN m.home_score>m.away_score THEN 3 WHEN m.home_score=m.away_score THEN 1 ELSE 0 END
              WHEN m.away_user_id=c.user_id THEN CASE WHEN m.away_score>m.home_score THEN 3 WHEN m.away_score=m.home_score THEN 1 ELSE 0 END ELSE 0 END),0)::int AS points,
            COALESCE(sum(CASE WHEN m.home_user_id=c.user_id THEN m.home_score-m.away_score WHEN m.away_user_id=c.user_id THEN m.away_score-m.home_score ELSE 0 END),0)::int AS goal_difference,
            COALESCE(sum(CASE WHEN m.home_user_id=c.user_id THEN m.home_score WHEN m.away_user_id=c.user_id THEN m.away_score ELSE 0 END),0)::int AS goals_for
            FROM fantahub.legends_world_clubs c
            LEFT JOIN fantahub.legends_world_summer_matches m ON m.tournament_id=$1 AND (m.home_user_id=c.user_id OR m.away_user_id=c.user_id)
            WHERE c.user_id=ANY($2::uuid[]) GROUP BY c.user_id,c.club_name
            ORDER BY points DESC,goal_difference DESC,goals_for DESC,c.user_id ASC`,[tournamentId,participants.map(club=>club.user_id)]);
          const champion=table.rows[0],runnerUp=table.rows[1]||null;
          await client.query("UPDATE fantahub.legends_world_summer_tournaments SET status='completed',current_round=$3,champion_user_id=$2,updated_at=now() WHERE id=$1",[tournamentId,champion.user_id,totalRounds]);
          await client.query('UPDATE fantahub.legends_world_clubs SET coins=coins+250,reputation=reputation+15,updated_at=now() WHERE user_id=$1',[champion.user_id]);
          if(runnerUp)await client.query('UPDATE fantahub.legends_world_clubs SET coins=coins+120,reputation=reputation+8,updated_at=now() WHERE user_id=$1',[runnerUp.user_id]);
          await client.query(`INSERT INTO fantahub.legends_world_actions(user_id,action_code,detail,coins_delta,reputation_delta)
            SELECT x.user_id,'summer_tournament',
              CASE WHEN x.user_id=$3::uuid THEN 'Torneo Estivo: '||$5::text||' campione della divisione '||$2::text||'. Premio +250 monete e +15 reputazione.'
                WHEN $4::uuid IS NOT NULL AND x.user_id=$4::uuid THEN 'Torneo Estivo: secondo posto per '||$6::text||' nella divisione '||$2::text||'. Premio +120 monete e +8 reputazione.'
                ELSE 'Torneo Estivo completato nella divisione '||$2::text||'.' END,
              CASE WHEN x.user_id=$3::uuid THEN 250 WHEN $4::uuid IS NOT NULL AND x.user_id=$4::uuid THEN 120 ELSE 0 END,
              CASE WHEN x.user_id=$3::uuid THEN 15 WHEN $4::uuid IS NOT NULL AND x.user_id=$4::uuid THEN 8 ELSE 0 END
            FROM unnest($1::uuid[]) AS x(user_id)
            ON CONFLICT(user_id,action_code,action_day) DO UPDATE
              SET detail=EXCLUDED.detail,coins_delta=EXCLUDED.coins_delta,
                  reputation_delta=EXCLUDED.reputation_delta,created_at=now()`,
            [participants.map(club=>club.user_id),p.division,champion.user_id,runnerUp?.user_id||null,champion.club_name,runnerUp?.club_name||'']);
          detail='Torneo Estivo '+p.season+' · '+p.division+' completato in '+totalRounds+' turni. campione: '+champion.club_name+' ('+champion.points+' punti). Premio: 250 monete e 15 reputazione.';
          if(runnerUp)detail+=' Secondo posto: '+runnerUp.club_name+' ('+runnerUp.points+' punti), premio 120 monete e 8 reputazione.';
          if(String(champion.user_id)===String(user.id)){coinsDelta=250;repDelta=15;}
          else if(runnerUp&&String(runnerUp.user_id)===String(user.id)){coinsDelta=120;repDelta=8;}
          actionCode='summer_tournament_'+p.season+'_'+p.division;
        }else if(action==='supercup'){
          const history=await client.query('SELECT season,division_before FROM fantahub.legends_world_season_summaries WHERE user_id=$1 ORDER BY season DESC LIMIT 1',[user.id]);
          if(!history.rowCount){await client.query('ROLLBACK');return send(res,409,{error:'Completa la prima stagione per qualificarti alla Supercoppa.'});}
          const season=Number(history.rows[0].season),division=history.rows[0].division_before;
          await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[('legends-supercup:'+season+':'+division)]);
          const completion=await client.query(`SELECT count(*)::int AS total,
              count(*) FILTER(WHERE ss.user_id IS NOT NULL)::int AS finalized
            FROM (
              SELECT user_id FROM fantahub.legends_world_clubs WHERE division=$1 AND season=$2
              UNION
              SELECT user_id FROM fantahub.legends_world_season_summaries WHERE division_before=$1 AND season=$2
            ) cohort
            LEFT JOIN fantahub.legends_world_season_summaries ss
              ON ss.user_id=cohort.user_id AND ss.season=$2 AND ss.division_before=$1`,
            [division,season]);
          if(Number(completion.rows[0]?.total||0)===0||
             Number(completion.rows[0].total)!==Number(completion.rows[0].finalized)){
            await client.query('ROLLBACK');return send(res,409,{error:'La Supercoppa si sblocca quando tutti i manager della divisione hanno completato la stagione.'});
          }
          const [league,cup,existing]=await Promise.all([
            client.query(`SELECT dc.champion_user_id,dc.points,dc.played,c.club_name
              FROM fantahub.legends_world_division_champions dc
              JOIN fantahub.legends_world_clubs c ON c.user_id=dc.champion_user_id
              WHERE dc.season=$1 AND dc.division=$2`,[season,division]),
            client.query(`SELECT champion_user_id,status
              FROM fantahub.legends_world_cups WHERE season=$1 AND division=$2`,[season,division]),
            client.query('SELECT id FROM fantahub.legends_world_supercups WHERE season=$1 AND division=$2',[season,division])
          ]);
          if(existing.rowCount){await client.query('ROLLBACK');return send(res,409,{error:'La Supercoppa di questa stagione è già stata assegnata.'});}
          if(!league.rowCount||!cup.rowCount||cup.rows[0].status!=='completed'||!cup.rows[0].champion_user_id){
            await client.query('ROLLBACK');return send(res,409,{error:'Servono il campione della divisione e il vincitore della Coppa Legends per disputare la Supercoppa.'});
          }
          const leagueChampionId=league.rows[0].champion_user_id,cupChampionId=cup.rows[0].champion_user_id;
          const clubs=await client.query(`SELECT c.user_id,c.club_name,c.stadium_level,c.training_level,c.academy_level,
            COALESCE(round(avg(pl.overall*pl.fitness/100.0)),50)::int
              +round(c.stadium_level*1.5)::int+c.training_level+round(c.academy_level*.5)::int AS power
            FROM fantahub.legends_world_clubs c
            LEFT JOIN fantahub.legends_world_players pl ON pl.owner_user_id=c.user_id AND pl.injury_days=0
            WHERE c.user_id=ANY($1::uuid[])
            GROUP BY c.user_id,c.club_name,c.stadium_level,c.training_level,c.academy_level`,
            [[leagueChampionId,cupChampionId]]);
          const byId=new Map(clubs.rows.map(club=>[String(club.user_id),club]));
          const home=byId.get(String(leagueChampionId)),away=byId.get(String(cupChampionId));
          if(!home||!away){await client.query('ROLLBACK');return send(res,409,{error:'Uno dei club qualificati non è più disponibile.'});}
          let homeScore=0,awayScore=0,winnerId=leagueChampionId,doubleChampion=String(leagueChampionId)===String(cupChampionId);
          if(!doubleChampion){
            const homePower=Number(home.power),awayPower=Number(away.power);
            homeScore=Math.max(0,Math.min(5,Math.round(1.25+(homePower-awayPower)/13+Math.random()*1.6)));
            awayScore=Math.max(0,Math.min(5,Math.round(1.2+(awayPower-homePower)/13+Math.random()*1.6)));
            winnerId=homeScore===awayScore?(Math.random()<.5?leagueChampionId:cupChampionId):(homeScore>awayScore?leagueChampionId:cupChampionId);
          }
          await client.query(`INSERT INTO fantahub.legends_world_supercups(
            season,division,league_champion_id,cup_champion_id,home_name,away_name,home_score,away_score,winner_user_id,double_champion)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
            [season,division,leagueChampionId,cupChampionId,home.club_name,away.club_name,homeScore,awayScore,winnerId,doubleChampion]);
          if(doubleChampion){
            await client.query('UPDATE fantahub.legends_world_clubs SET coins=coins+300,reputation=reputation+25,updated_at=now() WHERE user_id=$1',[winnerId]);
            detail='Supercoppa assegnata a '+home.club_name+': lo stesso club ha vinto campionato e Coppa Legends. Premio: +300 monete e +25 reputazione.';
          }else{
            await client.query('UPDATE fantahub.legends_world_clubs SET coins=coins+300,reputation=reputation+25,updated_at=now() WHERE user_id=$1',[winnerId]);
            await client.query('UPDATE fantahub.legends_world_clubs SET coins=coins+150,reputation=reputation+10,updated_at=now() WHERE user_id=$1',[winnerId===leagueChampionId?cupChampionId:leagueChampionId]);
            detail='Supercoppa '+season+' · '+division+': '+home.club_name+' '+homeScore+'-'+awayScore+' '+away.club_name+'. Vincitore: '+(winnerId===leagueChampionId?home.club_name:away.club_name)+'. Premio: +300 monete e +25 reputazione.';
          }
          actionCode='supercup_'+season+'_'+division;
          coinsDelta=0;repDelta=0;
        }else if(action==='youth_cup'){
          await client.query("INSERT INTO fantahub.legends_world_youth_cups(season,division) VALUES($1,$2) ON CONFLICT(season,division) DO NOTHING",[p.season,p.division]);
          const cupResult=await client.query("SELECT * FROM fantahub.legends_world_youth_cups WHERE season=$1 AND division=$2 FOR UPDATE",[p.season,p.division]);
          const cup=cupResult.rows[0];
          if(cup.status==='completed'){await client.query('ROLLBACK');return send(res,409,{error:'La Coppa Primavera di questa stagione è già terminata.'});}
          let round=Number(cup.current_round),participants=[],existing=await client.query('SELECT * FROM fantahub.legends_world_youth_cup_matches WHERE cup_id=$1 AND round=$2 ORDER BY match_no',[cup.id,round]);
          if(existing.rowCount){
            participants=existing.rows.map(match=>match.winner_user_id);
            if(participants.length===1){
              await client.query("UPDATE fantahub.legends_world_youth_cups SET status='completed',champion_user_id=$2,updated_at=now() WHERE id=$1",[cup.id,participants[0]]);
              const champion=await client.query('SELECT club_name FROM fantahub.legends_world_clubs WHERE user_id=$1',[participants[0]]);
              detail='Coppa Primavera conquistata da '+(champion.rows[0]?.club_name||'un club')+'. Il torneo è concluso.';
              actionCode='youth_cup_champion_'+cup.id;
            }else{
              round++;
              await client.query('UPDATE fantahub.legends_world_youth_cups SET current_round=$2,updated_at=now() WHERE id=$1',[cup.id,round]);
            }
          }else{
            const clubs=await client.query(`SELECT c.user_id,c.club_name,c.reputation,c.academy_level,
              COALESCE(round(avg(pl.overall*pl.fitness/100.0)),35)::int+round(c.academy_level*1.5)::int AS power
              FROM fantahub.legends_world_clubs c
              LEFT JOIN fantahub.legends_world_players pl ON pl.owner_user_id=c.user_id AND pl.age<=21 AND pl.injury_days=0
              WHERE c.division=$1 AND c.season=$2
                AND ($3=1 OR c.user_id=ANY(SELECT winner_user_id FROM fantahub.legends_world_youth_cup_matches WHERE cup_id=$4 AND round=$3-1))
              GROUP BY c.user_id,c.club_name,c.reputation,c.academy_level
              ORDER BY power DESC,c.reputation DESC,c.user_id ASC`,[p.division,p.season,round,cup.id]);
            if(clubs.rowCount<2){await client.query('ROLLBACK');return send(res,409,{error:'La Coppa Primavera richiede almeno due club nella tua divisione.'});}
            participants=clubs.rows;
          }
          if(participants.length>1){
            let entrants=[];
            if(existing.rowCount){
              const rows=await client.query(`SELECT c.user_id,c.club_name,c.reputation,c.academy_level,
                COALESCE(round(avg(pl.overall*pl.fitness/100.0)),35)::int+round(c.academy_level*1.5)::int AS power
                FROM fantahub.legends_world_clubs c
                LEFT JOIN fantahub.legends_world_players pl ON pl.owner_user_id=c.user_id AND pl.age<=21 AND pl.injury_days=0
                WHERE c.user_id=ANY($1::uuid[])
                GROUP BY c.user_id,c.club_name,c.reputation,c.academy_level
                ORDER BY power DESC,c.reputation DESC,c.user_id ASC`,[participants]);
              entrants=rows.rows;
            }else entrants=participants;
            const pairs=[];
            if(entrants.length%2===1){const bye=entrants.shift();pairs.push([bye,null]);}
            while(entrants.length){pairs.push([entrants.shift(),entrants.pop()]);}
            for(let index=0;index<pairs.length;index++){
              const [home,away]=pairs[index];
              if(!away){
                await client.query(`INSERT INTO fantahub.legends_world_youth_cup_matches(cup_id,round,match_no,home_user_id,home_name,away_name,home_power,winner_user_id)
                  VALUES($1,$2,$3,$4,$5,'BYE',$6,$4)`,[cup.id,round,index+1,home.user_id,home.club_name,home.power]);
                continue;
              }
              const homePower=Number(home.power),awayPower=Number(away.power);
              const homeScore=Math.max(0,Math.min(5,Math.round(1.2+(homePower-awayPower)/12+Math.random()*1.7)));
              const awayScore=Math.max(0,Math.min(5,Math.round(1.2+(awayPower-homePower)/12+Math.random()*1.7)));
              const winner=homeScore===awayScore?(Math.random()<0.5?home:away):(homeScore>awayScore?home:away);
              await client.query(`INSERT INTO fantahub.legends_world_youth_cup_matches(cup_id,round,match_no,home_user_id,away_user_id,home_name,away_name,home_power,away_power,home_score,away_score,winner_user_id)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,[cup.id,round,index+1,home.user_id,away.user_id,home.club_name,away.club_name,homePower,awayPower,homeScore,awayScore,winner.user_id]);
              await client.query('UPDATE fantahub.legends_world_clubs SET coins=coins+60,updated_at=now() WHERE user_id=$1',[winner.user_id]);
              await client.query('UPDATE fantahub.legends_world_clubs SET coins=coins+25,updated_at=now() WHERE user_id=$1',[winner.user_id===home.user_id?away.user_id:home.user_id]);
            }
            const winners=await client.query('SELECT winner_user_id FROM fantahub.legends_world_youth_cup_matches WHERE cup_id=$1 AND round=$2 ORDER BY match_no',[cup.id,round]);
            if(winners.rowCount===1){
              const championId=winners.rows[0].winner_user_id;
              await client.query("UPDATE fantahub.legends_world_youth_cups SET status='completed',champion_user_id=$2,updated_at=now() WHERE id=$1",[cup.id,championId]);
              await client.query('UPDATE fantahub.legends_world_clubs SET coins=coins+150,reputation=reputation+10,updated_at=now() WHERE user_id=$1',[championId]);
              const champion=await client.query('SELECT club_name FROM fantahub.legends_world_clubs WHERE user_id=$1',[championId]);
              detail='Coppa Primavera conquistata da '+(champion.rows[0]?.club_name||'un club')+'. Premio campione: 150 monete e 10 reputazione.';
              actionCode='youth_cup_champion_'+cup.id;
            }else{
              await client.query('UPDATE fantahub.legends_world_youth_cups SET current_round=$2,updated_at=now() WHERE id=$1',[cup.id,round+1]);
              detail='Coppa Primavera: turno '+round+' completato. '+winners.rowCount+' club qualificati. Il tabellone condiviso è pronto per il turno successivo.';
              actionCode='youth_cup_'+cup.id+'_round_'+round;
            }
          }else if(!detail){
            detail='Coppa Primavera: turno '+round+' completato.';
            actionCode='youth_cup_'+cup.id+'_round_'+round;
          }
        }else if(action==='challenge'){
          const opponentId=String(body.opponentUserId||''),tactic=String(body.tactic||'balanced'),validTactics=['balanced','attack','defence','possession','counter'];
          if(!/^[0-9a-f-]{36}$/i.test(opponentId)||opponentId===user.id){await client.query('ROLLBACK');return send(res,400,{error:'Seleziona un manager valido da sfidare.'});}
          if(!validTactics.includes(tactic)){await client.query('ROLLBACK');return send(res,400,{error:'Tattica non riconosciuta.'});}
          const opponent=await client.query('SELECT c.user_id,c.club_name FROM fantahub.legends_world_clubs c WHERE c.user_id=$1',[opponentId]);
          if(!opponent.rowCount){await client.query('ROLLBACK');return send(res,404,{error:'Questo manager non ha ancora creato il proprio club Legends.'});}
          const existing=await client.query("SELECT 1 FROM fantahub.legends_world_challenges WHERE status='pending' AND ((challenger_id=$1 AND opponent_id=$2) OR (challenger_id=$2 AND opponent_id=$1))",[user.id,opponentId]);
          if(existing.rowCount){await client.query('ROLLBACK');return send(res,409,{error:'Esiste già una sfida in attesa tra questi due club.'});}
          const created=await client.query('INSERT INTO fantahub.legends_world_challenges(challenger_id,opponent_id,challenger_tactic) VALUES($1,$2,$3) RETURNING id',[user.id,opponentId,tactic]);
          detail='Sfida inviata a '+opponent.rows[0].club_name+'. In attesa della risposta del manager.';
          actionCode='challenge_'+created.rows[0].id;
        }else if(action==='respond_challenge'){
          const challengeId=String(body.challengeId||''),accept=body.accept===true;
          const challenge=await client.query("SELECT * FROM fantahub.legends_world_challenges WHERE id=$1 AND opponent_id=$2 AND status='pending' FOR UPDATE",[challengeId,user.id]);
          if(!challenge.rowCount){await client.query('ROLLBACK');return send(res,404,{error:'Sfida non trovata o già gestita.'});}
          const ch=challenge.rows[0];
          if(!accept){
            await client.query("UPDATE fantahub.legends_world_challenges SET status='declined',resolved_at=now() WHERE id=$1",[challengeId]);
            detail='Hai rifiutato la sfida di un altro manager.';actionCode='challenge_declined_'+challengeId;
          }else{
            const challengerResult=await client.query('SELECT * FROM fantahub.legends_world_clubs WHERE user_id=$1 FOR UPDATE',[ch.challenger_id]);
            if(!challengerResult.rowCount){await client.query('ROLLBACK');return send(res,404,{error:'Il club sfidante non è più disponibile.'});}
            const challenger=challengerResult.rows[0],tactics={balanced:{label:'Equilibrio',bonus:x=>0},attack:{label:'Attacco totale',bonus:x=>Number(x.a)*0.8+Number(x.c)*0.25},defence:{label:'Blocco difensivo',bonus:x=>Number(x.p)*0.6+Number(x.d)*0.55},possession:{label:'Possesso palla',bonus:x=>Number(x.c)*0.7+Number(x.d)*0.2},counter:{label:'Contropiede',bonus:x=>Number(x.a)*0.6+Number(x.d)*0.35}};
            const opponentTactic=String(body.tactic||'balanced');
            if(!tactics[opponentTactic]){await client.query('ROLLBACK');return send(res,400,{error:'Tattica non riconosciuta.'});}
            const [challengerSquad,opponentSquad]=await Promise.all([
              client.query("SELECT count(*)::int AS n,COALESCE(avg(overall*fitness/100.0),0)::numeric AS avg_power,count(*) FILTER(WHERE role='P')::int AS p,count(*) FILTER(WHERE role='D')::int AS d,count(*) FILTER(WHERE role='C')::int AS c,count(*) FILTER(WHERE role='A')::int AS a FROM fantahub.legends_world_players WHERE owner_user_id=$1 AND injury_days=0",[ch.challenger_id]),
              client.query("SELECT count(*)::int AS n,COALESCE(avg(overall*fitness/100.0),0)::numeric AS avg_power,count(*) FILTER(WHERE role='P')::int AS p,count(*) FILTER(WHERE role='D')::int AS d,count(*) FILTER(WHERE role='C')::int AS c,count(*) FILTER(WHERE role='A')::int AS a FROM fantahub.legends_world_players WHERE owner_user_id=$1 AND injury_days=0",[user.id])
            ]);
            if(Number(challengerSquad.rows[0].n)<11||Number(opponentSquad.rows[0].n)<11){await client.query('ROLLBACK');return send(res,409,{error:'Entrambi i club devono avere almeno 11 calciatori disponibili.'});}
            const [challengerStaff,opponentStaff]=await Promise.all([client.query('SELECT staff_role,level FROM fantahub.legends_world_staff WHERE user_id=$1',[ch.challenger_id]),client.query('SELECT staff_role,level FROM fantahub.legends_world_staff WHERE user_id=$1',[user.id])]),challengerStaffRoles=new Set(challengerStaff.rows.map(x=>x.staff_role)),opponentStaffRoles=new Set(opponentStaff.rows.map(x=>x.staff_role));
            const challengerCoachLevel=Number(challengerStaff.rows.find(x=>x.staff_role==='coach')?.level||0),opponentCoachLevel=Number(opponentStaff.rows.find(x=>x.staff_role==='coach')?.level||0);
            const challengerPower=Math.round(Number(challengerSquad.rows[0].avg_power)+Number(challenger.stadium_level)*1.5+Number(challenger.training_level)+Math.round(tactics[ch.challenger_tactic].bonus(challengerSquad.rows[0]))+challengerCoachLevel*2),opponentPower=Math.round(Number(opponentSquad.rows[0].avg_power)+Number(p.stadium_level)*1.5+Number(p.training_level)+Math.round(tactics[opponentTactic].bonus(opponentSquad.rows[0]))+opponentCoachLevel*2)
            const challengerScore=Math.max(0,Math.min(5,Math.round(1.25+(challengerPower-opponentPower)/13+Math.random()*1.6))),opponentScore=Math.max(0,Math.min(5,Math.round(1.2+(opponentPower-challengerPower)/13+Math.random()*1.6)));
            const challengerOutcome=challengerScore>opponentScore?'W':challengerScore===opponentScore?'D':'L',opponentOutcome=challengerOutcome==='W'?'L':challengerOutcome==='L'?'W':'D';
            const challengerCoins=(challengerOutcome==='W'?180:challengerOutcome==='D'?110:60)+Number(challenger.stadium_level)*5,opponentCoins=(opponentOutcome==='W'?180:opponentOutcome==='D'?110:60)+Number(p.stadium_level)*5;
            const challengerRep=challengerOutcome==='W'?28:challengerOutcome==='D'?15:7,opponentRep=opponentOutcome==='W'?28:opponentOutcome==='D'?15:7;
            const nextChallengerRep=Number(challenger.reputation)+challengerRep,nextOpponentRep=Number(p.reputation)+opponentRep;
            const divisionFor=rep=>rep>=5000?'Elite':rep>=2500?'Gold':rep>=1000?'Silver':'Bronze';
            await client.query('UPDATE fantahub.legends_world_clubs SET coins=coins+$2,reputation=$3,level=$4,division=$5,updated_at=now() WHERE user_id=$1',[ch.challenger_id,challengerCoins,nextChallengerRep,Math.floor(nextChallengerRep/100)+1,divisionFor(nextChallengerRep)]);
            coinsDelta=opponentCoins;repDelta=opponentRep;
            await client.query("UPDATE fantahub.legends_world_challenges SET status='completed',opponent_tactic=$2,challenger_score=$3,opponent_score=$4,resolved_at=now() WHERE id=$1",[challengeId,opponentTactic,challengerScore,opponentScore]);
            const challengerDay=await client.query("SELECT count(*)::int AS n FROM fantahub.legends_world_matches WHERE user_id=$1 AND season=$2 AND match_type='challenge'",[ch.challenger_id,challenger.season]),opponentDay=await client.query("SELECT count(*)::int AS n FROM fantahub.legends_world_matches WHERE user_id=$1 AND season=$2 AND match_type='challenge'",[user.id,p.season]);
            await client.query("INSERT INTO fantahub.legends_world_matches(user_id,season,match_type,matchday,opponent_user_id,opponent_name,own_power,opponent_power,home_score,away_score,outcome,coins_delta,reputation_delta) VALUES($1,$2,'challenge',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",[ch.challenger_id,challenger.season,Number(challengerDay.rows[0].n)+1,user.id,p.club_name,challengerPower,opponentPower,challengerScore,opponentScore,challengerOutcome,challengerCoins,challengerRep]);
            await client.query("INSERT INTO fantahub.legends_world_matches(user_id,season,match_type,matchday,opponent_user_id,opponent_name,own_power,opponent_power,home_score,away_score,outcome,coins_delta,reputation_delta) VALUES($1,$2,'challenge',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",[user.id,p.season,Number(opponentDay.rows[0].n)+1,ch.challenger_id,challenger.club_name,opponentPower,challengerPower,opponentScore,challengerScore,opponentOutcome,opponentCoins,opponentRep]);
            await client.query('UPDATE fantahub.legends_world_players SET fitness=GREATEST(45,fitness-$2),injury_days=GREATEST(0,injury_days-1) WHERE owner_user_id=$1',[ch.challenger_id,challengerStaffRoles.has('fitness')?4:7]);
            await client.query('UPDATE fantahub.legends_world_players SET fitness=GREATEST(45,fitness-$2),injury_days=GREATEST(0,injury_days-1) WHERE owner_user_id=$1',[user.id,opponentStaffRoles.has('fitness')?4:7]);
            const challengerDetail='Sfida contro '+p.club_name+': '+challenger.club_name+' '+challengerScore+'-'+opponentScore+' '+p.club_name+'. '+(challengerOutcome==='W'?'Vittoria':challengerOutcome==='D'?'Pareggio':'Sconfitta')+'.';
            detail='Sfida manageriale contro '+challenger.club_name+': '+p.club_name+' '+opponentScore+'-'+challengerScore+' '+challenger.club_name+'. Tattica: '+tactics[opponentTactic].label+'. '+(opponentOutcome==='W'?'Vittoria':opponentOutcome==='D'?'Pareggio':'Sconfitta')+'.';
            await client.query('INSERT INTO fantahub.legends_world_actions(user_id,action_code,detail,coins_delta,reputation_delta) VALUES($1,$2,$3,$4,$5)',[ch.challenger_id,'challenge_result_'+challengeId,challengerDetail,challengerCoins,challengerRep]);
            actionCode='challenge_accept_'+challengeId;
          }
        }else if(action==='rename'){
          const name=String(body.clubName||'').trim();
          if(name.length<2||name.length>40){await client.query('ROLLBACK');return send(res,400,{error:'Il nome del club deve contenere da 2 a 40 caratteri.'});}
          await client.query('UPDATE fantahub.legends_world_clubs SET club_name=$2,updated_at=now() WHERE user_id=$1',[user.id,name]);
          detail='Il club ora si chiama '+name+'.';actionCode='rename';
        }else if(action==='train'){
          const done=await client.query("SELECT 1 FROM fantahub.legends_world_actions WHERE user_id=$1 AND action_code='train' AND action_day=CURRENT_DATE",[user.id]);
          if(done.rowCount){await client.query('ROLLBACK');return send(res,409,{error:'Hai già svolto l’allenamento quotidiano.'});}
          if(Number(p.coins)<25){await client.query('ROLLBACK');return send(res,409,{error:'Servono 25 monete per allenare la squadra.'});}
          const requestedPlayer=String(body.playerId||'');
          const target=requestedPlayer
            ? await client.query('SELECT id,player_name,overall,potential FROM fantahub.legends_world_players WHERE id=$1 AND owner_user_id=$2 AND injury_days=0 FOR UPDATE',[requestedPlayer,user.id])
            : await client.query('SELECT id,player_name,overall,potential FROM fantahub.legends_world_players WHERE owner_user_id=$1 AND injury_days=0 ORDER BY fitness ASC,overall ASC LIMIT 1 FOR UPDATE',[user.id]);
          if(!target.rowCount){await client.query('ROLLBACK');return send(res,404,{error:'Calciatore non disponibile nella tua rosa o attualmente infortunato.'});}
          const fitnessStaff=await client.query("SELECT level FROM fantahub.legends_world_staff WHERE user_id=$1 AND staff_role='fitness'",[user.id]),fitnessGain=fitnessStaff.rowCount?Math.min(40,15+5*Number(fitnessStaff.rows[0].level)):15;
          const developmentGain=Math.min(3,1+Math.floor((Number(p.training_level)-1)/7)),overallGain=Math.min(developmentGain,Math.max(0,Number(target.rows[0].potential)-Number(target.rows[0].overall)));
          await client.query('UPDATE fantahub.legends_world_players SET fitness=LEAST(100,fitness+$2),overall=LEAST(potential,overall+$3) WHERE id=$1',[target.rows[0].id,fitnessGain,overallGain]);
          coinsDelta=-25;repDelta=5;detail='Allenamento mirato: '+target.rows[0].player_name+' ha recuperato '+fitnessGain+' punti fitness'+(overallGain?' e guadagnato +'+overallGain+' OVR (potenziale '+target.rows[0].potential+').':' e ha già raggiunto il proprio potenziale.')+' +5 reputazione.';
          actionCode='train';
        }else if(action==='scout'){
          const playerId=String(body.playerId||'');
          const daily=await client.query("SELECT 1 FROM fantahub.legends_world_actions WHERE user_id=$1 AND action_code='scout' AND action_day=CURRENT_DATE",[user.id]);
          if(daily.rowCount){await client.query('ROLLBACK');return send(res,409,{error:'Hai già completato una sessione di scouting oggi. Torna domani per approfondire un altro talento.'});}
          const target=await client.query('SELECT id,player_name,role,age,overall,potential,market_value FROM fantahub.legends_world_players WHERE id=$1 AND owner_user_id IS NULL FOR UPDATE',[playerId]);
          if(!target.rowCount){await client.query('ROLLBACK');return send(res,404,{error:'Il calciatore non è più disponibile sul mercato.'});}
          const previousReport=await client.query('SELECT report_level FROM fantahub.legends_world_scout_reports WHERE user_id=$1 AND player_id=$2 FOR UPDATE',[user.id,playerId]);
          const reportLevel=Math.min(3,Number(previousReport.rows[0]?.report_level||0)+1);
          const scoutStaff=await client.query("SELECT level FROM fantahub.legends_world_staff WHERE user_id=$1 AND staff_role='scout'",[user.id]);
          const cost=Math.max(15,70-Number(p.scouting_level)*2-(scoutStaff.rowCount?15*Number(scoutStaff.rows[0].level):0));
          if(Number(p.coins)<cost){await client.query('ROLLBACK');return send(res,409,{error:'Monete insufficienti: servono '+cost+' per la sessione di scouting.'});}
          await client.query(`INSERT INTO fantahub.legends_world_scout_reports(user_id,player_id,report_level,scouted_at) VALUES($1,$2,$3,now())
            ON CONFLICT(user_id,player_id) DO UPDATE SET report_level=EXCLUDED.report_level,scouted_at=now()`,[user.id,playerId,reportLevel]);
          coinsDelta=-cost;repDelta=3;actionCode='scout';
          const potentialMin=Math.max(Number(target.rows[0].overall),Number(target.rows[0].potential)-(reportLevel===1?12:reportLevel===2?6:0));
          const potentialMax=Math.min(99,Number(target.rows[0].potential)+(reportLevel===1?4:reportLevel===2?2:0));
          detail='Scouting '+target.rows[0].player_name+': rapporto livello '+reportLevel+'/3. Potenziale '+(reportLevel===3?String(Number(target.rows[0].potential)):potentialMin+'–'+potentialMax)+' · '+cost+' monete. '+(reportLevel===3?'Valutazione completa verificata.':'Il rapporto è ancora parziale: altre osservazioni aumenteranno la precisione.');
        }else if(action==='fire_staff'){
          const role=String(body.role||''),member=await client.query('SELECT id,staff_name,weekly_wage FROM fantahub.legends_world_staff WHERE user_id=$1 AND staff_role=$2 FOR UPDATE',[user.id,role]);
          if(!member.rowCount){await client.query('ROLLBACK');return send(res,404,{error:'Questo contratto non è attivo.'});}
          await client.query('DELETE FROM fantahub.legends_world_staff WHERE id=$1',[member.rows[0].id]);
          detail='Contratto risolto: '+member.rows[0].staff_name+'. Da oggi non verranno più addebitati stipendi.';actionCode='fire_staff_'+role;
        }else if(action==='upgrade_staff'){
          const role=String(body.role||''),member=await client.query('SELECT id,staff_name,staff_role,level,weekly_wage FROM fantahub.legends_world_staff WHERE user_id=$1 AND staff_role=$2 FOR UPDATE',[user.id,role]);
          if(!member.rowCount){await client.query('ROLLBACK');return send(res,404,{error:'Questa figura dello staff non è presente nel club.'});}
          const current=member.rows[0],level=Number(current.level),cost=350*level;
          if(level>=10){await client.query('ROLLBACK');return send(res,409,{error:'Questa figura dello staff ha già raggiunto il livello massimo.'});}
          if(Number(p.coins)<cost){await client.query('ROLLBACK');return send(res,409,{error:'Servono '+cost+' monete per migliorare '+current.staff_name+'.'});}
          const nextWage=Math.max(Number(current.weekly_wage)+5,Math.ceil(Number(current.weekly_wage)*1.2));
          await client.query('UPDATE fantahub.legends_world_staff SET level=level+1,weekly_wage=$2 WHERE id=$1',[current.id,nextWage]);
          coinsDelta=-cost;repDelta=5;detail=current.staff_name+' promosso al livello '+(level+1)+'. Stipendio settimanale aggiornato: '+nextWage+' monete.';actionCode='upgrade_staff_'+role;
        }else if(action==='hire_staff'){
          const role=String(body.role||''),staffTypes={coach:{name:'Allenatore tattico',cost:650,wage:30},scout:{name:'Direttore scouting',cost:550,wage:25},doctor:{name:'Medico sociale',cost:500,wage:25},fitness:{name:'Preparatore atletico',cost:600,wage:30}},staffType=staffTypes[role];
          if(!staffType){await client.query('ROLLBACK');return send(res,400,{error:'Ruolo dello staff non riconosciuto.'});}
          const hiredToday=await client.query('SELECT 1 FROM fantahub.legends_world_actions WHERE user_id=$1 AND action_code=$2 AND action_day=CURRENT_DATE',[user.id,'hire_'+role]);
          if(hiredToday.rowCount){await client.query('ROLLBACK');return send(res,409,{error:'Hai già ingaggiato questa figura oggi. Potrai riassumerla domani.'});}
          const exists=await client.query('SELECT 1 FROM fantahub.legends_world_staff WHERE user_id=$1 AND staff_role=$2',[user.id,role]);
          if(exists.rowCount){await client.query('ROLLBACK');return send(res,409,{error:'Hai già ingaggiato questa figura dello staff.'});}
          if(Number(p.coins)<staffType.cost){await client.query('ROLLBACK');return send(res,409,{error:'Servono '+staffType.cost+' monete per ingaggiare '+staffType.name+'.'});}
          await client.query('INSERT INTO fantahub.legends_world_staff(user_id,staff_role,staff_name,weekly_wage) VALUES($1,$2,$3,$4)',[user.id,role,staffType.name,staffType.wage]);
          coinsDelta=-staffType.cost;repDelta=4;detail='Nuovo ingaggio: '+staffType.name+'. Il suo ruolo migliorerà la gestione del club.';actionCode='hire_'+role;
        }else if(action==='academy'){
          const done=await client.query("SELECT 1 FROM fantahub.legends_world_actions WHERE user_id=$1 AND action_code='academy' AND action_day=CURRENT_DATE",[user.id]);
          if(done.rowCount){await client.query('ROLLBACK');return send(res,409,{error:'Hai già promosso un giovane oggi.'});}
          const size=await client.query('SELECT count(*)::int AS n FROM fantahub.legends_world_players WHERE owner_user_id=$1',[user.id]);
          if(Number(size.rows[0].n)>=25){await client.query('ROLLBACK');return send(res,409,{error:'Rosa completa: libera un posto prima di promuovere un giovane.'});}
          const prospect=await client.query('SELECT id,player_name,role,age,overall,potential,market_value FROM fantahub.legends_world_players WHERE owner_user_id IS NULL AND age<=21 AND potential-overall>=10 ORDER BY potential DESC,overall ASC LIMIT 1 FOR UPDATE');
          if(!prospect.rowCount){await client.query('ROLLBACK');return send(res,409,{error:'Al momento non ci sono giovani talenti disponibili.'});}
          const x=prospect.rows[0],scout=await client.query("SELECT level FROM fantahub.legends_world_staff WHERE user_id=$1 AND staff_role='scout'",[user.id]),cost=Math.max(50,240-(Number(p.academy_level)-1)*10-(scout.rowCount?40*Number(scout.rows[0].level):0));
          if(Number(p.coins)<cost){await client.query('ROLLBACK');return send(res,409,{error:'Servono '+cost+' monete per promuovere il giovane.'});}
          await client.query('UPDATE fantahub.legends_world_players SET owner_user_id=$2 WHERE id=$1',[x.id,user.id]);
          coinsDelta=-cost;repDelta=6;detail='Accademia: promosso '+x.player_name+', '+x.age+' anni, '+x.role+', OVR '+x.overall+' e POT '+x.potential+'. Costo '+cost+' monete.';actionCode='academy';
        }else if(action==='youth_development'){
          const done=await client.query("SELECT 1 FROM fantahub.legends_world_actions WHERE user_id=$1 AND action_code='youth_development' AND action_day=CURRENT_DATE",[user.id]);
          if(done.rowCount){await client.query('ROLLBACK');return send(res,409,{error:'Hai già svolto lo sviluppo giovani oggi.'});}
          const playerId=String(body.playerId||'');
          const youth=await client.query('SELECT id,player_name,age,overall,potential,fitness FROM fantahub.legends_world_players WHERE id=$1 AND owner_user_id=$2 AND age<=21 AND overall<potential AND injury_days=0 FOR UPDATE',[playerId,user.id]);
          if(!youth.rowCount){await client.query('ROLLBACK');return send(res,404,{error:'Seleziona un giovane della tua rosa, disponibile e con margine di crescita.'});}
          const academyLevel=Number(p.academy_level),scout=await client.query("SELECT level FROM fantahub.legends_world_staff WHERE user_id=$1 AND staff_role='scout'",[user.id]);
          const cost=Math.max(25,90-(academyLevel-1)*3-(scout.rowCount?10*Number(scout.rows[0].level):0));
          if(Number(p.coins)<cost){await client.query('ROLLBACK');return send(res,409,{error:'Monete insufficienti: servono '+cost+' per il programma di sviluppo.'});}
          const gain=Math.min(Number(youth.rows[0].potential)-Number(youth.rows[0].overall),1+Math.floor((academyLevel-1)/5));
          await client.query('UPDATE fantahub.legends_world_players SET overall=LEAST(potential,overall+$2),fitness=GREATEST(80,fitness-3) WHERE id=$1',[playerId,gain]);
          coinsDelta=-cost;repDelta=4;detail='Programma giovani: '+youth.rows[0].player_name+' ('+youth.rows[0].age+' anni) ha migliorato l’OVR di +'+gain+' grazie al lavoro dell’accademia livello '+academyLevel+'. Costo '+cost+' monete.';actionCode='youth_development';
        }else if(action==='prevention'){
          const done=await client.query("SELECT 1 FROM fantahub.legends_world_actions WHERE user_id=$1 AND action_code='prevention' AND action_day=CURRENT_DATE",[user.id]);
          if(done.rowCount){await client.query('ROLLBACK');return send(res,409,{error:'Il programma di prevenzione è già attivo per oggi.'});}
          const cost=Math.max(35,90-Number(p.medical_level)*5);
          if(Number(p.coins)<cost){await client.query('ROLLBACK');return send(res,409,{error:'Servono '+cost+' monete per il programma di prevenzione.'});}
          await client.query('UPDATE fantahub.legends_world_clubs SET injury_prevention_until=GREATEST(COALESCE(injury_prevention_until,CURRENT_DATE),CURRENT_DATE)+3 WHERE user_id=$1',[user.id]);
          coinsDelta=-cost;repDelta=3;detail='Prevenzione infortuni attivata per i prossimi tre giorni. Il rischio di nuovi stop sarà ridotto del 50%. Costo '+cost+' monete.';actionCode='prevention';
        }else if(action==='rehab'){
          const playerId=String(body.playerId||''),target=await client.query('SELECT id,player_name,injury_days,injury_severity,rehab_progress FROM fantahub.legends_world_players WHERE id=$1 AND owner_user_id=$2 AND injury_days>0 FOR UPDATE',[playerId,user.id]);
          if(!target.rowCount){await client.query('ROLLBACK');return send(res,404,{error:'Seleziona un calciatore infortunato della tua rosa.'});}
          const actionKey='rehab_'+playerId,done=await client.query('SELECT 1 FROM fantahub.legends_world_actions WHERE user_id=$1 AND action_code=$2 AND action_day=CURRENT_DATE',[user.id,actionKey]);
          if(done.rowCount){await client.query('ROLLBACK');return send(res,409,{error:'Hai già svolto la riabilitazione di questo calciatore oggi.'});}
          const doctor=await client.query("SELECT level FROM fantahub.legends_world_staff WHERE user_id=$1 AND staff_role='doctor'",[user.id]),doctorLevel=Number(doctor.rows[0]?.level||0);
          const cost=Math.max(15,35+Number(target.rows[0].injury_days)*5-doctorLevel*5),gain=Math.min(100-Number(target.rows[0].rehab_progress),20+Number(p.medical_level)*5+doctorLevel*10);
          if(Number(p.coins)<cost){await client.query('ROLLBACK');return send(res,409,{error:'Servono '+cost+' monete per la seduta di riabilitazione.'});}
          const progress=Number(target.rows[0].rehab_progress)+gain,daysReduction=progress>=100?1:0,newDays=Math.max(0,Number(target.rows[0].injury_days)-daysReduction);
          await client.query("UPDATE fantahub.legends_world_players SET injury_days=$2,rehab_progress=$3,injury_severity=CASE WHEN $2=0 THEN 'none' ELSE injury_severity END,injury_type=CASE WHEN $2=0 THEN '' ELSE injury_type END WHERE id=$1",[playerId,newDays,daysReduction?0:progress]);
          coinsDelta=-cost;repDelta=2;detail='Riabilitazione: '+target.rows[0].player_name+' ha completato +'+gain+'% del programma'+(daysReduction?' e recuperato un giorno di prognosi.':' di recupero.')+' Costo '+cost+' monete.';actionCode=actionKey;
        }else if(action==='early_return'){
          const playerId=String(body.playerId||''),target=await client.query('SELECT id,player_name,injury_days,injury_severity,rehab_progress FROM fantahub.legends_world_players WHERE id=$1 AND owner_user_id=$2 AND injury_days BETWEEN 1 AND 2 FOR UPDATE',[playerId,user.id]);
          if(!target.rowCount){await client.query('ROLLBACK');return send(res,409,{error:'Il rientro anticipato è disponibile solo negli ultimi due giorni di prognosi.'});}
          const doctor=await client.query("SELECT level FROM fantahub.legends_world_staff WHERE user_id=$1 AND staff_role='doctor'",[user.id]),doctorLevel=Number(doctor.rows[0]?.level||0);
          const relapseRisk=Math.max(0.05,0.3-Number(p.medical_level)*0.01-doctorLevel*0.03-Number(target.rows[0].rehab_progress)*0.001);
          if(Math.random()<relapseRisk){
            const extraDays=3+Math.ceil((100-Number(target.rows[0].rehab_progress))/25);
            await client.query("UPDATE fantahub.legends_world_players SET injury_days=injury_days+$2,injury_severity='moderate',injury_type='Ricaduta: '||injury_type,rehab_progress=0 WHERE id=$1",[playerId,extraDays]);
            detail='Rientro anticipato non riuscito: '+target.rows[0].player_name+' ha avuto una ricaduta. Nuova prognosi: '+(Number(target.rows[0].injury_days)+extraDays)+' giorni. Il recupero non era completo.';
          }else{
            await client.query("UPDATE fantahub.legends_world_players SET injury_days=0,injury_severity='none',injury_type='',rehab_progress=0 WHERE id=$1",[playerId]);
            detail='Rientro anticipato autorizzato per '+target.rows[0].player_name+'. Il programma di riabilitazione e lo staff medico hanno ridotto il rischio.';
          }
          repDelta=1;actionCode='early_return_'+playerId;
        }else if(action==='recover'){
          const done=await client.query("SELECT 1 FROM fantahub.legends_world_actions WHERE user_id=$1 AND action_code='recover' AND action_day=CURRENT_DATE",[user.id]);
          if(done.rowCount){await client.query('ROLLBACK');return send(res,409,{error:'Hai già gestito un recupero medico oggi.'});}
          const injured=await client.query('SELECT id,player_name,injury_days FROM fantahub.legends_world_players WHERE owner_user_id=$1 AND injury_days>0 ORDER BY injury_days DESC LIMIT 1 FOR UPDATE',[user.id]);
          if(!injured.rowCount){await client.query('ROLLBACK');return send(res,409,{error:'Non ci sono calciatori infortunati da trattare.'});}
          const x=injured.rows[0],doctor=await client.query("SELECT level FROM fantahub.legends_world_staff WHERE user_id=$1 AND staff_role='doctor'",[user.id]),doctorLevel=Number(doctor.rows[0]?.level||0),cost=Math.max(30,60+Number(x.injury_days)*25-doctorLevel*15),recovery=1+Math.floor((Number(p.medical_level)-1)/5)+doctorLevel;
          if(Number(p.coins)<cost){await client.query('ROLLBACK');return send(res,409,{error:'Servono '+cost+' monete per il trattamento medico.'});}
          await client.query("UPDATE fantahub.legends_world_players SET injury_days=GREATEST(0,injury_days-$2),injury_severity=CASE WHEN injury_days<=$2 THEN 'none' ELSE injury_severity END,injury_type=CASE WHEN injury_days<=$2 THEN '' ELSE injury_type END,rehab_progress=CASE WHEN injury_days<=$2 THEN 0 ELSE rehab_progress END WHERE id=$1",[x.id,recovery]);
          coinsDelta=-cost;repDelta=2;detail='Staff medico: trattamento per '+x.player_name+'. Recuperati '+recovery+' giorni di prognosi per '+cost+' monete.';actionCode='recover';
        }else if(action==='upgrade'){
          const facility=String(body.facility||''),columns={stadium:'stadium_level',academy:'academy_level',training:'training_level',medical:'medical_level',scouting:'scouting_level'},column=columns[facility];
          if(!column){await client.query('ROLLBACK');return send(res,400,{error:'Struttura non riconosciuta.'});}
          const level=Number(p[column]),cost=250+level*250;
          if(level>=20){await client.query('ROLLBACK');return send(res,409,{error:'Questa struttura è già al livello massimo.'});}
          if(Number(p.coins)<cost){await client.query('ROLLBACK');return send(res,409,{error:'Monete insufficienti. Servono '+cost+' monete.'});}
          await client.query('UPDATE fantahub.legends_world_clubs SET coins=coins-$2,'+column+'='+column+'+1,updated_at=now() WHERE user_id=$1',[user.id,cost]);
          coinsDelta=-cost;repDelta=8;detail='Struttura '+facility+' potenziata al livello '+(level+1)+'.';actionCode='upgrade_'+facility;
        }else if(action==='buy'){
          const id=String(body.playerId||''),player=await client.query('SELECT * FROM fantahub.legends_world_players WHERE id=$1 AND owner_user_id IS NULL FOR UPDATE',[id]);
          if(!player.rowCount){await client.query('ROLLBACK');return send(res,409,{error:'Questo talento non è più disponibile sul mercato.'});}
          const size=await client.query('SELECT count(*)::int AS n FROM fantahub.legends_world_players WHERE owner_user_id=$1',[user.id]);
          if(Number(size.rows[0].n)>=25){await client.query('ROLLBACK');return send(res,409,{error:'Rosa completa: massimo 25 calciatori.'});}
          const x=player.rows[0],cost=Number(x.market_value);
          if(Number(p.coins)<cost){await client.query('ROLLBACK');return send(res,409,{error:'Monete insufficienti: servono '+cost+'.'});}
          await client.query('UPDATE fantahub.legends_world_players SET owner_user_id=$2 WHERE id=$1',[id,user.id]);
          coinsDelta=-cost;repDelta=2;detail='Acquistato '+x.player_name+' ('+x.role+') per '+cost+' monete.';actionCode='buy_'+id;
        }else if(action==='sell'){
          const id=String(body.playerId||''),player=await client.query('SELECT * FROM fantahub.legends_world_players WHERE id=$1 AND owner_user_id=$2 FOR UPDATE',[id,user.id]);
          if(!player.rowCount){await client.query('ROLLBACK');return send(res,404,{error:'Calciatore non trovato nella tua rosa.'});}
          const x=player.rows[0],earn=Math.floor(Number(x.market_value)*0.7);
          await client.query('UPDATE fantahub.legends_world_players SET owner_user_id=NULL,fitness=100,injury_days=0 WHERE id=$1',[id]);
          coinsDelta=earn;repDelta=-1;detail='Ceduto '+x.player_name+' al mercato per '+earn+' monete.';actionCode='sell_'+id;
        }else if(action==='match'){
          const done=await client.query("SELECT 1 FROM fantahub.legends_world_actions WHERE user_id=$1 AND action_code='match' AND action_day=CURRENT_DATE",[user.id]);
          if(done.rowCount){await client.query('ROLLBACK');return send(res,409,{error:'Hai già giocato la partita di campionato di oggi.'});}
          const tactic=String(body.tactic||'balanced'),tactics={balanced:{label:'Equilibrio',bonus:()=>0},attack:{label:'Attacco totale',bonus:x=>Number(x.a)*0.8+Number(x.c)*0.25},defence:{label:'Blocco difensivo',bonus:x=>Number(x.p)*0.6+Number(x.d)*0.55},possession:{label:'Possesso palla',bonus:x=>Number(x.c)*0.7+Number(x.d)*0.2},counter:{label:'Contropiede',bonus:x=>Number(x.a)*0.6+Number(x.d)*0.35}};
          if(!tactics[tactic]){await client.query('ROLLBACK');return send(res,400,{error:'Tattica non riconosciuta.'});}
          const squad=await client.query("SELECT count(*)::int AS n,COALESCE(avg(overall*fitness/100.0),0)::numeric AS avg_power,count(*) FILTER(WHERE role='P')::int AS p,count(*) FILTER(WHERE role='D')::int AS d,count(*) FILTER(WHERE role='C')::int AS c,count(*) FILTER(WHERE role='A')::int AS a FROM fantahub.legends_world_players WHERE owner_user_id=$1 AND injury_days=0",[user.id]);
          if(Number(squad.rows[0].n)<11&&!scheduledMatch){await client.query('ROLLBACK');return send(res,409,{error:'Servono almeno 11 calciatori disponibili per giocare.'});}
          const tacticalBonus=Math.round(tactics[tactic].bonus(squad.rows[0])),staff=await client.query('SELECT staff_role FROM fantahub.legends_world_staff WHERE user_id=$1',[user.id]),staffRoles=new Set(staff.rows.map(x=>x.staff_role)),coachBonus=Number((await client.query("SELECT level FROM fantahub.legends_world_staff WHERE user_id=$1 AND staff_role='coach'",[user.id])).rows[0]?.level||0)*2,ownPower=Math.round(Number(squad.rows[0].avg_power)+Number(p.stadium_level)*1.5+Number(p.training_level)+tacticalBonus+coachBonus-Math.max(0,11-Number(squad.rows[0].n))*2);
          const previous=await client.query("SELECT count(*)::int AS n FROM fantahub.legends_world_matches WHERE user_id=$1 AND season=$2 AND match_type='league'",[user.id,p.season]);
          const matchday=Number(previous.rows[0].n)+1,fixture=await client.query('SELECT opponent_name,opponent_power,is_home FROM fantahub.legends_world_fixtures WHERE user_id=$1 AND season=$2 AND matchday=$3',[user.id,p.season,matchday]);
          if(!fixture.rowCount){await client.query('ROLLBACK');return send(res,409,{error:'Calendario non disponibile per questa giornata.'});}
          let opponentName=fixture.rows[0].opponent_name,opponentPower=Number(fixture.rows[0].opponent_power),opponentUserId=null,opponentClub=null,opponentStaffRoles=new Set();
          const candidate=await client.query("SELECT c.* FROM fantahub.legends_world_clubs c WHERE c.user_id<>$1 AND c.division=$2 AND c.season=$3 AND c.club_name=$5 AND (SELECT count(*) FROM fantahub.legends_world_matches m WHERE m.user_id=c.user_id AND m.season=c.season AND m.match_type='league')=$4 AND EXISTS(SELECT 1 FROM fantahub.legends_world_fixtures f WHERE f.user_id=c.user_id AND f.season=c.season AND f.matchday=$4+1 AND f.opponent_name=$6) AND NOT EXISTS(SELECT 1 FROM fantahub.legends_world_actions a WHERE a.user_id=c.user_id AND a.action_code='match' AND a.action_day=CURRENT_DATE) ORDER BY c.reputation DESC LIMIT 1 FOR UPDATE SKIP LOCKED",[user.id,p.division,p.season,Number(previous.rows[0].n),fixture.rows[0].opponent_name,p.club_name]);
          if(candidate.rowCount){
            const candidateClub=candidate.rows[0],candidateSquad=await client.query("SELECT count(*)::int AS n,COALESCE(avg(overall*fitness/100.0),0)::numeric AS avg_power FROM fantahub.legends_world_players WHERE owner_user_id=$1 AND injury_days=0",[candidateClub.user_id]);
            if(Number(candidateSquad.rows[0].n)>=11){
              const candidateStaff=await client.query("SELECT staff_role,level FROM fantahub.legends_world_staff WHERE user_id=$1",[candidateClub.user_id]);
              opponentStaffRoles=new Set(candidateStaff.rows.map(x=>x.staff_role));opponentUserId=candidateClub.user_id;opponentClub=candidateClub;opponentName=candidateClub.club_name;
              const opponentCoachLevel=Number(candidateStaff.rows.find(x=>x.staff_role==='coach')?.level||0);
              opponentPower=Math.round(Number(candidateSquad.rows[0].avg_power)+Number(candidateClub.stadium_level)*1.5+Number(candidateClub.training_level)+opponentCoachLevel*2);
              await client.query('UPDATE fantahub.legends_world_fixtures SET opponent_name=$4,opponent_power=$5 WHERE user_id=$1 AND season=$2 AND matchday=$3',[user.id,p.season,matchday,opponentName,opponentPower]);
              await client.query('UPDATE fantahub.legends_world_fixtures SET opponent_name=$4,opponent_power=$5 WHERE user_id=$1 AND season=$2 AND matchday=$3',[candidateClub.user_id,candidateClub.season,matchday,p.club_name,ownPower]);
            }
          }
          const ownScore=Math.max(0,Math.min(5,Math.round(1.25+(ownPower-opponentPower)/13+Math.random()*1.6))),opponentScore=Math.max(0,Math.min(5,Math.round(1.2+(opponentPower-ownPower)/13+Math.random()*1.6)));
          const isHome=fixture.rows[0].is_home===true,homeScore=isHome?ownScore:opponentScore,awayScore=isHome?opponentScore:ownScore;
          const outcome=ownScore>opponentScore?'W':ownScore===opponentScore?'D':'L';
          coinsDelta=(outcome==='W'?180:outcome==='D'?110:60)+Number(p.stadium_level)*5;
          repDelta=outcome==='W'?28:outcome==='D'?15:7;
          await client.query('INSERT INTO fantahub.legends_world_matches(user_id,season,matchday,opponent_user_id,opponent_name,own_power,opponent_power,home_score,away_score,is_home,outcome,coins_delta,reputation_delta) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',[user.id,p.season,matchday,opponentUserId,opponentName,ownPower,opponentPower,homeScore,awayScore,isHome,outcome,coinsDelta,repDelta]);
          if(opponentUserId&&opponentClub){
            const opponentOutcome=outcome==='W'?'L':outcome==='L'?'W':'D';
            let opponentCoins=(opponentOutcome==='W'?180:opponentOutcome==='D'?110:60)+Number(opponentClub.stadium_level)*5,opponentRep=opponentOutcome==='W'?28:opponentOutcome==='D'?15:7,opponentDivision=opponentClub.division,opponentSeasonDelta=0;
            await client.query('INSERT INTO fantahub.legends_world_matches(user_id,season,matchday,opponent_user_id,opponent_name,own_power,opponent_power,home_score,away_score,is_home,outcome,coins_delta,reputation_delta) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',[opponentUserId,opponentClub.season,matchday,user.id,p.club_name,opponentPower,ownPower,homeScore,awayScore,!isHome,opponentOutcome,opponentCoins,opponentRep]);
            await client.query('UPDATE fantahub.legends_world_players SET fitness=GREATEST(45,fitness-$2),injury_days=GREATEST(0,injury_days-1) WHERE owner_user_id=$1',[opponentUserId,opponentStaffRoles.has('fitness')?4:7]);
            if(matchday>=36){
              const opponentStats=await client.query("SELECT count(*)::int AS played,count(*) FILTER(WHERE outcome='W')::int AS wins,count(*) FILTER(WHERE outcome='D')::int AS draws,count(*) FILTER(WHERE outcome='L')::int AS losses FROM fantahub.legends_world_matches WHERE user_id=$1 AND season=$2 AND match_type='league'",[opponentUserId,opponentClub.season]);
              const ow=Number(opponentStats.rows[0].wins),od=Number(opponentStats.rows[0].draws),ol=Number(opponentStats.rows[0].losses),opoints=ow*3+od;
              const opponentPlacement=await resolveLegendsDivisionPlacement(client,opponentUserId,opponentClub.division,opponentClub.season,opoints);
              const onext=opponentPlacement.division,oreward=300+opoints*5,orep=onext!==opponentClub.division?100:60;
              opponentCoins+=oreward;opponentRep+=orep;opponentDivision=onext;opponentSeasonDelta=1;
              await client.query('INSERT INTO fantahub.legends_world_season_summaries(user_id,season,division_before,division_after,points,wins,draws,losses,reward_coins) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[opponentUserId,opponentClub.season,opponentClub.division,onext,opoints,ow,od,ol,oreward]);
            }
            const opponentNextRep=Number(opponentClub.reputation)+opponentRep,opponentLevel=Math.floor(opponentNextRep/100)+1;
            await client.query('UPDATE fantahub.legends_world_clubs SET coins=coins+$2,reputation=$3,level=$4,division=$5,season=season+$6,updated_at=now() WHERE user_id=$1',[opponentUserId,opponentCoins,opponentNextRep,opponentLevel,opponentDivision,opponentSeasonDelta]);
            const opponentDetail='Giornata '+matchday+': '+opponentClub.club_name+' '+opponentScore+'-'+ownScore+' '+p.club_name+' ('+(isHome?'in trasferta':'in casa')+'). '+(opponentOutcome==='W'?'Vittoria':opponentOutcome==='D'?'Pareggio':'Sconfitta')+'. +'+opponentCoins+' monete e +'+opponentRep+' reputazione. Risultato simulato automaticamente.';
            await client.query('INSERT INTO fantahub.legends_world_actions(user_id,action_code,detail,coins_delta,reputation_delta) VALUES($1,\'match\',$2,$3,$4)',[opponentUserId,opponentDetail,opponentCoins,opponentRep]);
          }
          await client.query('UPDATE fantahub.legends_world_players SET fitness=GREATEST(45,fitness-$2),injury_days=GREATEST(0,injury_days-1) WHERE owner_user_id=$1',[user.id,staffRoles.has('fitness')?4:7]);
          let injuryNote='';
          const injuryTarget=await client.query('SELECT id,player_name FROM fantahub.legends_world_players WHERE owner_user_id=$1 AND injury_days=0 ORDER BY random() LIMIT 1 FOR UPDATE',[user.id]);
          const doctorLevel=Number((await client.query("SELECT level FROM fantahub.legends_world_staff WHERE user_id=$1 AND staff_role='doctor'",[user.id])).rows[0]?.level||0),preventionActive=p.injury_prevention_until&&new Date(p.injury_prevention_until)>=new Date(new Date().toISOString().slice(0,10)),injuryChance=Math.max(0.005,(0.08-(Number(p.medical_level)-1)*0.0035-doctorLevel*0.01)*(preventionActive?0.5:1));
          if(injuryTarget.rowCount&&Math.random()<injuryChance){
            const severityRoll=Math.random(),severity=severityRoll<0.65?'mild':severityRoll<0.92?'moderate':'severe',injuryTypes={mild:['Affaticamento muscolare','Contrattura','Contusione'],moderate:['Distorsione','Lesione muscolare','Problema tendineo'],severe:['Lesione di secondo grado','Infortunio articolare','Lesione importante']},typeList=injuryTypes[severity],injuryType=typeList[Math.floor(Math.random()*typeList.length)],baseDays=severity==='mild'?3:severity==='moderate'?6:10,days=Math.max(2,baseDays-Math.floor((Number(p.medical_level)-1)/4));
            await client.query("UPDATE fantahub.legends_world_players SET injury_days=$2,injury_type=$3,injury_severity=$4,rehab_progress=0 WHERE id=$1",[injuryTarget.rows[0].id,days,injuryType,severity]);
            injuryNote=' Infortunio: '+injuryTarget.rows[0].player_name+' · '+injuryType+' ('+severity+') · '+days+' giorni di prognosi.';
          }
          detail='Giornata '+matchday+': '+p.club_name+' '+ownScore+'-'+opponentScore+' '+opponentName+' ('+(isHome?'in casa':'in trasferta')+')'+(opponentUserId?' · avversario manageriale':'')+'. Tattica: '+tactics[tactic].label+' (bonus +'+tacticalBonus+'). '+(outcome==='W'?'Vittoria':outcome==='D'?'Pareggio':'Sconfitta')+'. +'+coinsDelta+' monete e +'+repDelta+' reputazione.'+injuryNote;
          if(matchday>=36){
            const seasonStats=await client.query("SELECT count(*)::int AS played,count(*) FILTER(WHERE outcome='W')::int AS wins,count(*) FILTER(WHERE outcome='D')::int AS draws,count(*) FILTER(WHERE outcome='L')::int AS losses FROM fantahub.legends_world_matches WHERE user_id=$1 AND season=$2 AND match_type='league'",[user.id,p.season]);
            const wins=Number(seasonStats.rows[0].wins),draws=Number(seasonStats.rows[0].draws),losses=Number(seasonStats.rows[0].losses),points=wins*3+draws;
            const placement=await resolveLegendsDivisionPlacement(client,user.id,p.division,p.season,points),nextDivision=placement.division;
            const seasonReward=300+points*5,seasonReputation=nextDivision!==p.division?100:60;
            coinsDelta+=seasonReward;repDelta+=seasonReputation;seasonDelta=1;divisionOverride=nextDivision;
            await client.query('INSERT INTO fantahub.legends_world_season_summaries(user_id,season,division_before,division_after,points,wins,draws,losses,reward_coins) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[user.id,p.season,p.division,nextDivision,points,wins,draws,losses,seasonReward]);
            detail+=' Stagione completata: '+points+' punti ('+wins+'V '+draws+'N '+losses+'P). '+(placement.sharedTable?'Classifica divisione: '+placement.rank+'° posto su '+placement.total+' club. ':'Classifica divisione non ancora popolata: criterio provvisorio sui punti. ')+(nextDivision!==p.division?placement.decision+': '+p.division+' → '+nextDivision+'.':'Conferma in '+nextDivision+'.')+' Bonus stagione: '+seasonReward+' monete e +'+seasonReputation+' reputazione. Inizia la stagione '+(Number(p.season)+1)+'.';
          }
          actionCode='match';
        }else{await client.query('ROLLBACK');return send(res,400,{error:'Azione Legends non riconosciuta.'});}
        const nextCoins=Number(p.coins)+coinsDelta,nextRep=Math.max(0,rep+repDelta),nextLevel=Math.floor(nextRep/100)+1,division=divisionOverride||p.division||'Bronze';
        await client.query('UPDATE fantahub.legends_world_clubs SET coins=$2,reputation=$3,level=$4,division=$5,season=season+$6,updated_at=now() WHERE user_id=$1',[user.id,nextCoins,nextRep,nextLevel,division,seasonDelta]);
        await client.query('INSERT INTO fantahub.legends_world_actions(user_id,action_code,detail,coins_delta,reputation_delta) VALUES($1,$2,$3,$4,$5)',[user.id,actionCode,detail,coinsDelta,repDelta]);
        await client.query('COMMIT');
        return send(res,200,{ok:true,detail,coins:nextCoins,reputation:nextRep,level:nextLevel});
      }
      return send(res,405,{error:'Metodo non supportato.'});
    }catch(error){try{await client.query('ROLLBACK');}catch{}if(error.code==='23505'&&String(error.constraint||'').includes('legends_world_challenges'))return send(res,409,{error:'Esiste già una sfida in attesa tra questi club.'});if(error.code==='23505')return send(res,409,{error:'Questa azione è già stata registrata e non può essere ripetuta oggi.'});throw error;}finally{client.release();}
  }
  const legendsGameMatch=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/legends\/game$/i);
  if(legendsGameMatch){
    const leagueId=legendsGameMatch[1],member=await pool.query('SELECT 1 FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
    if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
    if(req.method==='GET'){
      await pool.query('INSERT INTO fantahub.legends_game_profiles(league_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[leagueId,user.id]);
      const [p,scouts,actions,leaderboard]=await Promise.all([pool.query('SELECT * FROM fantahub.legends_game_profiles WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]),pool.query('SELECT player_name,role,club,fvm,discovered_at FROM fantahub.legends_game_scouts WHERE league_id=$1 AND user_id=$2 ORDER BY discovered_at DESC',[leagueId,user.id]),pool.query('SELECT action_code,coins_delta,reputation_delta,detail,created_at FROM fantahub.legends_game_actions WHERE league_id=$1 AND user_id=$2 ORDER BY created_at DESC LIMIT 16',[leagueId,user.id]),pool.query('SELECT p.user_id,u.display_name,p.level,p.reputation,p.stadium_level,p.academy_level,p.scouting_level,p.training_level FROM fantahub.legends_game_profiles p JOIN fantahub.users u ON u.id=p.user_id WHERE p.league_id=$1 ORDER BY p.level DESC,p.reputation DESC LIMIT 20',[leagueId])]);
      const roster={P:0,D:0,C:0,A:0};for(const x of scouts.rows)if(roster[x.role]!=null)roster[x.role]++;
      const power=scouts.rows.reduce((n,x)=>n+Number(x.fvm||10),0)+Number(p.rows[0].stadium_level)*2+Number(p.rows[0].academy_level)*3+Number(p.rows[0].scouting_level)*2+Number(p.rows[0].training_level)*2;
      const playedToday=await pool.query("SELECT action_code FROM fantahub.legends_game_actions WHERE league_id=$1 AND user_id=$2 AND action_day=CURRENT_DATE AND action_code LIKE 'challenge_%'",[leagueId,user.id]);
      return send(res,200,{profile:p.rows[0],scouts:scouts.rows,actions:actions.rows,leaderboard:leaderboard.rows,roster,power,playedChallenges:playedToday.rows.map(x=>x.action_code.replace('challenge_',''))});
    }
    if(req.method==='POST'){
      const action=String(body.action||''),difficulty=String(body.difficulty||'normal'),tactic=String(body.tactic||'balanced'),client=await pool.connect();
      try{await client.query('BEGIN');await client.query('INSERT INTO fantahub.legends_game_profiles(league_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[leagueId,user.id]);const q=await client.query('SELECT * FROM fantahub.legends_game_profiles WHERE league_id=$1 AND user_id=$2 FOR UPDATE',[leagueId,user.id]),p=q.rows[0];let cost=0,cd=0,rd=0,detail='',code=action;
        if(action==='train'){const done=await client.query("SELECT 1 FROM fantahub.legends_game_actions WHERE league_id=$1 AND user_id=$2 AND action_code='train' AND action_day=CURRENT_DATE",[leagueId,user.id]);if(done.rowCount){await client.query('ROLLBACK');return send(res,409,{error:'Allenamento giornaliero già completato.'});}cd=10+Number(p.stadium_level)*5;rd=8+Number(p.training_level)*2;detail='Allenamento completato: +'+cd+' monete e '+rd+' reputazione.';}
        else if(['stadium','academy','scouting','training'].includes(action)){const col=({stadium:'stadium_level',academy:'academy_level',scouting:'scouting_level',training:'training_level'})[action],level=Number(p[col]);if(level>=20){await client.query('ROLLBACK');return send(res,409,{error:'Struttura già al livello massimo.'});}cost=100+level*75;if(Number(p.coins)<cost){await client.query('ROLLBACK');return send(res,409,{error:'Monete insufficienti. Completa un allenamento.'});}await client.query('UPDATE fantahub.legends_game_profiles SET coins=coins-$3,'+col+'='+col+'+1,updated_at=now() WHERE league_id=$1 AND user_id=$2',[leagueId,user.id,cost]);cd=-cost;rd=10*level;detail='Struttura '+action+' potenziata al livello '+(level+1)+'.';code='upgrade_'+action+'_'+(level+1);}
        else if(action==='scout'){const found=await client.query(`SELECT pc.player_name,pc.role,pc.club,pc.fvm FROM fantahub.player_catalog pc WHERE pc.league_id=$1 AND pc.season=(SELECT season FROM fantahub.leagues WHERE id=$1) AND NOT EXISTS(SELECT 1 FROM fantahub.legends_game_scouts s WHERE s.league_id=$1 AND s.user_id=$2 AND lower(s.player_name)=lower(pc.player_name)) ORDER BY COALESCE(pc.fvm,0) DESC,random() DESC LIMIT 1`,[leagueId,user.id]);if(!found.rowCount){await client.query('ROLLBACK');return send(res,409,{error:'Nessun talento disponibile. Importa il listone.'});}cost=Number(p.scouting_level)*40+60;if(Number(p.coins)<cost){await client.query('ROLLBACK');return send(res,409,{error:'Monete insufficienti per inviare l’osservatore.'});}const x=found.rows[0];await client.query('INSERT INTO fantahub.legends_game_scouts(league_id,user_id,player_name,role,club,fvm) VALUES($1,$2,$3,$4,$5,$6)',[leagueId,user.id,x.player_name,x.role,x.club,x.fvm]);cd=-cost;rd=25+Number(p.scouting_level)*3+Number(p.academy_level)*2;detail='Osservatore: scoperto '+x.player_name+' ('+x.role+', '+x.club+').';code='scout';}
        else if(action==='challenge'){
          if(!['easy','normal','hard'].includes(difficulty)){await client.query('ROLLBACK');return send(res,400,{error:'Difficoltà della sfida non valida.'});}
          const tactics={balanced:{label:'Equilibrio'},attack:{label:'Attacco totale'},wall:{label:'Muro difensivo'},possession:{label:'Dominio del centrocampo'},counter:{label:'Contropiede'}};
          if(!tactics[tactic]){await client.query('ROLLBACK');return send(res,400,{error:'Tattica non riconosciuta.'});}
          code='challenge_'+difficulty;
          const done=await client.query("SELECT 1 FROM fantahub.legends_game_actions WHERE league_id=$1 AND user_id=$2 AND action_code=$3 AND action_day=CURRENT_DATE",[leagueId,user.id,code]);
          if(done.rowCount){await client.query('ROLLBACK');return send(res,409,{error:'Hai già affrontato questa difficoltà oggi. Puoi provare un altro livello.'});}
          const squad=await client.query("SELECT count(*)::int AS count,COALESCE(sum(COALESCE(fvm,10)),0)::numeric AS power,count(*) FILTER(WHERE role='P')::int AS p,count(*) FILTER(WHERE role='D')::int AS d,count(*) FILTER(WHERE role='C')::int AS c,count(*) FILTER(WHERE role='A')::int AS a FROM fantahub.legends_game_scouts WHERE league_id=$1 AND user_id=$2",[leagueId,user.id]);
          const team=squad.rows[0];if(Number(team.count)<1){await client.query('ROLLBACK');return send(res,409,{error:'Prima invia un osservatore e costruisci la tua squadra di talenti.'});}
          const tacticalBonus=tactic==='attack'?Number(team.a)*4+Number(team.c)*2:tactic==='wall'?Number(team.p)*3+Number(team.d)*3:tactic==='possession'?Number(team.c)*4+Number(team.d):tactic==='counter'?Number(team.a)*3+Number(team.d)*2:0;
          const power=Number(team.power)+Number(p.stadium_level)*2+Number(p.academy_level)*3+Number(p.scouting_level)*2+Number(p.training_level)*2+tacticalBonus;
          const rivalNames={easy:'FC Primavera',normal:'Atletico Vortice',hard:'Real Imperium'},rivalName=rivalNames[difficulty],rivalBase={easy:15,normal:30,hard:50}[difficulty],rivalScale={easy:10,normal:15,hard:20}[difficulty],rivalPower=rivalBase+Number(p.level)*rivalScale,won=power>=rivalPower;
          const winCoins={easy:25,normal:50,hard:90}[difficulty],lossCoins={easy:8,normal:15,hard:25}[difficulty],winRep={easy:18,normal:38,hard:75}[difficulty],lossRep={easy:5,normal:10,hard:18}[difficulty];
          cd=won?winCoins+Number(p.stadium_level)*5:lossCoins;rd=won?winRep:lossRep;
          detail='Sfida '+(won?'vinta':'persa')+' contro '+rivalName+' · '+tactics[tactic].label+' · difficoltà '+difficulty+': forza club '+power+' contro '+rivalPower+'. Bonus tattico +'+tacticalBonus+'. Ricompensa '+cd+' monete e '+rd+' reputazione.';
        }
        else{await client.query('ROLLBACK');return send(res,400,{error:'Azione Legends non riconosciuta.'});}
        const coins=Number(p.coins)+cd,rep=Number(p.reputation)+rd,level=Math.floor(rep/100)+1;await client.query('UPDATE fantahub.legends_game_profiles SET coins=$3,reputation=$4,level=$5,updated_at=now() WHERE league_id=$1 AND user_id=$2',[leagueId,user.id,coins,rep,level]);await client.query('INSERT INTO fantahub.legends_game_actions(league_id,user_id,action_code,coins_delta,reputation_delta,detail) VALUES($1,$2,$3,$4,$5,$6)',[leagueId,user.id,code,cd,rd,detail]);await client.query('COMMIT');return send(res,200,{ok:true,coins,reputation:rep,level,detail});
      }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    }
  }

  const reportMatch=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/report$/i);
  if(req.method==='GET'&&reportMatch){
    const leagueId=reportMatch[1],member=await pool.query('SELECT 1 FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
    if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
    const access=await hasPremium(user.id,leagueId);if(!access.league)return send(res,403,{error:'I report condivisi sono inclusi in Premium Lega.'});
    const matchday=Number(url.searchParams.get('matchday'));if(!Number.isInteger(matchday)||matchday<1||matchday>60)return send(res,400,{error:'Indica una giornata valida.'});
    const [league,round,allMatches,table,rosters]=await Promise.all([
      pool.query('SELECT name,season FROM fantahub.leagues WHERE id=$1',[leagueId]),
      pool.query(`SELECT md.number AS matchday,h.id AS home_id,a.id AS away_id,h.name AS home_team,a.name AS away_team,m.home_score,m.away_score
       FROM fantahub.matches m JOIN fantahub.matchdays md ON md.id=m.matchday_id JOIN fantahub.teams h ON h.id=m.home_team_id JOIN fantahub.teams a ON a.id=m.away_team_id
       WHERE md.league_id=$1 AND md.number=$2 AND m.played=true AND m.home_score IS NOT NULL AND m.away_score IS NOT NULL ORDER BY h.name`,[leagueId,matchday]),
      pool.query(`SELECT md.number AS matchday,m.home_team_id,m.away_team_id,m.home_score,m.away_score,m.played,h.name AS home_team,a.name AS away_team
       FROM fantahub.matches m JOIN fantahub.matchdays md ON md.id=m.matchday_id JOIN fantahub.teams h ON h.id=m.home_team_id JOIN fantahub.teams a ON a.id=m.away_team_id
       WHERE md.league_id=$1 ORDER BY md.number`,[leagueId]),
      pool.query(`SELECT t.id AS team_id,t.name AS team_name,sr.position,sr.points,sr.fantasy_points,sr.games_played,sr.wins,sr.draws,sr.losses,sr.goals_for,sr.goals_against,sr.goal_difference
       FROM fantahub.standings_rows sr JOIN fantahub.standings_snapshots ss ON ss.id=sr.snapshot_id JOIN fantahub.teams t ON t.id=sr.team_id
       WHERE ss.league_id=$1 AND ss.imported_at=(SELECT max(imported_at) FROM fantahub.standings_snapshots WHERE league_id=$1) ORDER BY sr.position`,[leagueId]),
      pool.query(`SELECT t.name AS team_name,re.role,count(*)::int AS count,COALESCE(sum(re.purchase_price),0)::numeric AS credits
       FROM fantahub.roster_entries re JOIN fantahub.teams t ON t.id=re.team_id WHERE t.league_id=$1 GROUP BY t.id,t.name,re.role ORDER BY t.name,re.role`,[leagueId])
    ]);
    if(!round.rowCount)return send(res,404,{error:'Non ci sono risultati registrati per questa giornata.'});
    const played=allMatches.rows.filter(m=>m.played&&m.home_score!=null&&m.away_score!=null),wins=round.rows.filter(m=>Number(m.home_score)!==Number(m.away_score)),draws=round.rows.length-wins.length;
    const teams=[...new Map(allMatches.rows.flatMap(m=>[[m.home_team_id,{id:m.home_team_id,name:m.home_team}],[m.away_team_id,{id:m.away_team_id,name:m.away_team}]]).map(x=>[x[0],x[1]])).values()];
    const metrics=id=>{const g=played.filter(m=>m.home_team_id===id||m.away_team_id===id),gf=g.reduce((n,m)=>n+Number(m.home_team_id===id?m.home_score:m.away_score),0),ga=g.reduce((n,m)=>n+Number(m.home_team_id===id?m.away_score:m.home_score),0),w=g.filter(m=>Number(m.home_team_id===id?m.home_score:m.away_score)>Number(m.home_team_id===id?m.away_score:m.home_score)).length,d=g.filter(m=>Number(m.home_score)===Number(m.away_score)).length;return{played:g.length,wins:w,draws:d,losses:g.length-w-d,gf,ga,gd:gf-ga,points:w*3+d,avg:g.length?gf/g.length:0};};
    const ranking=table.rows.length?table.rows:teams.map(t=>({team_id:t.id,team_name:t.name,...metrics(t.id)})).sort((a,b)=>b.points-a.points||b.gd-a.gd);
    const sortedAttack=[...ranking].sort((a,b)=>Number(b.goals_for??b.gf??0)-Number(a.goals_for??a.gf??0)),sortedDefense=[...ranking].sort((a,b)=>Number(a.goals_against??a.ga??0)-Number(b.goals_against??b.ga??0));
    const totalGoals=played.reduce((n,m)=>n+Number(m.home_score)+Number(m.away_score),0),avgGoals=played.length?totalGoals/played.length:0;
    const roundGoals=round.rows.reduce((n,m)=>n+Number(m.home_score)+Number(m.away_score),0),roundAvg=round.rows.length?roundGoals/round.rows.length:0;
    const winners=wins.map(m=>Number(m.home_score)>Number(m.away_score)?m.home_team:m.away_team),biggest=[...round.rows].sort((a,b)=>Math.abs(Number(b.home_score)-Number(b.away_score))-Math.abs(Number(a.home_score)-Number(a.away_score)))[0];
    const rosterByTeam=new Map();for(const r of rosters.rows){if(!rosterByTeam.has(r.team_name))rosterByTeam.set(r.team_name,{P:0,D:0,C:0,A:0,credits:0,total:0});const x=rosterByTeam.get(r.team_name);x[r.role]=Number(x[r.role]||0)+Number(r.count);x.total+=Number(r.count);x.credits+=Number(r.credits||0);}
    const teamForm=id=>played.filter(m=>m.home_team_id===id||m.away_team_id===id).sort((a,b)=>Number(a.matchday)-Number(b.matchday)).map(m=>{const home=m.home_team_id===id,forGoals=Number(home?m.home_score:m.away_score),against=Number(home?m.away_score:m.home_score);return{matchday:m.matchday,forGoals,against,result:forGoals>against?'V':forGoals<against?'S':'N',opponent:home?m.away_team:m.home_team};});
    const allTeamForms=teams.map(t=>({team:t,form:teamForm(t.id)}));
    const topScore=[...round.rows].sort((a,b)=>Math.max(Number(b.home_score),Number(b.away_score))-Math.max(Number(a.home_score),Number(a.away_score)))[0];
    const lowScore=[...round.rows].sort((a,b)=>Math.min(Number(a.home_score),Number(a.away_score))-Math.min(Number(b.home_score),Number(b.away_score)))[0];
    const closest=[...round.rows].sort((a,b)=>Math.abs(Number(a.home_score)-Number(a.away_score))-Math.abs(Number(b.home_score)-Number(b.away_score)))[0];
    const remaining=allMatches.rows.filter(m=>!m.played||m.home_score==null||m.away_score==null);
    const sections=[];
    sections.push(['APERTURA EDITORIALE',`La giornata ${matchday} di ${league.rows[0].name} consegna un nuovo capitolo della stagione ${league.rows[0].season}. Sono state registrate ${round.rows.length} partite, con ${wins.length} successi e ${draws} pareggi. Il tabellino complessivo segna ${roundGoals} gol, una media di ${roundAvg.toFixed(2)} per incontro. Il dato racconta una giornata ${roundAvg>=3?'ad alto ritmo offensivo':roundAvg>=2?'equilibrata sul piano realizzativo':'bloccata e tattica'}: il campo ha premiato ${wins.length?'chi ha saputo trasformare le occasioni in vittorie':'la capacità di non perdere'}.`]);
    sections.push(['IL FILM DELLA GIORNATA',round.rows.map(m=>`${m.home_team} ${m.home_score} - ${m.away_score} ${m.away_team}. ${Number(m.home_score)>Number(m.away_score)?'Vittoria casalinga.':Number(m.home_score)<Number(m.away_score)?'Colpo esterno.':'Un punto a testa.'}`).join('\n')]);
    const leader=ranking[0],last=ranking[ranking.length-1],attack=sortedAttack[0],defense=sortedDefense[0];
    sections.push(['LA CORSA AL TITOLO',`La vetta appartiene a ${leader?.team_name||'una squadra non ancora identificata'}${leader?' con '+leader.points+' punti':''}. ${last?'In coda troviamo '+last.team_name+(last.points!=null?' a '+last.points+' punti':'')+'.':''} ${ranking.length>1?'La distanza tra prima e ultima posizione è di '+(Number(leader?.points||0)-Number(last?.points||0))+' punti.':''} La classifica riportata è l'ultimo snapshot importato: se non è stata aggiornata dopo questa giornata, può non riflettere ancora i risultati appena caricati.`]);
    sections.push(['NUMERI DEL CAMPIONATO',`Sono disponibili ${played.length} partite concluse e ${allMatches.rows.length-played.length} ancora da disputare. Il totale dei gol registrati è ${totalGoals}, con una media di ${avgGoals.toFixed(2)} per incontro. ${attack?'Il miglior attacco è '+attack.team_name+' ('+(attack.goals_for??attack.gf??0)+' gol segnati).':'I dati sul miglior attacco non sono completi.'} ${defense?'La difesa che ha concesso meno reti è '+defense.team_name+' ('+(defense.goals_against??defense.ga??0)+' gol subiti).':'I dati sulla miglior difesa non sono completi.'}`]);
    sections.push(['FORMA E IDENTITÀ DELLE SQUADRE',ranking.slice(0,8).map((t,i)=>{const m=metrics(t.team_id);return `${i+1}. ${t.team_name}: ${m.wins} vittorie, ${m.draws} pareggi, ${m.losses} sconfitte; ${m.gf} gol fatti, ${m.ga} subiti, differenza ${m.gd>=0?'+':''}${m.gd}. Media offensiva ${m.avg.toFixed(2)} gol a partita.`;}).join('\n')]);
    sections.push(['PAGELLE STATISTICHE DELLE SQUADRE',allTeamForms.map(({team,form})=>{const m=metrics(team.id),last=form.slice(-5),recentGoals=last.reduce((n,x)=>n+x.forGoals,0),recentAgainst=last.reduce((n,x)=>n+x.against,0),w=last.filter(x=>x.result==='V').length,l=last.filter(x=>x.result==='S').length;return `${team.name}: ${m.played} gare analizzate; ${m.gf} gol prodotti e ${m.ga} concessi; media offensiva ${m.avg.toFixed(2)}. Nelle ultime ${last.length} gare: ${w} vittorie, ${last.length-w-l} pareggi e ${l} sconfitte, con ${recentGoals} gol fatti e ${recentAgainst} subiti.`;}).join('\\n\\n')]);
    sections.push(['IL TABELLINO COMPLETO DELLA GIORNATA',round.rows.map((m,i)=>{const diff=Math.abs(Number(m.home_score)-Number(m.away_score)),winner=Number(m.home_score)>Number(m.away_score)?m.home_team:Number(m.home_score)<Number(m.away_score)?m.away_team:null;return `Partita ${i+1}: ${m.home_team} ${m.home_score} - ${m.away_score} ${m.away_team}. ${winner?'Vince '+winner+'.':'Pareggio.'} Scarto: ${diff}. Totale punti fantasy: ${Number(m.home_score)+Number(m.away_score)}.`;}).join('\\n')]);
    sections.push(['I PROTAGONISTI DELLA GIORNATA',`Punteggio individuale più alto: ${topScore?Math.max(Number(topScore.home_score),Number(topScore.away_score))+' punti di '+(Number(topScore.home_score)>=Number(topScore.away_score)?topScore.home_team:topScore.away_team):'non disponibile'}. Punteggio più basso: ${lowScore?Math.min(Number(lowScore.home_score),Number(lowScore.away_score))+' punti di '+(Number(lowScore.home_score)<=Number(lowScore.away_score)?lowScore.home_team:lowScore.away_team):'non disponibile'}. Sfida più equilibrata: ${closest?closest.home_team+' - '+closest.away_team+' con scarto '+Math.abs(Number(closest.home_score)-Number(closest.away_score)):'non disponibile'}. ${biggest?'Il margine più ampio si è verificato in '+biggest.home_team+' - '+biggest.away_team+'.':''}`]);
    sections.push(['ROSE E COSTRUZIONE DELLE SQUADRE',ranking.map(t=>{const r=rosterByTeam.get(t.team_name)||{P:0,D:0,C:0,A:0,credits:0,total:0};return `${t.team_name}: ${r.total} calciatori censiti; ${r.P} portieri, ${r.D} difensori, ${r.C} centrocampisti e ${r.A} attaccanti. Prezzi d'acquisto registrati: ${Number(r.credits).toFixed(0)} crediti.`;}).join('\\n')]);
    sections.push(['CALENDARIO ANCORA DA GIOCARE',remaining.length?`Restano ${remaining.length} incontri. Prossime partite registrate:\\n`+remaining.slice(0,24).map(m=>`Giornata ${m.matchday}: ${m.home_team} - ${m.away_team}.`).join('\\n'):'Non risultano partite future senza risultato nel calendario importato.']);
    sections.push(['QUALITÀ E LIMITI DEI DATI',`La profondità del report dipende dagli archivi della lega. I risultati mancanti non vengono trasformati in sconfitte o pareggi; le rose non importate non vengono considerate complete. Quotazioni e prezzi d'asta non sono voti di giornata. Il report non conosce titolarità, infortuni, assist, xG o statistiche individuali se questi dati non sono stati forniti da una fonte collegata.`]);
    sections.push(['LETTURA STRATEGICA',`Per chi insegue, la priorità è trasformare le partite ancora disponibili in punti senza inseguire la classifica con mosse impulsive. Per chi è davanti, la continuità difensiva e la gestione delle alternative di rosa diventano decisive. Le statistiche mostrano ciò che è successo; non forniscono da sole una previsione certa dei risultati futuri. Prima di prendere decisioni di mercato conviene controllare che rose, risultati e classifica siano stati aggiornati alla stessa giornata.`]);
    sections.push(['METODO E AFFIDABILITÀ',`Questo report utilizza esclusivamente dati salvati in FantaHub: risultati importati, calendario, ultimo snapshot della classifica e rose registrate. Non inventa infortuni, titolarità, voti individuali, xG o informazioni esterne. I numeri di classifica possono essere più vecchi dei risultati se l’ultimo snapshot non è stato aggiornato. Partite considerate: ${played.length}; squadre rilevate: ${teams.length}; rose con almeno un calciatore: ${rosterByTeam.size}.`]);
    const report='REPORT GIORNATA '+matchday+' · '+league.rows[0].name+' · '+league.rows[0].season+'\n\n'+sections.map(([title,body])=>title+'\n'+body).join('\n\n');
    return send(res,200,{league:league.rows[0],matchday,matches:round.rows,table:ranking,sections:sections.map(([title,body])=>({title,body})),report,metrics:{played:played.length,total:allMatches.rows.length,goals:totalGoals,averageGoals:Number(avgGoals.toFixed(2)),roundGoals,roundAverage:Number(roundAvg.toFixed(2)),teams:teams.length,remaining:remaining.length,sections:sections.length}});
  }
  const tradeSim=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/trade-simulator$/i);
  if(req.method==='POST'&&tradeSim){
    const leagueId=tradeSim[1],teamFrom=String(body.teamFrom||''),teamTo=String(body.teamTo||''),playerOut=String(body.playerOut||'').trim(),playerIn=String(body.playerIn||'').trim();
    if(!teamFrom||!teamTo||teamFrom===teamTo||playerOut.length<2||playerIn.length<2)return send(res,400,{error:'Seleziona due squadre diverse e inserisci i nomi dei due calciatori.'});
    const member=await pool.query('SELECT 1 FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
    if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
    const access=await hasPremium(user.id,leagueId);
    if(!access.individual&&!access.league)return send(res,403,{error:'Il simulatore scambi è incluso in Premium.'});
    const teamsCheck=await pool.query('SELECT id,name FROM fantahub.teams WHERE league_id=$1 AND id=ANY($2::uuid[])',[leagueId,[teamFrom,teamTo]]);
    if(teamsCheck.rowCount!==2)return send(res,400,{error:'Le squadre selezionate non appartengono a questa lega.'});
    const players=await pool.query(`SELECT r.id,r.player_name,r.role,r.purchase_price,t.id AS team_id,t.name AS team_name,t.id AS owner_team_id,t.name AS owner_team_name
      FROM fantahub.roster_entries r JOIN fantahub.teams t ON t.id=r.team_id
      WHERE t.league_id=$1 AND r.loan_to_team_id IS NULL AND ((t.id=$2 AND lower(r.player_name)=lower($3)) OR (t.id=$4 AND lower(r.player_name)=lower($5)))`,[leagueId,teamFrom,playerOut,teamTo,playerIn]);
    const outgoing=players.rows.find(x=>x.team_id===teamFrom),incoming=players.rows.find(x=>x.team_id===teamTo);
    if(!outgoing||!incoming)return send(res,404,{error:'Uno o entrambi i calciatori non risultano nelle rose indicate. Controlla i nomi.'});
    const roster=await pool.query(`SELECT COALESCE(lt.id,t.id) AS team_id,r.role,count(*)::int AS count,COALESCE(sum(r.purchase_price),0)::numeric AS invested
      FROM fantahub.roster_entries r JOIN fantahub.teams t ON t.id=r.team_id LEFT JOIN fantahub.teams lt ON lt.id=r.loan_to_team_id
      WHERE t.league_id=$1 AND (t.id=ANY($2::uuid[]) OR lt.id=ANY($2::uuid[])) GROUP BY COALESCE(lt.id,t.id),r.role`,[leagueId,[teamFrom,teamTo]]);
    const compose=id=>{const out={P:0,D:0,C:0,A:0};for(const row of roster.rows.filter(x=>x.team_id===id))out[row.role]=Number(row.count);return out;};
    const beforeFrom=compose(teamFrom),beforeTo=compose(teamTo),afterFrom={...beforeFrom},afterTo={...beforeTo};
    afterFrom[outgoing.role]--;afterFrom[incoming.role]++;afterTo[incoming.role]--;afterTo[outgoing.role]++;
    const costDelta=Number(incoming.purchase_price||0)-Number(outgoing.purchase_price||0);
    const teamA=teamsCheck.rows.find(x=>x.id===teamFrom),teamB=teamsCheck.rows.find(x=>x.id===teamTo);
    return send(res,200,{teamFrom:teamA.name,teamTo:teamB.name,playerOut:outgoing,playerIn:incoming,costDelta,before:{[teamFrom]:beforeFrom,[teamTo]:beforeTo},after:{[teamFrom]:afterFrom,[teamTo]:afterTo},note:'Il simulatore confronta ruoli e prezzi storici registrati. Non stima quotazioni, voti futuri, titolarità o probabilità di rendimento.'});
  }
  const coachMatch=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/coach$/i);
  if(req.method==='POST'&&coachMatch){
    const leagueId=coachMatch[1],question=String(body.question||'').trim();
    if(question.length<3||question.length>1200)return send(res,400,{error:'Scrivi una domanda tra 3 e 1.200 caratteri.'});
    const member=await pool.query('SELECT 1 FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
    if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
    const access=await hasPremium(user.id,leagueId);
    if(!access.individual&&!access.league)return send(res,403,{error:'Il Coach AI è una funzione Premium. Puoi continuare a usare gratuitamente tutte le funzioni base.'});
    if(!process.env.OPENAI_API_KEY)return send(res,503,{error:'Coach AI non attivo: manca OPENAI_API_KEY nella configurazione del server.'});
    const quota=await pool.query(`INSERT INTO fantahub.ai_daily_usage(user_id,usage_date,request_count)
      VALUES($1,current_date,1) ON CONFLICT(user_id,usage_date)
      DO UPDATE SET request_count=fantahub.ai_daily_usage.request_count+1
      WHERE fantahub.ai_daily_usage.request_count<20 RETURNING request_count`,[user.id]);
    if(!quota.rowCount)return send(res,429,{error:'Hai raggiunto il limite di 20 richieste AI al giorno per account.'});
    const globalLimit=Math.max(1,Math.min(5000,Number(process.env.FANTAHUB_AI_GLOBAL_DAILY_LIMIT)||100));
    const globalQuota=await pool.query(`INSERT INTO fantahub.ai_global_daily_usage(usage_date,request_count)
      VALUES(current_date,1) ON CONFLICT(usage_date)
      DO UPDATE SET request_count=fantahub.ai_global_daily_usage.request_count+1
      WHERE fantahub.ai_global_daily_usage.request_count<$1 RETURNING request_count`,[globalLimit]);
    if(!globalQuota.rowCount){await pool.query('UPDATE fantahub.ai_daily_usage SET request_count=GREATEST(0,request_count-1) WHERE user_id=$1 AND usage_date=current_date',[user.id]);return send(res,429,{error:'Il limite giornaliero globale del Coach AI è stato raggiunto. Riprova domani.'});}
    const [league,teams,rosters,standings,calendar]=await Promise.all([
      pool.query('SELECT name,season FROM fantahub.leagues WHERE id=$1',[leagueId]),
      pool.query('SELECT id,name FROM fantahub.teams WHERE league_id=$1 ORDER BY name',[leagueId]),
      pool.query(`SELECT t.name AS team,r.player_name,r.role,r.purchase_price FROM fantahub.roster_entries r JOIN fantahub.teams t ON t.id=r.team_id WHERE t.league_id=$1 ORDER BY t.name,r.role,r.player_name`,[leagueId]),
      pool.query(`SELECT t.name,s.position,s.points,s.fantasy_points,s.games_played,s.wins,s.draws,s.losses,s.goals_for,s.goals_against
        FROM fantahub.standings_rows s JOIN fantahub.standings_snapshots ss ON ss.id=s.snapshot_id JOIN fantahub.teams t ON t.id=s.team_id
        WHERE ss.league_id=$1 AND ss.imported_at=(SELECT max(imported_at) FROM fantahub.standings_snapshots WHERE league_id=$1) ORDER BY s.position`,[leagueId]),
      pool.query(`SELECT md.number,m.home_score,m.away_score,h.name AS home_team,a.name AS away_team,m.played FROM fantahub.matches m JOIN fantahub.matchdays md ON md.id=m.matchday_id JOIN fantahub.teams h ON h.id=m.home_team_id JOIN fantahub.teams a ON a.id=m.away_team_id WHERE md.league_id=$1 ORDER BY md.number DESC LIMIT 40`,[leagueId])
    ]);
    const context={league:league.rows[0],teams:teams.rows,rosters:rosters.rows,standings:standings.rows,latestMatches:calendar.rows};
    let response;try{response=await fetch('https://api.openai.com/v1/chat/completions',{method:'POST',signal:AbortSignal.timeout(25000),headers:{authorization:'Bearer '+process.env.OPENAI_API_KEY,'content-type':'application/json'},body:JSON.stringify({model:process.env.OPENAI_MODEL||'gpt-4o-mini',temperature:0.25,max_tokens:900,messages:[
      {role:'system',content:'Sei il Coach di FantaHub. Rispondi in italiano, in modo concreto e sintetico, usando soltanto i dati della lega inclusi nel contesto. Non inventare giocatori, ruoli, prezzi, statistiche, infortuni, squalifiche, titolarità, probabili formazioni o dati di Serie A. Se i dati non bastano, dillo chiaramente. Distingui sempre fatti registrati da valutazioni. Non fingere di avere dati live. Per consigli di mercato spiega rischi e ipotesi.'},
      {role:'user',content:'DATI REALI DELLA LEGA:\n'+JSON.stringify(context)+'\n\nDOMANDA:\n'+question}
    ]})});
    }catch{await pool.query('UPDATE fantahub.ai_daily_usage SET request_count=GREATEST(0,request_count-1) WHERE user_id=$1 AND usage_date=current_date',[user.id]);await pool.query('UPDATE fantahub.ai_global_daily_usage SET request_count=GREATEST(0,request_count-1) WHERE usage_date=current_date');return send(res,502,{error:'Connessione al Coach AI non riuscita. Il tentativo non è conteggiato nel limite giornaliero.'});}
    const data=await response.json().catch(()=>({}));
    if(!response.ok){await pool.query('UPDATE fantahub.ai_daily_usage SET request_count=GREATEST(0,request_count-1) WHERE user_id=$1 AND usage_date=current_date',[user.id]);await pool.query('UPDATE fantahub.ai_global_daily_usage SET request_count=GREATEST(0,request_count-1) WHERE usage_date=current_date');return send(res,502,{error:'Il Coach AI non è riuscito a rispondere. Il tentativo non è conteggiato nel limite giornaliero.'});}
    return send(res,200,{answer:data.choices?.[0]?.message?.content||'Non sono riuscito a generare una risposta.',remainingToday:Math.max(0,20-Number(quota.rows[0].request_count))});
  }
  const joinTeam=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/join-team$/i);
  if(req.method==='POST' && joinTeam){const leagueId=joinTeam[1],teamId=String(body.teamId||'');const m=await pool.query('SELECT 1 FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);if(!m.rowCount)return send(res,403,{error:'Non fai parte di questa lega.'});const t=await pool.query('SELECT id FROM fantahub.teams WHERE id=$1 AND league_id=$2',[teamId,leagueId]);if(!t.rowCount)return send(res,404,{error:'Squadra non valida per questa lega.'});const c=await pool.connect();try{await c.query('BEGIN');await c.query('DELETE FROM fantahub.team_memberships tm USING fantahub.teams t WHERE tm.team_id=t.id AND t.league_id=$1 AND tm.user_id=$2',[leagueId,user.id]);await c.query('INSERT INTO fantahub.team_memberships(team_id,user_id) VALUES($1,$2)',[teamId,user.id]);await c.query('COMMIT');return send(res,200,{ok:true,team_id:teamId});}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}
  return send(res,404,{error:'Endpoint non trovato.'});
}
async function resolveLegendsDivisionPlacement(client,userId,division,season,fallbackPoints){
  const divisions=['Bronze','Silver','Gold','Elite'];
  const currentIndex=Math.max(0,divisions.indexOf(division));
  const table=await client.query(`SELECT c.user_id,
      count(m.id)::int AS played,
      COALESCE(sum(CASE WHEN m.outcome='W' THEN 3 WHEN m.outcome='D' THEN 1 ELSE 0 END),0)::int AS points,
      count(m.id) FILTER(WHERE m.outcome='W')::int AS wins,
      count(m.id) FILTER(WHERE m.outcome='D')::int AS draws,
      count(m.id) FILTER(WHERE m.outcome='L')::int AS losses,
      COALESCE(sum(CASE WHEN m.is_home THEN m.home_score-m.away_score ELSE m.away_score-m.home_score END),0)::int AS goal_difference,
      COALESCE(sum(CASE WHEN m.is_home THEN m.home_score ELSE m.away_score END),0)::int AS goals_for
    FROM fantahub.legends_world_clubs c
    LEFT JOIN fantahub.legends_world_matches m
      ON m.user_id=c.user_id AND m.season=$2 AND m.match_type='league'
    WHERE (c.division=$1 AND c.season=$2)
       OR EXISTS(
         SELECT 1 FROM fantahub.legends_world_season_summaries ss
         WHERE ss.user_id=c.user_id AND ss.season=$2 AND ss.division_before=$1
       )
    GROUP BY c.user_id,c.created_at
    ORDER BY points DESC,wins DESC,goal_difference DESC,goals_for DESC,c.created_at ASC,c.user_id ASC`,[division,season]);
  const total=table.rowCount;
  const rankIndex=table.rows.findIndex(row=>String(row.user_id)===String(userId));
  const rank=rankIndex<0?total:rankIndex+1;
  const seasonFullyPlayed=table.rowCount>0&&table.rows.every(row=>Number(row.played)>=36);
  if(seasonFullyPlayed){
    const champion=table.rows[0];
    await client.query(`INSERT INTO fantahub.legends_world_division_champions(season,division,champion_user_id,points,played)
      VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(season,division) DO UPDATE SET champion_user_id=EXCLUDED.champion_user_id,points=EXCLUDED.points,played=EXCLUDED.played,updated_at=now()`,
      [season,division,champion.user_id,Number(champion.points),Number(champion.played)]);
  }
  let nextDivision=division,decision='Conferma';
  if(total>=3){
    const promotionPlaces=Math.max(1,Math.ceil(total*0.2));
    const relegationPlaces=Math.max(1,Math.ceil(total*0.2));
    if(rank<=promotionPlaces&&currentIndex<divisions.length-1){nextDivision=divisions[currentIndex+1];decision='Promozione';}
    else if(rank>total-relegationPlaces&&currentIndex>0){nextDivision=divisions[currentIndex-1];decision='Retrocessione';}
  }else{
    // Keep solo/two-manager divisions playable until a real divisional table exists.
    const nextIndex=Number(fallbackPoints)>=65?Math.min(divisions.length-1,currentIndex+1)
      :Number(fallbackPoints)<=30?Math.max(0,currentIndex-1):currentIndex;
    nextDivision=divisions[nextIndex];
    decision=nextIndex>currentIndex?'Promozione':nextIndex<currentIndex?'Retrocessione':'Conferma';
  }
  return {division:nextDivision,rank,total,played:Number(table.rows[rankIndex]?.played||0),decision,sharedTable:total>=3};
}
const server=http.createServer((req,res)=>{route(req,res).catch(err=>{console.error('FantaHub API error',err);send(res,500,{error:process.env.FANTAHUB_TEST_DATABASE_URL?String(err.message||'Errore interno del server.'):'Errore interno del server.'});});});
async function ensureBaseSchema(){
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  await pool.query(schema);
}

if(pool){ensureBaseSchema().then(()=>Promise.all([ensureInviteTable(),ensureSubscriptionTables(),ensureDataSchema(),ensureLegendsTables()] )).then(()=>server.listen(PORT,()=>console.log(`FantaHub API in ascolto sulla porta ${PORT}`))).catch(err=>{console.error('Inizializzazione database non riuscita',err);process.exit(1);});}else{server.listen(PORT,()=>console.log(`FantaHub API in ascolto sulla porta ${PORT}`));}
process.on('SIGTERM',async()=>{server.close();if(pool)await pool.end();});
