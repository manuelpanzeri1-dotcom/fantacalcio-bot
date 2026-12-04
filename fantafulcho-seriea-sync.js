/**
 * Fantafulcho - sincronizzazione Serie A tramite API-Football (API-Sports).
 * Nessun accesso a Leghe FC, nessuno scraping e nessuna dipendenza npm aggiuntiva.
 * Richiede process.env.API_FOOTBALL_KEY.
 */

const API_BASE = "https://v3.football.api-sports.io";
const REQUEST_CAP_RAW = Number(process.env.API_FOOTBALL_DAILY_CAP || 85);
const INTERNAL_DAILY_CAP = Number.isFinite(REQUEST_CAP_RAW) ? Math.max(10, Math.min(95, REQUEST_CAP_RAW)) : 85;
const LEAGUE_ID_ENV = Number(process.env.API_FOOTBALL_LEAGUE_ID || 0);
const SEASON = Number(process.env.API_FOOTBALL_SEASON || (() => {
  const now = new Date();
  return now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
})());
const TICK_MS = 5 * 60 * 1000;
const LIVE_POLL_MS = 15 * 60 * 1000;
const FINISHED_STATUSES = ["FT", "AET", "PEN", "PST", "CANC", "ABD", "AWD", "WO"];
const LIVE_STATUSES = ["1H", "HT", "2H", "ET", "BT", "P", "LIVE", "SUSP", "INT"];

function itDate(value, options = {}) {
  if (!value) return "data non disponibile";
  try {
    return new Intl.DateTimeFormat("it-IT", {
      timeZone: "Europe/Rome",
      day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
      ...options
    }).format(new Date(value));
  } catch {
    return "data non disponibile";
  }
}

function safeText(value, fallback = "-") {
  return value === null || value === undefined || value === "" ? fallback : String(value);
}

function firstStandingsTable(response) {
  for (const item of response || []) {
    const groups = item?.league?.standings || [];
    if (Array.isArray(groups) && groups.length) {
      return groups.flatMap(group => Array.isArray(group) ? group : []);
    }
  }
  return [];
}

export function createSerieAFootballService(pool) {
  let timer = null;
  let running = false;
  let started = false;
  let schemaPromise = null;
  let currentLeagueId = LEAGUE_ID_ENV || null;

  async function ensureSchema() {
    if (schemaPromise) return schemaPromise;
    schemaPromise = pool.query(`
      CREATE TABLE IF NOT EXISTS seriea_api_sync_state (
        resource TEXT PRIMARY KEY,
        last_attempt_at TIMESTAMPTZ,
        last_success_at TIMESTAMPTZ,
        last_error TEXT,
        row_count INTEGER NOT NULL DEFAULT 0,
        details JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS seriea_api_daily_usage (
        usage_day DATE PRIMARY KEY,
        requests_used INTEGER NOT NULL DEFAULT 0,
        provider_remaining INTEGER,
        provider_limit INTEGER,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS seriea_api_fixtures (
        fixture_id BIGINT PRIMARY KEY,
        league_id INTEGER NOT NULL,
        season INTEGER NOT NULL,
        round_name TEXT,
        kickoff_at TIMESTAMPTZ,
        status_short TEXT,
        status_long TEXT,
        elapsed INTEGER,
        home_team_id INTEGER,
        home_team TEXT NOT NULL,
        away_team_id INTEGER,
        away_team TEXT NOT NULL,
        home_goals INTEGER,
        away_goals INTEGER,
        venue TEXT,
        events JSONB NOT NULL DEFAULT '[]'::jsonb,
        raw JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS seriea_api_fixtures_kickoff_idx ON seriea_api_fixtures(kickoff_at);
      CREATE INDEX IF NOT EXISTS seriea_api_fixtures_status_idx ON seriea_api_fixtures(status_short);
      CREATE TABLE IF NOT EXISTS seriea_api_standings (
        team_id INTEGER PRIMARY KEY,
        rank INTEGER,
        team_name TEXT NOT NULL,
        played INTEGER,
        won INTEGER,
        drawn INTEGER,
        lost INTEGER,
        goals_for INTEGER,
        goals_against INTEGER,
        goal_difference INTEGER,
        points INTEGER,
        form TEXT,
        description TEXT,
        raw JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS seriea_api_scorers (
        player_id INTEGER PRIMARY KEY,
        player_name TEXT NOT NULL,
        team_id INTEGER,
        team_name TEXT,
        appearances INTEGER,
        minutes INTEGER,
        goals INTEGER,
        assists INTEGER,
        penalties INTEGER,
        yellow_cards INTEGER,
        red_cards INTEGER,
        raw JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS seriea_api_injuries (
        injury_key TEXT PRIMARY KEY,
        fixture_id BIGINT,
        fixture_at TIMESTAMPTZ,
        team_id INTEGER,
        team_name TEXT,
        player_id INTEGER,
        player_name TEXT NOT NULL,
        injury_type TEXT,
        reason TEXT,
        raw JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `).catch(error => { schemaPromise = null; throw error; });
    return schemaPromise;
  }

  function hasKey() {
    return Boolean((process.env.API_FOOTBALL_KEY || "").trim());
  }

  async function incrementUsage() {
    const day = new Date().toISOString().slice(0, 10);
    const result = await pool.query(`
      INSERT INTO seriea_api_daily_usage(usage_day,requests_used)
      VALUES ($1::date,1)
      ON CONFLICT (usage_day) DO UPDATE
        SET requests_used=seriea_api_daily_usage.requests_used+1, updated_at=NOW()
        WHERE seriea_api_daily_usage.requests_used < $2
      RETURNING requests_used
    `, [day, INTERNAL_DAILY_CAP]);
    if (!result.rowCount) throw new Error(`Tetto interno raggiunto: ${INTERNAL_DAILY_CAP} richieste API oggi`);
    return result.rows[0].requests_used;
  }

  async function fetchApi(path) {
    if (!hasKey()) throw new Error("API_FOOTBALL_KEY non configurata");
    await incrementUsage();
    const response = await fetch(`${API_BASE}${path}`, {
      headers: { "x-apisports-key": process.env.API_FOOTBALL_KEY.trim() },
      signal: AbortSignal.timeout(20000)
    });
    const remaining = Number(response.headers.get("x-ratelimit-requests-remaining"));
    const limit = Number(response.headers.get("x-ratelimit-requests-limit"));
    const day = new Date().toISOString().slice(0, 10);
    await pool.query(`UPDATE seriea_api_daily_usage SET
      provider_remaining=$2, provider_limit=$3, updated_at=NOW()
      WHERE usage_day=$1::date`, [day,
      Number.isFinite(remaining) ? remaining : null,
      Number.isFinite(limit) ? limit : null]);

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`API-Football HTTP ${response.status}: ${body.slice(0, 240)}`);
    }
    const payload = await response.json();
    if (payload?.errors && Object.keys(payload.errors).length) {
      throw new Error(`API-Football: ${JSON.stringify(payload.errors).slice(0, 300)}`);
    }
    return payload;
  }

  async function state(resource) {
    const result = await pool.query(`SELECT * FROM seriea_api_sync_state WHERE resource=$1`, [resource]);
    return result.rows[0] || null;
  }

  async function setState(resource, values = {}) {
    await pool.query(`
      INSERT INTO seriea_api_sync_state(resource,last_attempt_at,last_success_at,last_error,row_count,details,updated_at)
      VALUES ($1,NOW(),$2,$3,$4,$5::jsonb,NOW())
      ON CONFLICT(resource) DO UPDATE SET
        last_attempt_at=NOW(),
        last_success_at=COALESCE(EXCLUDED.last_success_at,seriea_api_sync_state.last_success_at),
        last_error=EXCLUDED.last_error,
        row_count=EXCLUDED.row_count,
        details=CASE WHEN EXCLUDED.details='{}'::jsonb THEN seriea_api_sync_state.details ELSE EXCLUDED.details END,
        updated_at=NOW()
    `, [resource, values.success ? new Date() : null, values.error || null,
      Number(values.rowCount || 0), JSON.stringify(values.details || {})]);
  }

  async function recordJob(resource, fn) {
    await setState(resource, { error: null });
    try {
      const count = await fn();
      await setState(resource, { success: true, rowCount: count, error: null });
      console.log(`[SERIE A API] ${resource}: ${count} record aggiornati`);
      return true;
    } catch (error) {
      await setState(resource, { error: String(error?.message || error).slice(0, 500) });
      console.error(`[SERIE A API] ${resource}:`, error?.message || error);
      return false;
    }
  }

  async function resolveLeague() {
    if (currentLeagueId) return currentLeagueId;
    const cached = await state("league");
    const cachedId = Number(cached?.details?.league_id || 0);
    if (cachedId) {
      currentLeagueId = cachedId;
      return currentLeagueId;
    }
    const payload = await fetchApi(`/leagues?country=Italy&name=Serie%20A&season=${SEASON}`);
    const candidates = (payload.response || []).filter(item =>
      String(item?.country?.name || "").toLowerCase() === "italy" &&
      String(item?.league?.name || "").toLowerCase() === "serie a" &&
      String(item?.league?.type || "").toLowerCase() === "league"
    );
    if (!candidates.length) throw new Error(`Serie A ${SEASON}/${SEASON + 1} non trovata nel catalogo API-Football`);
    const selected = candidates[0];
    currentLeagueId = Number(selected.league.id);
    await pool.query(`
      INSERT INTO seriea_api_sync_state(resource,last_attempt_at,last_success_at,row_count,details,updated_at)
      VALUES ('league',NOW(),NOW(),1,$1::jsonb,NOW())
      ON CONFLICT(resource) DO UPDATE SET last_attempt_at=NOW(),last_success_at=NOW(),row_count=1,details=EXCLUDED.details,last_error=NULL,updated_at=NOW()
    `, [JSON.stringify({ league_id: currentLeagueId, league_name: selected.league.name,
      country: selected.country?.name, season: SEASON, coverage: selected.league?.coverage || null })]);
    console.log(`[SERIE A API] Competizione risolta: ${selected.league.name}, ID ${currentLeagueId}, stagione ${SEASON}/${SEASON + 1}`);
    return currentLeagueId;
  }

  function mapFixture(item) {
    const f = item.fixture || {};
    const teams = item.teams || {};
    const goals = item.goals || {};
    const league = item.league || {};
    const venue = f.venue || {};
    return {
      id: Number(f.id), leagueId: Number(league.id || currentLeagueId), season: Number(league.season || SEASON),
      round: league.round || null, date: f.date || null, status: f.status || {},
      home: teams.home || {}, away: teams.away || {}, goals,
      venue: venue.name || null, events: Array.isArray(item.events) ? item.events : [], raw: item
    };
  }

  async function upsertFixtures(items) {
    let count = 0;
    for (const original of items || []) {
      const m = mapFixture(original);
      if (!Number.isFinite(m.id) || !m.home?.name || !m.away?.name) continue;
      await pool.query(`
        INSERT INTO seriea_api_fixtures(
          fixture_id,league_id,season,round_name,kickoff_at,status_short,status_long,elapsed,
          home_team_id,home_team,away_team_id,away_team,home_goals,away_goals,venue,events,raw,updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17::jsonb,NOW())
        ON CONFLICT(fixture_id) DO UPDATE SET
          league_id=EXCLUDED.league_id,season=EXCLUDED.season,round_name=EXCLUDED.round_name,
          kickoff_at=EXCLUDED.kickoff_at,status_short=EXCLUDED.status_short,status_long=EXCLUDED.status_long,
          elapsed=EXCLUDED.elapsed,home_team_id=EXCLUDED.home_team_id,home_team=EXCLUDED.home_team,
          away_team_id=EXCLUDED.away_team_id,away_team=EXCLUDED.away_team,
          home_goals=EXCLUDED.home_goals,away_goals=EXCLUDED.away_goals,venue=EXCLUDED.venue,
          events=EXCLUDED.events,raw=EXCLUDED.raw,updated_at=NOW()
      `, [m.id,m.leagueId,m.season,m.round,m.date,m.status.short || null,m.status.long || null,
        m.status.elapsed ?? null,m.home.id ?? null,m.home.name,m.away.id ?? null,m.away.name,
        m.goals.home ?? null,m.goals.away ?? null,m.venue,JSON.stringify(m.events),JSON.stringify(m.raw)]);
      count++;
    }
    return count;
  }

  async function syncFixtures() {
    const leagueId = await resolveLeague();
    const payload = await fetchApi(`/fixtures?league=${leagueId}&season=${SEASON}&timezone=Europe%2FRome`);
    return upsertFixtures(payload.response || []);
  }

  async function syncLive() {
    const leagueId = await resolveLeague();
    const payload = await fetchApi(`/fixtures?live=all&league=${leagueId}&timezone=Europe%2FRome`);
    return upsertFixtures(payload.response || []);
  }

  async function syncStandings() {
    const leagueId = await resolveLeague();
    const payload = await fetchApi(`/standings?league=${leagueId}&season=${SEASON}`);
    const rows = firstStandingsTable(payload.response || []);
    let count = 0;
    for (const r of rows) {
      const teamId = Number(r.team?.id);
      if (!teamId || !r.team?.name) continue;
      await pool.query(`
        INSERT INTO seriea_api_standings(team_id,rank,team_name,played,won,drawn,lost,goals_for,goals_against,goal_difference,points,form,description,raw,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,NOW())
        ON CONFLICT(team_id) DO UPDATE SET rank=EXCLUDED.rank,team_name=EXCLUDED.team_name,
          played=EXCLUDED.played,won=EXCLUDED.won,drawn=EXCLUDED.drawn,lost=EXCLUDED.lost,
          goals_for=EXCLUDED.goals_for,goals_against=EXCLUDED.goals_against,
          goal_difference=EXCLUDED.goal_difference,points=EXCLUDED.points,form=EXCLUDED.form,
          description=EXCLUDED.description,raw=EXCLUDED.raw,updated_at=NOW()
      `, [teamId,r.rank ?? null,r.team.name,r.all?.played ?? null,r.all?.win ?? null,
        r.all?.draw ?? null,r.all?.lose ?? null,r.all?.goals?.for ?? null,r.all?.goals?.against ?? null,
        r.goalsDiff ?? null,r.points ?? null,r.form ?? null,r.description ?? null,JSON.stringify(r)]);
      count++;
    }
    return count;
  }

  async function syncScorers() {
    const leagueId = await resolveLeague();
    const payload = await fetchApi(`/players/topscorers?league=${leagueId}&season=${SEASON}`);
    let count = 0;
    for (const item of payload.response || []) {
      const p = item.player || {};
      const s = item.statistics?.[0] || {};
      const id = Number(p.id);
      if (!id || !p.name) continue;
      await pool.query(`
        INSERT INTO seriea_api_scorers(player_id,player_name,team_id,team_name,appearances,minutes,goals,assists,penalties,yellow_cards,red_cards,raw,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,NOW())
        ON CONFLICT(player_id) DO UPDATE SET player_name=EXCLUDED.player_name,team_id=EXCLUDED.team_id,
          team_name=EXCLUDED.team_name,appearances=EXCLUDED.appearances,minutes=EXCLUDED.minutes,
          goals=EXCLUDED.goals,assists=EXCLUDED.assists,penalties=EXCLUDED.penalties,
          yellow_cards=EXCLUDED.yellow_cards,red_cards=EXCLUDED.red_cards,raw=EXCLUDED.raw,updated_at=NOW()
      `, [id,p.name,s.team?.id ?? null,s.team?.name ?? null,s.games?.appearences ?? null,
        s.games?.minutes ?? null,s.goals?.total ?? null,s.goals?.assists ?? null,
        s.penalty?.scored ?? null,s.cards?.yellow ?? null,s.cards?.red ?? null,JSON.stringify(item)]);
      count++;
    }
    return count;
  }

  async function syncInjuries() {
    const leagueId = await resolveLeague();
    const payload = await fetchApi(`/injuries?league=${leagueId}&season=${SEASON}`);
    let count = 0;
    for (const item of payload.response || []) {
      const f = item.fixture || {}, t = item.team || {}, p = item.player || {};
      if (!p.name) continue;
      const key = `${f.id || "no-fixture"}:${p.id || p.name}:${item.type || "unknown"}`;
      await pool.query(`
        INSERT INTO seriea_api_injuries(injury_key,fixture_id,fixture_at,team_id,team_name,player_id,player_name,injury_type,reason,raw,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,NOW())
        ON CONFLICT(injury_key) DO UPDATE SET fixture_at=EXCLUDED.fixture_at,team_id=EXCLUDED.team_id,
          team_name=EXCLUDED.team_name,player_name=EXCLUDED.player_name,injury_type=EXCLUDED.injury_type,
          reason=EXCLUDED.reason,raw=EXCLUDED.raw,updated_at=NOW()
      `, [key,f.id ?? null,f.date ?? null,t.id ?? null,t.name ?? null,p.id ?? null,p.name,
        item.type ?? null,item.reason ?? null,JSON.stringify(item)]);
      count++;
    }
    await pool.query(`DELETE FROM seriea_api_injuries WHERE fixture_at < NOW() - INTERVAL '30 days'`);
    return count;
  }

  async function due(resource, hours) {
    const row = await state(resource);
    if (!row?.last_success_at) return true;
    return Date.now() - new Date(row.last_success_at).getTime() >= hours * 60 * 60 * 1000;
  }

  async function liveWindowOpen() {
    const r = await pool.query(`SELECT EXISTS(
      SELECT 1 FROM seriea_api_fixtures
      WHERE kickoff_at BETWEEN NOW()-INTERVAL '3 hours' AND NOW()+INTERVAL '45 minutes'
        AND COALESCE(status_short,'NS') <> ALL($1::text[])
    ) AS active_window`, [FINISHED_STATUSES]);
    return Boolean(r.rows[0]?.active_window);
  }

  async function syncDue() {
    if (running) return;
    running = true;
    try {
      await ensureSchema();
      if (!hasKey()) {
        console.log("[SERIE A API] In attesa della variabile API_FOOTBALL_KEY.");
        return;
      }
      await resolveLeague();
      if (await due("fixtures", 8)) await recordJob("fixtures", syncFixtures);
      if (await due("standings", 6)) await recordJob("standings", syncStandings);
      if (await due("scorers", 24)) await recordJob("scorers", syncScorers);
      if (await due("injuries", 12)) await recordJob("injuries", syncInjuries);
      if (await liveWindowOpen() && await due("live", 0.25)) await recordJob("live", syncLive);
    } catch (error) {
      console.error("[SERIE A API] Sincronizzazione generale:", error?.message || error);
    } finally {
      running = false;
    }
  }

  async function start() {
    if (started) return;
    started = true;
    await ensureSchema();
    await syncDue();
    if (!timer) timer = setInterval(() => syncDue().catch(error => console.error("[SERIE A API] Timer:", error?.message || error)), TICK_MS);
    if (typeof timer.unref === "function") timer.unref();
    globalThis.__fantafulchoSerieATimer = timer;
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    started = false;
    if (globalThis.__fantafulchoSerieATimer) globalThis.__fantafulchoSerieATimer = null;
  }

  async function commandStatus() {
    if (!hasKey()) return "🔌 DATI SERIE A NON CONFIGURATI\nManca la variabile API_FOOTBALL_KEY su ReverHost. Non serve carta di credito: il piano gratuito API-Football la fornisce dopo la registrazione.";
    const usage = await pool.query(`SELECT requests_used,provider_remaining,provider_limit FROM seriea_api_daily_usage WHERE usage_day=$1::date`, [new Date().toISOString().slice(0,10)]);
    const rows = await pool.query(`SELECT resource,last_success_at,last_error,row_count FROM seriea_api_sync_state ORDER BY resource`);
    const used = usage.rows[0]?.requests_used ?? 0;
    const remaining = usage.rows[0]?.provider_remaining;
    const lines = rows.rows.map(r => `${r.resource}: ${r.last_error ? `errore (${r.last_error.slice(0,80)})` : r.last_success_at ? `${itDate(r.last_success_at)} (${r.row_count} record)` : "in attesa"}`);
    return `📡 SINCRONIZZAZIONE SERIE A\nStagione: ${SEASON}/${SEASON + 1}\nRichieste oggi: ${used}/${INTERNAL_DAILY_CAP}${remaining !== null && remaining !== undefined ? ` (API residue: ${remaining})` : ""}\n\n${lines.join("\n") || "Prima sincronizzazione non ancora completata."}`;
  }

  async function commandStandings() {
    const r = await pool.query(`SELECT rank,team_name,played,won,drawn,lost,goals_for,goals_against,goal_difference,points,form FROM seriea_api_standings ORDER BY rank NULLS LAST,points DESC,goal_difference DESC`);
    if (!r.rowCount) return "Classifica Serie A non ancora disponibile. Controlla !seriea stato.";
    return "🇮🇹 CLASSIFICA SERIE A\n\n" + r.rows.map(x =>
      `${x.rank}. ${x.team_name} | ${x.points ?? 0} pt | ${x.played ?? 0} G | ${x.won ?? 0}V ${x.drawn ?? 0}N ${x.lost ?? 0}P | ${x.goals_for ?? 0}:${x.goals_against ?? 0}${x.form ? ` | ${x.form}` : ""}`
    ).join("\n");
  }

  async function commandScorers() {
    const r = await pool.query(`SELECT player_name,team_name,goals,assists,appearances FROM seriea_api_scorers ORDER BY goals DESC NULLS LAST,assists DESC NULLS LAST,player_name LIMIT 15`);
    if (!r.rowCount) return "Classifica marcatori non ancora disponibile. Controlla !seriea stato.";
    return "⚽ MARCATORI SERIE A\n\n" + r.rows.map((x,i) =>
      `${i+1}. ${x.player_name} (${x.team_name || "-"}) | ${x.goals ?? 0} gol | ${x.assists ?? 0} assist`
    ).join("\n");
  }

  async function commandInjuries() {
    const r = await pool.query(`SELECT player_name,team_name,injury_type,reason,fixture_at FROM seriea_api_injuries
      WHERE fixture_at IS NULL OR fixture_at >= NOW()-INTERVAL '3 days'
      ORDER BY fixture_at NULLS LAST,team_name,player_name LIMIT 18`);
    if (!r.rowCount) return "Nessuna indisponibilità pubblicata dal provider nella cache attuale. Non equivale alla certezza che tutti i giocatori siano disponibili.";
    return "🩹 INDISPONIBILI SERIE A\n\n" + r.rows.map(x =>
      `• ${x.player_name} (${x.team_name || "-"}) | ${x.injury_type || "indisponibile"}${x.reason ? `: ${x.reason}` : ""}${x.fixture_at ? ` | ${itDate(x.fixture_at,{day:"2-digit",month:"2-digit"})}` : ""}`
    ).join("\n");
  }

  async function commandFixtures(mode) {
    const isResults = mode === "risultati";
    const isLive = mode === "live";
    let where, order;
    if (isResults) {
      where = `status_short = ANY($1::text[])`;
      order = "kickoff_at DESC";
    } else if (isLive) {
      where = `status_short = ANY($1::text[])`;
      order = "kickoff_at ASC";
    } else {
      where = `kickoff_at >= NOW() AND status_short <> ALL($1::text[])`;
      order = "kickoff_at ASC";
    }
    const statuses = isResults ? ["FT","AET","PEN"] : isLive ? LIVE_STATUSES : FINISHED_STATUSES;
    const r = await pool.query(`SELECT kickoff_at,status_short,status_long,elapsed,home_team,away_team,home_goals,away_goals,round_name,events
      FROM seriea_api_fixtures WHERE ${where} ORDER BY ${order} LIMIT 10`, [statuses]);
    if (!r.rowCount) return isLive ? "Nessuna partita di Serie A risulta attualmente in diretta." : isResults ? "Non ci sono ancora risultati recenti nella cache." : "Non ci sono prossime partite nella cache.";
    const title = isLive ? "🔴 SERIE A LIVE" : isResults ? "📋 ULTIMI RISULTATI SERIE A" : "🗓️ PROSSIME PARTITE SERIE A";
    return title + "\n\n" + r.rows.map(x => {
      const score = x.home_goals !== null && x.away_goals !== null ? `${x.home_goals}-${x.away_goals}` : "vs";
      const status = isLive ? ` | ${x.status_long || x.status_short || "LIVE"}${x.elapsed ? ` ${x.elapsed}'` : ""}` : "";
      const round = x.round_name ? `\n${x.round_name}` : "";
      const date = itDate(x.kickoff_at);
      let events = "";
      if (isLive && Array.isArray(x.events) && x.events.length) {
        events = "\n" + x.events.slice(-3).map(e => `${e.time?.elapsed ?? ""}' ${e.type || "Evento"}: ${e.player?.name || e.detail || ""}`).join("\n");
      }
      return `${date} | ${x.home_team} ${score} ${x.away_team}${status}${round}${events}`;
    }).join("\n\n");
  }

  async function handleCommand(command) {
    await ensureSchema();
    if (!hasKey()) return commandStatus();
    const cmd = String(command || "!seriea").trim().toLowerCase();
    if (cmd === "!seriea stato") return commandStatus();
    if (cmd === "!seriea classifica") return commandStandings();
    if (cmd === "!seriea marcatori") return commandScorers();
    if (cmd === "!seriea infortuni") return commandInjuries();
    if (cmd === "!seriea risultati") return commandFixtures("risultati");
    if (cmd === "!seriea live") return commandFixtures("live");
    if (cmd === "!seriea prossime" || cmd === "!seriea calendario") return commandFixtures("prossime");
    const standings = await pool.query(`SELECT rank,team_name,points FROM seriea_api_standings ORDER BY rank LIMIT 5`);
    const next = await pool.query(`SELECT kickoff_at,home_team,away_team FROM seriea_api_fixtures WHERE kickoff_at>=NOW() AND status_short <> ALL($1::text[]) ORDER BY kickoff_at LIMIT 3`, [FINISHED_STATUSES]);
    const last = await pool.query(`SELECT kickoff_at,home_team,away_team,home_goals,away_goals FROM seriea_api_fixtures WHERE status_short=ANY($1::text[]) ORDER BY kickoff_at DESC LIMIT 3`, [["FT","AET","PEN"]]);
    return `🇮🇹 SERIE A ${SEASON}/${SEASON+1}\n\n🏆 PRIME 5\n${standings.rows.map(x=>`${x.rank}. ${x.team_name} (${x.points} pt)`).join("\n") || "Classifica in aggiornamento"}\n\n🗓️ PROSSIME\n${next.rows.map(x=>`${itDate(x.kickoff_at)} ${x.home_team}-${x.away_team}`).join("\n") || "Calendario in aggiornamento"}\n\n📋 ULTIMI RISULTATI\n${last.rows.map(x=>`${x.home_team} ${x.home_goals}-${x.away_goals} ${x.away_team}`).join("\n") || "Risultati in aggiornamento"}\n\nDettagli: !seriea classifica | !seriea prossime | !seriea risultati | !seriea live | !seriea marcatori | !seriea infortuni | !seriea stato`;
  }

  return { start, stop, handleCommand, syncNow: syncDue };
}
