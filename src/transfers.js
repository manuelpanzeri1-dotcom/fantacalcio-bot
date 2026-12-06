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
  await pool.query(`ALTER TABLE fantasy_transfers ADD COLUMN IF NOT EXISTS credits_seller_paid NUMERIC(10,2) NOT NULL DEFAULT 0`);
  await pool.query(`ALTER TABLE fantasy_transfers ADD COLUMN IF NOT EXISTS credits_seller_received NUMERIC(10,2) NOT NULL DEFAULT 0`);
}

export async function importTransfersFromXlsx(pool, buffer, importedBy) {
  const rows = readXlsxSheet(buffer, "SCAMBI");
  if (!rows.length) throw new Error('Il foglio "SCAMBI" è vuoto.');
  const headers = rows[0].map(norm), col = name => headers.indexOf(norm(name));
  const required = ["Giocatore", "Squadra cedente attuale", "Squadra acquirente", "Confermato"];
  const missing = required.filter(name => col(name) < 0);
  if (missing.length) throw new Error("Colonne mancanti nel foglio SCAMBI: " + missing.join(", ") + ".");
  const get = (row, name) => col(name) < 0 ? "" : row[col(name)];
  const pending = [];
  let ignored = 0;
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i] || [], player = val(get(row, "Giocatore"));
    const from = val(get(row, "Squadra cedente attuale")), to = val(get(row, "Squadra acquirente"));
    if (!player && !from && !to) continue;
    if (!confirmed(get(row, "Confermato"))) { ignored++; continue; }
    if (!player || !from || !to) throw new Error("Riga " + (i + 1) + ": giocatore, cedente e acquirente sono obbligatori.");
    if (norm(from) === norm(to)) throw new Error("Riga " + (i + 1) + ": cedente e acquirente coincidono.");
    const legacyCredits = creditValue(get(row, "Crediti"));
    const creditsSellerPaid = col("Crediti ceduti") >= 0 ? creditValue(get(row, "Crediti ceduti")) : legacyCredits;
    const creditsSellerReceived = col("Crediti ricevuti") >= 0 ? creditValue(get(row, "Crediti ricevuti")) : 0;
    const credits = creditsSellerReceived - creditsSellerPaid;
    const date = dateValue(get(row, "Data"));
    const opId = val(get(row, "ID operazione")), type = val(get(row, "Tipo operazione")), notes = val(get(row, "Note"));
    const key = [opId || "", date || "", player, from, to, type, creditsSellerPaid, creditsSellerReceived].map(norm).join("|");
    pending.push({ rowNumber:i+1, player, from, to, credits, creditsSellerPaid, creditsSellerReceived, date, opId, type, notes,
      sourceKey:createHash("sha256").update(key).digest("hex") });
  }
  if (!pending.length) throw new Error('Nessuna riga confermata nel foglio "SCAMBI". Imposta "Confermato" su Sì.');

  await ensureTransferSchema(pool);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const season = await client.query("SELECT id FROM seasons WHERE is_active=TRUE LIMIT 1");
    if (!season.rowCount) throw new Error("Non è configurata una stagione attiva.");
    const sid = season.rows[0].id;
    const teams = await client.query("SELECT id,name FROM teams WHERE season_id=$1 AND is_active=TRUE", [sid]);
    const teamMap = new Map(teams.rows.map(t => [norm(t.name), t]));
    const seen = new Set();
    let imported = 0, duplicates = 0;
    for (const x of pending) {
      if (seen.has(x.sourceKey)) { duplicates++; continue; }
      seen.add(x.sourceKey);
      const old = await client.query("SELECT id FROM fantasy_transfers WHERE season_id=$1 AND source_key=$2", [sid,x.sourceKey]);
      if (old.rowCount) { duplicates++; continue; }
      const seller = teamMap.get(norm(x.from)), buyer = teamMap.get(norm(x.to));
      if (!seller || !buyer) throw new Error("Riga " + x.rowNumber + ": squadra non trovata (" + (!seller ? x.from : x.to) + ").");
      const sellerSnap = await client.query("SELECT id FROM roster_snapshots WHERE team_id=$1 ORDER BY captured_at DESC,id DESC LIMIT 1", [seller.id]);
      if (!sellerSnap.rowCount) throw new Error("Rosa attuale non disponibile per " + x.from + ".");
      const found = await client.query(`
        SELECT re.player_id,re.purchase_price,re.role_at_snapshot,p.name
        FROM roster_entries re JOIN players p ON p.id=re.player_id
        WHERE re.snapshot_id=$1 AND lower(trim(p.name))=lower(trim($2))
      `, [sellerSnap.rows[0].id,x.player]);
      if (found.rowCount !== 1) throw new Error("Riga " + x.rowNumber + ": " + x.player + " risulta " + (found.rowCount ? "duplicato" : "assente") + " nella rosa di " + x.from + ".");
      const player = found.rows[0];
      const buyerSnap = await client.query("SELECT id FROM roster_snapshots WHERE team_id=$1 ORDER BY captured_at DESC,id DESC LIMIT 1", [buyer.id]);
      if (!buyerSnap.rowCount) throw new Error("Rosa attuale non disponibile per " + x.to + ".");
      const already = await client.query("SELECT 1 FROM roster_entries WHERE snapshot_id=$1 AND player_id=$2", [buyerSnap.rows[0].id,player.player_id]);
      if (already.rowCount) throw new Error(x.player + " risulta già nella rosa di " + x.to + ".");

      const sellerNew = await client.query("INSERT INTO roster_snapshots(team_id,captured_at) VALUES($1,NOW()) RETURNING id", [seller.id]);
      await client.query(`
        INSERT INTO roster_entries(snapshot_id,player_id,purchase_price,role_at_snapshot)
        SELECT $1,player_id,purchase_price,role_at_snapshot FROM roster_entries
        WHERE snapshot_id=$2 AND player_id<>$3
      `, [sellerNew.rows[0].id,sellerSnap.rows[0].id,player.player_id]);
      const buyerNew = await client.query("INSERT INTO roster_snapshots(team_id,captured_at) VALUES($1,NOW()) RETURNING id", [buyer.id]);
      await client.query(`
        INSERT INTO roster_entries(snapshot_id,player_id,purchase_price,role_at_snapshot)
        SELECT $1,player_id,purchase_price,role_at_snapshot FROM roster_entries WHERE snapshot_id=$2
      `, [buyerNew.rows[0].id,buyerSnap.rows[0].id]);
      await client.query("INSERT INTO roster_entries(snapshot_id,player_id,purchase_price,role_at_snapshot) VALUES($1,$2,$3,$4)",
        [buyerNew.rows[0].id,player.player_id,player.purchase_price,player.role_at_snapshot]);
      await client.query(`
        INSERT INTO fantasy_transfers(season_id,source_key,source_operation_id,player_id,player_name,from_team_id,to_team_id,operation_type,credits,credits_seller_paid,credits_seller_received,operation_date,notes,imported_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
      `, [sid,x.sourceKey,x.opId || null,player.player_id,player.name,seller.id,buyer.id,x.type || null,x.credits,x.creditsSellerPaid,x.creditsSellerReceived,x.date,x.notes || null,importedBy || null]);
      imported++;
    }
    await client.query("COMMIT");
    return { imported, duplicates, ignored };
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
