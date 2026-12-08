import { createHash } from "node:crypto";
import { readXlsxSheet } from "./xlsx-reader.js";

const norm = v => String(v ?? "").trim().toLocaleLowerCase("it-IT").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const val = v => String(v ?? "").trim();
function dateValue(v) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number" && Number.isFinite(v)) return new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000).toISOString().slice(0, 10);
  const s = val(v), m = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
  if (m) return m[3] + "-" + m[2].padStart(2, "0") + "-" + m[1].padStart(2, "0");
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}
function creditValue(v) {
  if (v === null || v === undefined || v === "") return 0;
  const n = Number(String(v).replace(",", ".").replace(/[^\d.-]/g, ""));
  if (!Number.isFinite(n)) throw new Error("Valore crediti non numerico.");
  return n;
}
const confirmed = v => ["si", "sì", "yes", "true", "1", "confermato", "confermata"].includes(norm(v));
const hash = value => createHash("sha256").update(value).digest("hex");

export async function ensureTransferSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS fantasy_transfers (
      id BIGSERIAL PRIMARY KEY,
      season_id BIGINT NOT NULL REFERENCES seasons(id),
      source_key TEXT NOT NULL,
      source_operation_id TEXT,
      player_id BIGINT NOT NULL REFERENCES players(id),
      player_name TEXT NOT NULL,
      from_team_id BIGINT NOT NULL REFERENCES teams(id),
      to_team_id BIGINT NOT NULL REFERENCES teams(id),
      operation_type TEXT,
      credits NUMERIC(10,2) NOT NULL DEFAULT 0,
      credits_seller_paid NUMERIC(10,2) NOT NULL DEFAULT 0,
      credits_seller_received NUMERIC(10,2) NOT NULL DEFAULT 0,
      operation_date DATE,
      notes TEXT,
      imported_by TEXT,
      imported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (season_id, source_key)
    )
  `);
  await pool.query(`
    ALTER TABLE fantasy_transfers
      ADD COLUMN IF NOT EXISTS source_operation_id TEXT,
      ADD COLUMN IF NOT EXISTS credits_seller_paid NUMERIC(10,2) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS credits_seller_received NUMERIC(10,2) NOT NULL DEFAULT 0;
    CREATE TABLE IF NOT EXISTS roster_baseline_snapshots (
      id BIGSERIAL PRIMARY KEY,
      season_id BIGINT NOT NULL REFERENCES seasons(id),
      team_id BIGINT NOT NULL REFERENCES teams(id),
      source_snapshot_id BIGINT NOT NULL REFERENCES roster_snapshots(id),
      captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(season_id, team_id)
    );
    CREATE TABLE IF NOT EXISTS roster_baseline_entries (
      baseline_id BIGINT NOT NULL REFERENCES roster_baseline_snapshots(id) ON DELETE CASCADE,
      player_id BIGINT NOT NULL REFERENCES players(id),
      purchase_price NUMERIC(10,2),
      role_at_snapshot TEXT,
      PRIMARY KEY (baseline_id, player_id)
    );
  `);
}

async function currentSnapshot(client, teamId, label) {
  const q = await client.query(`
    SELECT rs.id FROM roster_snapshots rs
    WHERE rs.team_id=$1
      AND EXISTS(SELECT 1 FROM roster_entries re WHERE re.snapshot_id=rs.id)
    ORDER BY rs.captured_at DESC,rs.id DESC LIMIT 1
  `, [teamId]);
  if (!q.rowCount) throw new Error("Rosa attuale non disponibile per " + label + ".");
  return q.rows[0].id;
}

async function preserveInitialRoster(client, seasonId, teamId, label) {
  const existing = await client.query(
    "SELECT id FROM roster_baseline_snapshots WHERE season_id=$1 AND team_id=$2",
    [seasonId, teamId]
  );
  if (existing.rowCount) return existing.rows[0].id;
  const first = await client.query(`
    SELECT rs.id FROM roster_snapshots rs
    WHERE rs.team_id=$1
      AND EXISTS(SELECT 1 FROM roster_entries re WHERE re.snapshot_id=rs.id)
    ORDER BY rs.captured_at ASC,rs.id ASC LIMIT 1
  `, [teamId]);
  if (!first.rowCount) throw new Error("Non posso conservare la rosa iniziale di " + label + ": manca uno snapshot storico.");
  const baseline = await client.query(`
    INSERT INTO roster_baseline_snapshots(season_id,team_id,source_snapshot_id)
    VALUES($1,$2,$3) RETURNING id
  `, [seasonId, teamId, first.rows[0].id]);
  await client.query(`
    INSERT INTO roster_baseline_entries(baseline_id,player_id,purchase_price,role_at_snapshot)
    SELECT $1,player_id,purchase_price,role_at_snapshot
    FROM roster_entries WHERE snapshot_id=$2
    ON CONFLICT(baseline_id,player_id) DO NOTHING
  `, [baseline.rows[0].id, first.rows[0].id]);
  return baseline.rows[0].id;
}

async function findPlayerInSnapshot(client, snapshotId, playerName, teamName, rowNumber) {
  const found = await client.query(`
    SELECT re.player_id,re.purchase_price,re.role_at_snapshot,p.name
    FROM roster_entries re JOIN players p ON p.id=re.player_id
    WHERE re.snapshot_id=$1 AND lower(trim(p.name))=lower(trim($2))
  `, [snapshotId, playerName]);
  if (found.rowCount !== 1) {
    throw new Error("Riga " + rowNumber + ": " + playerName + " risulta " +
      (found.rowCount ? "duplicato" : "assente") + " nella rosa attuale di " + teamName + ".");
  }
  return found.rows[0];
}

async function moveTwoPlayers(client, seasonId, operation, teams, importedBy) {
  const { teamA, teamB, playerAName, playerBName, rowNumber } = operation;
  if (String(teamA.id) === String(teamB.id)) throw new Error("Riga " + rowNumber + ": le due squadre coincidono.");
  if (norm(playerAName) === norm(playerBName)) throw new Error("Riga " + rowNumber + ": non puoi scambiare un giocatore con sé stesso.");

  await preserveInitialRoster(client, seasonId, teamA.id, teamA.name);
  await preserveInitialRoster(client, seasonId, teamB.id, teamB.name);

  const snapA = await currentSnapshot(client, teamA.id, teamA.name);
  const snapB = await currentSnapshot(client, teamB.id, teamB.name);
  const [playerA, playerB] = await Promise.all([
    findPlayerInSnapshot(client, snapA, playerAName, teamA.name, rowNumber),
    findPlayerInSnapshot(client, snapB, playerBName, teamB.name, rowNumber)
  ]);

  const newA = await client.query("INSERT INTO roster_snapshots(team_id,captured_at) VALUES($1,NOW()) RETURNING id", [teamA.id]);
  await client.query(`
    INSERT INTO roster_entries(snapshot_id,player_id,purchase_price,role_at_snapshot)
    SELECT $1,player_id,purchase_price,role_at_snapshot FROM roster_entries
    WHERE snapshot_id=$2 AND player_id<>$3
  `, [newA.rows[0].id, snapA, playerA.player_id]);
  await client.query(`
    INSERT INTO roster_entries(snapshot_id,player_id,purchase_price,role_at_snapshot)
    VALUES($1,$2,$3,$4)
  `, [newA.rows[0].id, playerB.player_id, playerB.purchase_price, playerB.role_at_snapshot]);

  const newB = await client.query("INSERT INTO roster_snapshots(team_id,captured_at) VALUES($1,NOW()) RETURNING id", [teamB.id]);
  await client.query(`
    INSERT INTO roster_entries(snapshot_id,player_id,purchase_price,role_at_snapshot)
    SELECT $1,player_id,purchase_price,role_at_snapshot FROM roster_entries
    WHERE snapshot_id=$2 AND player_id<>$3
  `, [newB.rows[0].id, snapB, playerB.player_id]);
  await client.query(`
    INSERT INTO roster_entries(snapshot_id,player_id,purchase_price,role_at_snapshot)
    VALUES($1,$2,$3,$4)
  `, [newB.rows[0].id, playerA.player_id, playerA.purchase_price, playerA.role_at_snapshot]);

  const operationId = operation.operationId || hash([
    operation.date || "", teamA.name, playerA.name, teamB.name, playerB.name,
    operation.creditsOutA, operation.creditsInA
  ].join("|"));
  const legs = [
    { player: playerA, from: teamA, to: teamB, paid: operation.creditsOutA, received: operation.creditsInA },
    { player: playerB, from: teamB, to: teamA, paid: operation.creditsInA, received: operation.creditsOutA }
  ];
  for (const leg of legs) {
    const sourceKey = hash([operationId, leg.player.player_id, leg.from.id, leg.to.id].join("|"));
    await client.query(`
      INSERT INTO fantasy_transfers(
        season_id,source_key,source_operation_id,player_id,player_name,from_team_id,to_team_id,
        operation_type,credits,credits_seller_paid,credits_seller_received,operation_date,notes,imported_by
      ) VALUES($1,$2,$3,$4,$5,$6,$7,'scambio',$8,$9,$10,$11,$12,$13)
    `, [
      seasonId, sourceKey, operationId, leg.player.player_id, leg.player.name,
      leg.from.id, leg.to.id, leg.received - leg.paid, leg.paid, leg.received,
      operation.date, operation.notes || null, importedBy || null
    ]);
  }
}

async function moveSinglePlayer(client, seasonId, operation, importedBy) {
  const { playerName, from, to, rowNumber } = operation;
  if (String(from.id) === String(to.id)) throw new Error("Riga " + rowNumber + ": cedente e acquirente coincidono.");
  await preserveInitialRoster(client, seasonId, from.id, from.name);
  await preserveInitialRoster(client, seasonId, to.id, to.name);
  const fromSnap = await currentSnapshot(client, from.id, from.name);
  const toSnap = await currentSnapshot(client, to.id, to.name);
  const player = await findPlayerInSnapshot(client, fromSnap, playerName, from.name, rowNumber);
  const newFrom = await client.query("INSERT INTO roster_snapshots(team_id,captured_at) VALUES($1,NOW()) RETURNING id", [from.id]);
  await client.query(`
    INSERT INTO roster_entries(snapshot_id,player_id,purchase_price,role_at_snapshot)
    SELECT $1,player_id,purchase_price,role_at_snapshot FROM roster_entries
    WHERE snapshot_id=$2 AND player_id<>$3
  `, [newFrom.rows[0].id, fromSnap, player.player_id]);
  const newTo = await client.query("INSERT INTO roster_snapshots(team_id,captured_at) VALUES($1,NOW()) RETURNING id", [to.id]);
  await client.query(`
    INSERT INTO roster_entries(snapshot_id,player_id,purchase_price,role_at_snapshot)
    SELECT $1,player_id,purchase_price,role_at_snapshot FROM roster_entries WHERE snapshot_id=$2
  `, [newTo.rows[0].id, toSnap]);
  await client.query("INSERT INTO roster_entries(snapshot_id,player_id,purchase_price,role_at_snapshot) VALUES($1,$2,$3,$4)",
    [newTo.rows[0].id, player.player_id, player.purchase_price, player.role_at_snapshot]);
  const sourceKey = hash([operation.operationId || "", operation.date || "", player.player_id, from.id, to.id, operation.creditsOut, operation.creditsIn].join("|"));
  await client.query(`
    INSERT INTO fantasy_transfers(
      season_id,source_key,source_operation_id,player_id,player_name,from_team_id,to_team_id,
      operation_type,credits,credits_seller_paid,credits_seller_received,operation_date,notes,imported_by
    ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
  `, [
    seasonId, sourceKey, operation.operationId || null, player.player_id, player.name, from.id, to.id,
    operation.type || null, operation.creditsIn - operation.creditsOut, operation.creditsOut,
    operation.creditsIn, operation.date, operation.notes || null, importedBy || null
  ]);
}

export async function importTransfersFromXlsx(pool, buffer, importedBy) {
  const rows = readXlsxSheet(buffer, "SCAMBI");
  if (!rows.length) throw new Error('Il foglio "SCAMBI" è vuoto.');
  const headers = rows[0].map(norm);
  const col = (...names) => {
    for (const name of names) { const i = headers.indexOf(norm(name)); if (i >= 0) return i; }
    return -1;
  };
  const confirmedCol = col("Confermato", "Confermata");
  if (confirmedCol < 0) throw new Error('Nel foglio SCAMBI manca la colonna "Confermato".');
  const get = (row, index) => index < 0 ? "" : row[index] ?? "";
  const twoSided = col("Giocatore ceduto da A", "Giocatore dato da A") >= 0 &&
    col("Giocatore ceduto da B", "Giocatore dato da B") >= 0;
  const pending = [];
  let ignored = 0;
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i] || [];
    if (!confirmed(get(row, confirmedCol))) {
      if (row.some(v => val(v))) ignored++;
      continue;
    }
    const date = dateValue(get(row, col("Data")));
    const operationId = val(get(row, col("ID operazione", "ID scambio")));
    const notes = val(get(row, col("Note")));
    if (twoSided) {
      const teamA = val(get(row, col("Squadra A", "Squadra 1")));
      const playerAName = val(get(row, col("Giocatore ceduto da A", "Giocatore dato da A")));
      const teamB = val(get(row, col("Squadra B", "Squadra 2")));
      const playerBName = val(get(row, col("Giocatore ceduto da B", "Giocatore dato da B")));
      if (!teamA && !playerAName && !teamB && !playerBName) continue;
      if (!teamA || !playerAName || !teamB || !playerBName) {
        throw new Error("Riga " + (i + 1) + ": per uno scambio servono entrambe le squadre e i due giocatori ceduti.");
      }
      pending.push({
        kind: "exchange", rowNumber: i + 1, date, operationId, notes, teamAName: teamA, playerAName,
        teamBName: teamB, playerBName,
        creditsOutA: creditValue(get(row, col("Crediti ceduti da A", "Crediti A ceduti"))),
        creditsInA: creditValue(get(row, col("Crediti ricevuti da A", "Crediti A ricevuti")))
      });
    } else {
      const playerName = val(get(row, col("Giocatore")));
      const fromName = val(get(row, col("Squadra cedente attuale")));
      const toName = val(get(row, col("Squadra acquirente")));
      if (!playerName && !fromName && !toName) continue;
      if (!playerName || !fromName || !toName) throw new Error("Riga " + (i + 1) + ": giocatore, cedente e acquirente sono obbligatori.");
      pending.push({
        kind: "single", rowNumber: i + 1, date, operationId, notes, playerName,
        fromName, toName, type: val(get(row, col("Tipo operazione"))),
        creditsOut: creditValue(get(row, col("Crediti ceduti")) || get(row, col("Crediti"))),
        creditsIn: creditValue(get(row, col("Crediti ricevuti")))
      });
    }
  }
  if (!pending.length) throw new Error('Nessuna riga confermata nel foglio "SCAMBI". Imposta "Confermato" su Sì.');

  await ensureTransferSchema(pool);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const season = await client.query("SELECT id FROM seasons WHERE is_active=TRUE LIMIT 1");
    if (!season.rowCount) throw new Error("Non è configurata una stagione attiva.");
    const seasonId = season.rows[0].id;
    const teamsResult = await client.query("SELECT id,name FROM teams WHERE season_id=$1 AND is_active=TRUE", [seasonId]);
    const teams = new Map(teamsResult.rows.map(t => [norm(t.name), t]));
    // Congela la prima rosa disponibile per tutte le squadre prima di applicare
    // qualsiasi scambio, non soltanto per le due squadre coinvolte nella prima riga.
    for (const team of teamsResult.rows) {
      await preserveInitialRoster(client, seasonId, team.id, team.name);
    }
    const teamFor = name => {
      const team = teams.get(norm(name));
      if (!team) throw new Error("Riga: squadra non riconosciuta nel file: " + name + ".");
      return team;
    };
    let imported = 0, duplicates = 0;
    for (const item of pending) {
      if (item.kind === "exchange") {
        const teamA = teamFor(item.teamAName), teamB = teamFor(item.teamBName);
        const operationId = item.operationId || hash([
          item.date || "", teamA.id, item.playerAName, teamB.id, item.playerBName,
          item.creditsOutA, item.creditsInA
        ].join("|"));
        const already = await client.query(
          "SELECT COUNT(*)::int AS n FROM fantasy_transfers WHERE season_id=$1 AND source_operation_id=$2",
          [seasonId, operationId]
        );
        if (already.rowCount && Number(already.rows[0].n) === 2) { duplicates++; continue; }
        if (already.rowCount && Number(already.rows[0].n) !== 0) throw new Error("Lo scambio " + operationId + " risulta importato solo in parte: serve una verifica prima di continuare.");
        await moveTwoPlayers(client, seasonId, { ...item, operationId, teamA, teamB }, importedBy);
      } else {
        const from = teamFor(item.fromName), to = teamFor(item.toName);
        const sourceKey = hash([item.operationId || "", item.date || "", item.playerName, from.id, to.id, item.creditsOut, item.creditsIn].join("|"));
        const old = await client.query("SELECT id FROM fantasy_transfers WHERE season_id=$1 AND source_key=$2", [seasonId, sourceKey]);
        if (old.rowCount) { duplicates++; continue; }
        await moveSinglePlayer(client, seasonId, { ...item, from, to }, importedBy);
      }
      imported++;
    }
    await client.query("COMMIT");
    return { imported, duplicates, ignored, playersMoved: pending.filter(x => x.kind === "exchange").length * 2 + pending.filter(x => x.kind === "single").length };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}

export async function listRecentTransfers(pool) {
  await ensureTransferSchema(pool);
  return pool.query(`
    SELECT ft.player_name,tf.name AS seller,tt.name AS buyer,ft.credits,ft.credits_seller_paid,ft.credits_seller_received,ft.operation_type,ft.operation_date
    FROM fantasy_transfers ft
    JOIN teams tf ON tf.id=ft.from_team_id JOIN teams tt ON tt.id=ft.to_team_id
    JOIN seasons s ON s.id=ft.season_id
    WHERE s.is_active=TRUE
    ORDER BY ft.operation_date DESC NULLS LAST,ft.imported_at DESC,ft.id DESC LIMIT 20
  `);
}
