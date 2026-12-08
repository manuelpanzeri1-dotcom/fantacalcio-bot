import { readXlsxSheet, listXlsxSheetNames } from "./xlsx-reader.js";

const norm = value => String(value ?? "").trim().toLocaleLowerCase("it-IT")
  .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .replace(/[^a-z0-9]+/g, " ").trim();
const number = value => {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(String(value).replace(",", ".").replace(/[^\d.-]/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
};
const pick = (headers, aliases) => {
  for (const alias of aliases) {
    const index = headers.indexOf(norm(alias));
    if (index >= 0) return index;
  }
  return -1;
};
const cell = (row, index) => index < 0 ? "" : row[index] ?? "";
const required = (headers, aliases, label) => {
  const index = pick(headers, aliases);
  if (index < 0) throw new Error("Nel foglio manca la colonna " + label + ".");
  return index;
};
function scorePair(row, homeScoreCol, awayScoreCol, resultCol) {
  let home = number(cell(row, homeScoreCol));
  let away = number(cell(row, awayScoreCol));
  if ((home === null || away === null) && resultCol >= 0) {
    const match = String(cell(row, resultCol)).match(/(?:^|\s)(\d+(?:[,.]\d+)?)\s*[-:]\s*(\d+(?:[,.]\d+)?)(?:\s|$)/);
    if (match) { home = number(match[1]); away = number(match[2]); }
  }
  if (home === null || away === null) return null;
  if (home < 0 || away < 0) throw new Error("Un risultato contiene un numero negativo.");
  return { home, away };
}
function rowsForSheet(buffer, kind) {
  const names = listXlsxSheetNames(buffer);
  const preferred = kind === "calendar"
    ? ["Calendario", "Calendario completo", "CALENDARIO"]
    : ["Classifica", "CLASSIFICA"];
  const ordered = [...preferred.filter(x => names.some(n => norm(n) === norm(x))),
    ...names.filter(n => !preferred.some(x => norm(x) === norm(n)))];
  for (const name of ordered) {
    const rows = readXlsxSheet(buffer, name);
    if (!rows.length) continue;
    try {
      findHeaderRow(rows, kind);
      return { name, rows };
    } catch {
      if (kind === "calendar" && parseLegheGridCalendar(rows)) return { name, rows };
    }
  }
  return null;
}
function findHeaderRow(rows, kind) {
  const aliases = kind === "calendar"
    ? [["Giornata","N. giornata","Turno","Round","league_matchday"],["Casa","Squadra casa","In casa","Home","Squadra 1","team_a","home_team"],["Trasferta","Squadra ospite","Fuori casa","Away","Squadra 2","team_b","away_team"]]
    : [["Squadra","Nome squadra","Team","team_name"],["Posizione","Pos","Rank","Classifica","position"],["Punti","Pt","P.ti","Totale punti","Punti totali","league_points"]];
  for (let i=0; i<Math.min(rows.length,12); i++) {
    const headers=(rows[i]||[]).map(norm);
    if (aliases.every(group => pick(headers,group)>=0)) return i;
  }
  throw new Error(kind === "calendar"
    ? "Non riconosco le intestazioni del calendario: servono Giornata, Casa e Trasferta."
    : "Non riconosco le intestazioni della classifica: servono Squadra, Posizione e Punti.");
}
function parseLegheGridCalendar(rows) {
  const parsed = [];
  const heading = /^\\s*(\\d+)\\s*[ª°º]?\\s*giornata\\s+lega\\s*$/i;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] || [];
    for (const start of [0, 6]) {
      const match = String(cell(row, start)).match(heading);
      if (!match) continue;
      const round = Number(match[1]);
      for (let offset = 1; offset <= 5 && i + offset < rows.length; offset++) {
        const data = rows[i + offset] || [];
        const home = String(cell(data, start)).trim();
        const away = String(cell(data, start + 3)).trim();
        if (!home && !away) continue;
        if (!home || !away) throw new Error("Calendario Leghe, giornata " + round + ": partita incompleta.");
        const score = scorePair(data, -1, -1, start + 4);
        const homeFp = number(cell(data, start + 1));
        const awayFp = number(cell(data, start + 2));
        parsed.push({
          row: i + offset + 1, round, home, away, score,
          homeFp: score ? homeFp : null,
          awayFp: score ? awayFp : null
        });
      }
    }
  }
  return parsed.length ? parsed : null;
}
function parseCalendar(rows) {
  const legheGrid = parseLegheGridCalendar(rows);
  if (legheGrid) return legheGrid;
  if (!rows.length) throw new Error("Il foglio calendario è vuoto.");
  const headerRow = findHeaderRow(rows, "calendar");
  const headers = rows[headerRow].map(norm);
  const cRound = required(headers, ["Giornata", "N. giornata", "Turno", "Round", "league_matchday", "Numero giornata", "Giornata di campionato"], "Giornata");
  const cHome = required(headers, ["Casa", "Squadra casa", "In casa", "Home", "Squadra 1", "team_a", "home_team", "Team casa", "Formazione casa"], "Squadra casa");
  const cAway = required(headers, ["Trasferta", "Squadra ospite", "Fuori casa", "Away", "Squadra 2", "team_b", "away_team", "Team trasferta", "Formazione ospite"], "Squadra ospite");
  const cHomeGoals = pick(headers, ["Gol casa", "Gol fatti casa", "Reti casa", "Home goals", "home_score", "goals_a", "score_a", "Gol fatti", "Goal casa"]);
  const cAwayGoals = pick(headers, ["Gol trasferta", "Gol ospite", "Reti trasferta", "Away goals", "away_score", "goals_b", "score_b", "Gol subiti", "Goal trasferta"]);
  const cResult = pick(headers, ["Risultato", "Esito", "Score", "Risultato finale", "Risultato partita", "Risultato campo"]);
  const cHomeFp = pick(headers, ["Fantapunti casa", "Punti fantacalcio casa", "Fanta punti casa", "FP casa", "fantapoints_a", "home_fantapoints"]);
  const cAwayFp = pick(headers, ["Fantapunti trasferta", "Fantapunti ospite", "Punti fantacalcio trasferta", "FP trasferta", "fantapoints_b", "away_fantapoints"]);
  const parsed = [];
  for (let i = headerRow + 1; i < rows.length; i++) {
    const row = rows[i] || [];
    const round = number(cell(row, cRound));
    const home = String(cell(row, cHome)).trim();
    const away = String(cell(row, cAway)).trim();
    if (round === null && !home && !away) continue;
    if (!Number.isInteger(round) || round < 1 || !home || !away || norm(home) === norm(away)) {
      throw new Error("Calendario, riga " + (i + 1) + ": giornata o squadre non valide.");
    }
    const score = scorePair(row, cHomeGoals, cAwayGoals, cResult);
    const homeFp = number(cell(row, cHomeFp)), awayFp = number(cell(row, cAwayFp));
    parsed.push({ row: i + 1, round, home, away, score, homeFp, awayFp });
  }
  if (!parsed.length) throw new Error("Nel foglio calendario non ci sono partite.");
  return parsed;
}
function parseStandings(rows) {
  if (!rows.length) throw new Error("Il foglio classifica è vuoto.");
  const headerRow = findHeaderRow(rows, "standings");
  const headers = rows[headerRow].map(norm);
  const cTeam = required(headers, ["Squadra", "Nome squadra", "Team", "Nome team", "team_name"], "Squadra");
  const cPosition = required(headers, ["Posizione", "Pos", "Rank", "Classifica", "Posizione attuale", "position"], "Posizione");
  const cPoints = required(headers, ["Punti", "Pt", "P.ti", "Totale punti", "Punti totali", "league_points"], "Punti");
  const cDiff = pick(headers, ["Differenza reti", "Diff reti", "DR", "Differenza", "Differenza gol", "goal_difference"]);
  const parsed = [];
  for (let i = headerRow + 1; i < rows.length; i++) {
    const row = rows[i] || [];
    const team = String(cell(row, cTeam)).trim();
    if (!team) continue;
    const position = number(cell(row, cPosition)), points = number(cell(row, cPoints));
    const goalDifference = number(cell(row, cDiff)) ?? 0;
    if (!Number.isInteger(position) || position < 1 || points === null) {
      throw new Error("Classifica, riga " + (i + 1) + ": posizione o punti non validi.");
    }
    parsed.push({ row: i + 1, team, position, points, goalDifference });
  }
  if (!parsed.length) throw new Error("Nel foglio classifica non ci sono squadre.");
  if (new Set(parsed.map(x => x.position)).size !== parsed.length) throw new Error("La classifica contiene posizioni duplicate.");
  if (new Set(parsed.map(x => norm(x.team))).size !== parsed.length) throw new Error("La classifica contiene squadre duplicate.");
  return parsed;
}

export async function importLeagueXlsx(pool, buffer, importedBy) {
  const calendarSheet = rowsForSheet(buffer, "calendar");
  const standingsSheet = rowsForSheet(buffer, "standings");
  if (!calendarSheet && !standingsSheet) return null;

  const calendar = calendarSheet ? parseCalendar(calendarSheet.rows) : [];
  const standings = standingsSheet ? parseStandings(standingsSheet.rows) : [];
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`
      CREATE TABLE IF NOT EXISTS standings_snapshots (
        id BIGSERIAL PRIMARY KEY,
        season_id BIGINT NOT NULL REFERENCES seasons(id),
        captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS standings_rows (
        id BIGSERIAL PRIMARY KEY,
        snapshot_id BIGINT NOT NULL REFERENCES standings_snapshots(id) ON DELETE CASCADE,
        team_id BIGINT NOT NULL REFERENCES teams(id),
        position INTEGER NOT NULL,
        points NUMERIC(10,2) NOT NULL,
        goal_difference NUMERIC(10,2) NOT NULL DEFAULT 0,
        UNIQUE(snapshot_id, team_id),
        UNIQUE(snapshot_id, position)
      );
    `);
    const active = await client.query("SELECT id FROM seasons WHERE is_active=TRUE LIMIT 1");
    if (!active.rowCount) throw new Error("Non è configurata una stagione attiva.");
    const seasonId = active.rows[0].id;
    const teamsResult = await client.query("SELECT id,name FROM teams WHERE season_id=$1 AND is_active=TRUE", [seasonId]);
    const teams = new Map(teamsResult.rows.map(team => [norm(team.name), team]));
    const teamFor = name => {
      const team = teams.get(norm(name));
      if (!team) throw new Error("Squadra non riconosciuta nel file: " + name + ".");
      return team;
    };

    let matchesInserted = 0, matchesUpdated = 0, standingsInserted = 0;
    for (const item of calendar) {
      const home = teamFor(item.home), away = teamFor(item.away);
      if (String(home.id) === String(away.id)) throw new Error("La stessa squadra compare in casa e trasferta alla riga " + item.row + ".");
      let day = await client.query("SELECT id FROM matchdays WHERE season_id=$1 AND number=$2 LIMIT 1", [seasonId, item.round]);
      if (!day.rowCount) day = await client.query("INSERT INTO matchdays(season_id,number) VALUES($1,$2) RETURNING id", [seasonId, item.round]);
      const existing = await client.query(
        "SELECT id,home_score,away_score,status FROM matches WHERE matchday_id=$1 AND home_team_id=$2 AND away_team_id=$3 ORDER BY id DESC LIMIT 1",
        [day.rows[0].id, home.id, away.id]
      );
      if (existing.rowCount) {
        const old = existing.rows[0];
        const score = item.score;
        const homeScore = score ? score.home : old.home_score;
        const awayScore = score ? score.away : old.away_score;
        const status = score ? "played" : old.status;
        await client.query(
          "UPDATE matches SET home_score=$2,away_score=$3,status=$4,home_fantapoints=COALESCE($5,home_fantapoints),away_fantapoints=COALESCE($6,away_fantapoints) WHERE id=$1",
          [old.id, homeScore, awayScore, status, item.homeFp, item.awayFp]
        );
        matchesUpdated++;
      } else {
        await client.query(
          "INSERT INTO matches(matchday_id,home_team_id,away_team_id,home_score,away_score,status,home_fantapoints,away_fantapoints) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
          [day.rows[0].id, home.id, away.id, item.score?.home ?? null, item.score?.away ?? null, item.score ? "played" : "scheduled", item.homeFp, item.awayFp]
        );
        matchesInserted++;
      }
    }

    if (standings.length) {
      for (const item of standings) teamFor(item.team);
      const snapshot = await client.query(
        "INSERT INTO standings_snapshots(season_id,captured_at) VALUES($1,NOW()) RETURNING id",
        [seasonId]
      );
      for (const item of standings) {
        const team = teamFor(item.team);
        await client.query(
          "INSERT INTO standings_rows(snapshot_id,team_id,position,points,goal_difference) VALUES($1,$2,$3,$4,$5)",
          [snapshot.rows[0].id, team.id, item.position, item.points, item.goalDifference]
        );
        standingsInserted++;
      }
    }
    await client.query("COMMIT");
    return {
      calendarSheet: calendarSheet?.name || null,
      standingsSheet: standingsSheet?.name || null,
      matchesInserted, matchesUpdated, standingsInserted,
      importedBy: importedBy || null
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
