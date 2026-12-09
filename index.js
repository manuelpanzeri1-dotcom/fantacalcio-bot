

import makeWASocket, {
  DisconnectReason,
  BufferJSON,
  initAuthCreds,
  proto,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  downloadMediaMessage
} from "@whiskeysockets/baileys";

import P from "pino";
import qrcode from "qrcode-terminal";
import pg from "pg";
import http from "node:http";
import { ensureV2Schema, sendAutomaticGazzetta, handleV2Command } from "./src/fantafulcho-v2.js";
import { importTransfersFromXlsx, listRecentTransfers } from "./src/transfers.js";
import { importLeagueXlsx } from "./src/league-import.js";

const { Pool } = pg;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

const logger = P({ level: "silent" });

function encode(value) {
  return JSON.parse(JSON.stringify(value, BufferJSON.replacer));
}

function decode(value) {
  return JSON.parse(JSON.stringify(value), BufferJSON.reviver);
}

// Recupero WhatsApp controllato: conserva una copia privata delle sole credenziali
// prima di azzerarle. Il marker persistente impedisce reset ripetuti ai riavvii.
async function resetWhatsAppSessionSafely() {
  if (process.env.WHATSAPP_RESET_SESSION !== "YES") return;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`
      CREATE TABLE IF NOT EXISTS whatsapp_auth (
        category TEXT NOT NULL,
        key_id TEXT NOT NULL,
        data JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (category, key_id)
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS whatsapp_auth_recovery_backup (
        recovery_id SMALLINT NOT NULL,
        category TEXT NOT NULL,
        key_id TEXT NOT NULL,
        data JSONB NOT NULL,
        original_updated_at TIMESTAMPTZ NOT NULL,
        backed_up_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (recovery_id, category, key_id)
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS whatsapp_auth_recovery_runs (
        id SMALLINT PRIMARY KEY CHECK (id = 1),
        backed_up_rows INTEGER NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const previous = await client.query(
      "SELECT backed_up_rows, created_at FROM whatsapp_auth_recovery_runs WHERE id = 1"
    );
    if (previous.rowCount) {
      await client.query("COMMIT");
      console.log(
        "RECUPERO WHATSAPP: già eseguito il " +
        new Date(previous.rows[0].created_at).toISOString() +
        "; nessun nuovo reset."
      );
      return;
    }

    const backup = await client.query(`
      INSERT INTO whatsapp_auth_recovery_backup
        (recovery_id, category, key_id, data, original_updated_at)
      SELECT 1, category, key_id, data, updated_at
      FROM whatsapp_auth
      ON CONFLICT (recovery_id, category, key_id) DO NOTHING
    `);

    const deleted = await client.query("DELETE FROM whatsapp_auth");
    if (deleted.rowCount !== backup.rowCount) {
      throw new Error("Conteggio backup/reset non coerente: transazione annullata.");
    }

    await client.query(
      "INSERT INTO whatsapp_auth_recovery_runs (id, backed_up_rows) VALUES (1, $1)",
      [backup.rowCount]
    );
    await client.query("COMMIT");
    console.log(
      "RECUPERO WHATSAPP COMPLETATO: " + backup.rowCount +
      " record messi al sicuro; solo le credenziali WhatsApp sono state azzerate."
    );
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    throw error;
  } finally {
    client.release();
  }
}

async function createAuthState() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS whatsapp_auth (
      category TEXT NOT NULL,
      key_id TEXT NOT NULL,
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (category, key_id)
    )
  `);

  const read = async (category, keyId) => {
    const result = await pool.query(
      "SELECT data FROM whatsapp_auth WHERE category = $1 AND key_id = $2",
      [category, keyId]
    );
    return result.rows[0] ? decode(result.rows[0].data) : null;
  };

  const creds = await read("creds", "main") || initAuthCreds();

  // Serializza tutte le scritture auth: gli aggiornamenti Signal non devono
  // sovrapporsi quando Baileys emette più eventi ravvicinati.
  let authWriteQueue = Promise.resolve();
  const enqueueAuthWrite = (operation) => {
    const next = authWriteQueue.then(operation, operation);
    authWriteQueue = next.catch(() => {});
    return next;
  };

  const state = {
    creds,
    keys: {
      get: async (type, ids) => {
        if (!ids.length) return {};

        const result = await pool.query(
          "SELECT key_id, data FROM whatsapp_auth WHERE category = $1 AND key_id = ANY($2::text[])",
          [type, ids]
        );

        const data = {};
        for (const row of result.rows) {
          let value = decode(row.data);

          if (type === "app-state-sync-key" && value) {
            value = proto.Message.AppStateSyncKeyData.fromObject(value);
          }

          data[row.key_id] = value;
        }

        return data;
      },

      set: async (entries) => enqueueAuthWrite(async () => {
        for (const category of Object.keys(entries)) {
          const values = entries[category] || {};

          for (const keyId of Object.keys(values)) {
            const value = values[keyId];

            if (value === null) {
              await pool.query(
                "DELETE FROM whatsapp_auth WHERE category = $1 AND key_id = $2",
                [category, keyId]
              );
            } else {
              await pool.query(
                `INSERT INTO whatsapp_auth (category, key_id, data)
                 VALUES ($1, $2, $3::jsonb)
                 ON CONFLICT (category, key_id)
                 DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`,
                [category, keyId, JSON.stringify(encode(value))]
              );
            }
          }
        }
      })
    }
  };

  const saveCreds = async () => enqueueAuthWrite(async () => {
    await pool.query(
      `INSERT INTO whatsapp_auth (category, key_id, data)
       VALUES ('creds', 'main', $1::jsonb)
       ON CONFLICT (category, key_id)
       DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`,
      [JSON.stringify(encode(creds))]
    );
  });

  return { state, saveCreds };
}

let reconnectTimer;
let lockRetryTimer = null;
let stopping = false;

// Una sola istanza può possedere la sessione WhatsApp condivisa su PostgreSQL.
// Il client dedicato mantiene il lock advisory per tutta la vita del processo.
let whatsappLockClient = null;
let whatsappLockAcquired = false;
const WHATSAPP_LOCK_ID = 731904226;

async function acquireWhatsAppSingletonLock() {
  if (whatsappLockAcquired) return true;
  if (!whatsappLockClient) whatsappLockClient = await pool.connect();

  const result = await whatsappLockClient.query(
    "SELECT pg_try_advisory_lock($1::bigint) AS acquired",
    [WHATSAPP_LOCK_ID]
  );

  whatsappLockAcquired = result.rows[0]?.acquired === true;
  if (!whatsappLockAcquired) {
    console.error("WHATSAPP NON AVVIATO: un'altra istanza possiede già la sessione condivisa.");
    whatsappLockClient.release();
    whatsappLockClient = null;
    return false;
  }

  console.log("Lock singleton WhatsApp acquisito: questa istanza è l'unica autorizzata.");
  return true;
}

// Limite comandi: 5 per persona in una finestra mobile di 3 minuti.
// Dopo i primi due avvisi di superamento, il bot ignora in silenzio gli altri comandi fino al reset.
const comandiPerUtente = new Map();
const LIMITE_COMANDI = 5;
const FINESTRA_COMANDI_MS = 3 * 60 * 1000;
const MAX_AVVISI_LIMITE = 2;
const OWNER_JID = (process.env.OWNER_JID || "").trim();
const EASTER_EGG_COMMANDS = new Set([
  "!jamme ja", "!viva il duce", "!ritiro", "!mattia gay",
  "!cambiaso out", "!67", "!zitto"
]);

async function ensureTimeoutSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS group_timeouts (
      group_jid TEXT NOT NULL,
      participant_jid TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      created_by TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (group_jid, participant_jid)
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS group_bot_silences (
      group_jid TEXT NOT NULL,
      participant_jid TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (group_jid, participant_jid)
    )
  `);
}

async function ensureEasterEggSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS easter_egg_cooldowns (
      whatsapp_jid TEXT PRIMARY KEY,
      last_used_at TIMESTAMPTZ NOT NULL
    )
  `);
}

async function reserveEasterEgg(jid) {
  const reserved = await pool.query(`
    INSERT INTO easter_egg_cooldowns(whatsapp_jid,last_used_at)
    VALUES ($1,NOW())
    ON CONFLICT (whatsapp_jid) DO UPDATE
      SET last_used_at=NOW()
      WHERE easter_egg_cooldowns.last_used_at <= NOW() - INTERVAL '10 minutes'
    RETURNING last_used_at
  `, [jid]);
  if (reserved.rowCount) return { allowed: true, seconds: 0 };
  const remaining = await pool.query(`
    SELECT GREATEST(0,CEIL(EXTRACT(EPOCH FROM
      (last_used_at + INTERVAL '10 minutes' - NOW())))::int) AS seconds
    FROM easter_egg_cooldowns WHERE whatsapp_jid=$1
  `, [jid]);
  return { allowed: false, seconds: Number(remaining.rows[0]?.seconds || 0) };
}

async function isAuthorizedBotGroup(chat) {
  if (!chat || !chat.endsWith("@g.us")) return false;
  const result = await pool.query("SELECT group_jid FROM bot_authorized_group WHERE id=1");
  return result.rows[0]?.group_jid === chat;
}

async function sendMessageSafe(sock, chat, payload, options) {
  if (chat?.endsWith("@g.us") && !(await isAuthorizedBotGroup(chat))) {
    console.warn("[INVIO BLOCCATO] Gruppo non autorizzato:", chat);
    return null;
  }
  return options === undefined
    ? sock.sendMessage(chat, payload)
    : sock.sendMessage(chat, payload, options);
}

function formatMatchScore(value) {
  if (value === null || value === undefined || value === "") return "-";
  const number = Number(value);
  if (!Number.isFinite(number)) return "-";
  return Number.isInteger(number) ? String(number) : String(Number(number.toFixed(1)));
}

function comandoRiconosciuto(comando) {
  const esatti = new Set([
    "!mattia gay",
    "!zitto",
    "!jamme ja",
    "!viva il duce",
    "!ritiro",
    "!cambiaso out",
    "!67",
    "!bot",
    "!help",
    "!formazione",
    "!classifica",
    "!rose",
    "!calendario",
    "!calendario completo",
    "!risultati",
    "!ultimi",
    "!attacco",
    "!difesa",
    "!forma",
    "!giornata",
    "!stato",
    "!legends",
    "!profilo",
    "!livello",
    "!missioni",
    "!statistiche",
    "!trofei",
    "!halloffame",
    "!classificalegends",
    "!classificatrofei",
    "!eventi",
    "!attiva-gruppo",
    "!botmute", "!botunmute",
    "!timeout", "!time out", "!untimeout",
    "!scambi", "!valutascambio", "!consigliascambio",
    "!giornale", "!pagelle", "!mvp", "!flop", "!record", "!casa", "!trasferta", "!trash", "!processo"
  ]);

  return esatti.has(comando) || /^!zitto(?:\s+.+)?$/.test(comando) || comando.startsWith("!missioni ") || comando.startsWith("!statistiche ") ||
    /^!botmute\s+.+$/.test(comando) || /^!botunmute\s+.+$/.test(comando) ||
    /^!timeout\s+.+$/.test(comando) || /^!time\s+out\s+.+$/.test(comando) || /^!untimeout\s+.+$/.test(comando) ||
    /^!rosa(?:\s|$)/.test(comando) ||
    /^!confronto(?:\s|$)/.test(comando) ||
    /^!collega\s+.+/.test(comando) ||
    /^!conferma\s+\d+$/.test(comando) ||
    /^!rifiuta\s+\d+$/.test(comando) ||
    /^!soprannome\s+.+/.test(comando) ||
    /^!legends\s+(?:attiva|disattiva|aggiorna)$/.test(comando) ||
    /^!(?:andamento|scontri|domanda)\s+.+/.test(comando) ||
    /^!formazione\s+.+$/.test(comando) ||
    /^!analisirosa(?:\s+.+)?$/.test(comando) ||
    /^!valutascambio\s+.+$/.test(comando) ||
    /^!consigliascambio(?:\s+.+)?$/.test(comando);
}


// ---------------- FANTAFULCHO LEGENDS ----------------
async function ensureLegendsSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS bot_authorized_group (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      group_jid TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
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
      ON legends_link_requests(requester_jid) WHERE status = 'pending';
    CREATE TABLE IF NOT EXISTS legends_xp_events (
      id BIGSERIAL PRIMARY KEY,
      whatsapp_jid TEXT NOT NULL REFERENCES legends_profiles(whatsapp_jid),
      season_id BIGINT NOT NULL REFERENCES seasons(id),
      matchday_id BIGINT REFERENCES matchdays(id),
      event_key TEXT NOT NULL,
      event_type TEXT NOT NULL,
      xp INTEGER NOT NULL CHECK (xp > 0),
      description TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (whatsapp_jid, event_key)
    );
    CREATE TABLE IF NOT EXISTS legends_mission_catalog (
      code TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      xp_reward INTEGER NOT NULL CHECK (xp_reward > 0),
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
      UNIQUE (whatsapp_jid, mission_code, mission_key)
    );
    CREATE TABLE IF NOT EXISTS legends_trophies (
      id BIGSERIAL PRIMARY KEY,
      whatsapp_jid TEXT NOT NULL REFERENCES legends_profiles(whatsapp_jid),
      trophy_code TEXT NOT NULL,
      season_id BIGINT NOT NULL REFERENCES seasons(id),
      matchday_id BIGINT REFERENCES matchdays(id),
      details JSONB NOT NULL DEFAULT '{}'::jsonb,
      awarded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (whatsapp_jid, trophy_code, season_id, matchday_id)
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
      PRIMARY KEY (group_jid, week_key)
    );
    CREATE TABLE IF NOT EXISTS legends_matchday_report_sends (
      group_jid TEXT NOT NULL,
      matchday_id BIGINT NOT NULL REFERENCES matchdays(id),
      whatsapp_jid TEXT NOT NULL REFERENCES legends_profiles(whatsapp_jid),
      sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (group_jid, matchday_id, whatsapp_jid)
    );
    CREATE TABLE IF NOT EXISTS legends_matchday_summary_sends (
      group_jid TEXT NOT NULL,
      matchday_id BIGINT NOT NULL REFERENCES matchdays(id),
      sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (group_jid, matchday_id)
    );
    INSERT INTO legends_mission_catalog(code,title,description,xp_reward,is_active) VALUES
      ('first_win','Prima vittoria','Vinci la tua prima partita Fantafulcho',40,TRUE),
      ('three_goals','Tris offensivo','Segna almeno 3 gol in una partita',25,TRUE),
      ('win_streak_3','Tre di fila','Ottieni 3 vittorie consecutive',60,TRUE),
      ('first_goal','Primo sangue','Segna il tuo primo gol della stagione',15,TRUE),
      ('clean_sheet','Muro difensivo','Vinci una partita senza subire gol',20,TRUE),
      ('poker_4','Poker d’assi','Segna almeno 4 gol in una partita',35,TRUE),
      ('win_streak_5','Inarrestabile','Ottieni 5 vittorie consecutive',45,TRUE),
      ('comeback_win','Rimonta leggendaria','Vinci dopo aver perso la partita precedente',40,TRUE),
      ('war_machine','Macchina da guerra','Segna almeno 5 gol in una partita',75,TRUE),
      ('win_streak_10','Dominatore','Ottieni 10 vittorie consecutive',100,TRUE),
      ('round_king','Re della giornata','Segna più gol di tutti nella giornata',60,TRUE),
      ('heavy_points','Punti pesanti','Raggiungi almeno 80 fantapunti in una giornata (richiede l’importazione dei fantapunti Leghe)',20,FALSE),
      ('double_trouble','[FACILE] Doppietta','Segna almeno 2 gol in una partita',20,TRUE),
      ('win_by_two','[MEDIA] Vittoria convincente','Vinci una partita con almeno 2 gol di scarto',35,TRUE),
      ('six_goals','[DIFFICILE] Settebello','Segna almeno 6 gol in una partita',90,TRUE),
      ('unbeaten_five','[DIFFICILE] Muro di gomma','Resta imbattuto per 5 giornate consecutive',80,TRUE),
      ('home_win','Fattore campo','Vinci una partita giocata in casa',25,TRUE),
      ('away_win','Colpo in trasferta','Vinci una partita fuori casa',35,TRUE),
      ('narrow_win','Vittoria al fotofinish','Vinci con un solo gol di scarto',30,TRUE),
      ('score_one','Minimo indispensabile','Segna esattamente un gol in una giornata',15,TRUE),
      ('score_two','Doppia firma','Segna esattamente due gol in una giornata',20,TRUE),
      ('dramatic_draw','Pareggio pirotecnico','Pareggia segnando almeno 2 gol',35,TRUE),
      ('goal_festival','Notte dei bomber','Partecipa a una partita con almeno 6 gol totali',35,TRUE),
      ('no_goal_loss','Attacco in sciopero','Perdi una partita senza segnare',15,TRUE),
      ('high_scoring_loss','Sconfitta agrodolce','Segna almeno 3 gol ma perdi',30,TRUE),
      ('two_unbeaten','Passo da imbattibile','Resta imbattuto per 2 giornate consecutive',30,TRUE)
    ON CONFLICT (code) DO NOTHING;
  `);
}

function legendsLevel(xp) {
  return Math.floor(Math.sqrt(Math.max(0, Number(xp) || 0) / 100)) + 1;
}

function legendsLevelFloor(level) {
  return Math.pow(Math.max(0, level - 1), 2) * 100;
}

async function legendsIsGroupAdmin(sock, chat, sender) {
  try {
    const metadata = await sock.groupMetadata(chat);
    const admin = metadata.participants.find(p => p.id === sender);
    return !!admin && (admin.admin === 'admin' || admin.admin === 'superadmin');
  } catch (error) {
    console.error('Verifica amministratore Legends non riuscita:', error?.message || error);
    return false;
  }
}

async function legendsAwardXp(jid, seasonId, matchdayId, eventKey, eventType, xp, description, groupJid = null, sock = null) {
  if (!xp || xp < 1) return false;
  const before = await pool.query(`SELECT COALESCE(SUM(xp),0)::int AS xp,
      COALESCE($2, p.group_jid) AS group_jid
    FROM legends_profiles p LEFT JOIN legends_xp_events x ON x.whatsapp_jid=p.whatsapp_jid
    WHERE p.whatsapp_jid=$1 GROUP BY p.group_jid`, [jid, groupJid]);
  const oldXp = Number(before.rows[0]?.xp || 0);
  const notifyGroup = groupJid || before.rows[0]?.group_jid || null;
  const result = await pool.query(`
    INSERT INTO legends_xp_events
      (whatsapp_jid, season_id, matchday_id, event_key, event_type, xp, description)
    VALUES ($1,$2,$3,$4,$5,$6,$7)
    ON CONFLICT (whatsapp_jid, event_key) DO NOTHING
    RETURNING id
  `, [jid, seasonId, matchdayId, eventKey, eventType, xp, description]);
  if (!result.rowCount) return false;
  await pool.query(`
    INSERT INTO legends_events(whatsapp_jid,group_jid,event_type,message)
    VALUES ($1,$2,$3,$4)
  `, [jid, notifyGroup, eventType, `+${xp} XP: ${description}`]);
  const newXp = oldXp + Number(xp);
  if (legendsLevel(newXp) > legendsLevel(oldXp)) {
    const message = `🎉 LEVEL UP! ${description}\nNuovo livello: ${legendsLevel(newXp)} (${newXp} XP)`;
    await pool.query(`INSERT INTO legends_events(whatsapp_jid,group_jid,event_type,message)
      VALUES ($1,$2,'level_up',$3)`, [jid, notifyGroup, message]);
    // Level up registrato negli eventi Legends; niente messaggio separato nel gruppo.
  }
  return true;
}

async function legendsCompleteMission(jid, seasonId, matchdayId, code, missionKey, groupJid = null, sock = null) {
  const mission = await pool.query(
    'SELECT title, xp_reward FROM legends_mission_catalog WHERE code=$1 AND is_active=TRUE', [code]
  );
  if (!mission.rowCount) return false;
  const m = mission.rows[0];
  const done = await pool.query(`
    INSERT INTO legends_mission_completions
      (whatsapp_jid,mission_code,mission_key,season_id,matchday_id,xp_awarded)
    VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (whatsapp_jid,mission_code,mission_key) DO NOTHING
    RETURNING id
  `, [jid, code, missionKey, seasonId, matchdayId, m.xp_reward]);
  if (!done.rowCount) return false;
  await legendsAwardXp(jid, seasonId, matchdayId,
    `mission:${code}:${missionKey}`, 'mission', Number(m.xp_reward), `Missione completata: ${m.title}`, groupJid, sock);
  const profile = await pool.query('SELECT group_jid FROM legends_profiles WHERE whatsapp_jid=$1', [jid]);
  const notifyGroup = groupJid || profile.rows[0]?.group_jid;
  // Missione registrata negli eventi Legends; niente messaggio separato nel gruppo.
  return true;
}

async function processLegendsFinalizedMatchdays(groupJid = null, sock = null) {
  const active = await pool.query('SELECT id FROM seasons WHERE is_active=TRUE LIMIT 1');
  if (!active.rowCount) return { processed: 0, awarded: 0 };
  const seasonId = active.rows[0].id;
  const rounds = await pool.query(`
    SELECT md.id, md.number
    FROM matchdays md
    WHERE md.season_id=$1
      AND (SELECT COUNT(*) FROM matches m WHERE m.matchday_id=md.id) =
          (SELECT CEIL(COUNT(*)::numeric / 2) FROM teams t WHERE t.season_id=md.season_id AND t.is_active=TRUE)
      AND NOT EXISTS (SELECT 1 FROM matches m WHERE m.matchday_id=md.id
        AND (m.status IS DISTINCT FROM 'played' OR m.home_score IS NULL OR m.away_score IS NULL))
    ORDER BY md.number
  `, [seasonId]);
  let awarded = 0;
  for (const round of rounds.rows) {
    const matches = await pool.query(`
      SELECT m.id, m.home_team_id, m.away_team_id,
             m.home_score, m.away_score,
             th.name AS home_name, ta.name AS away_name
      FROM matches m
      JOIN teams th ON th.id=m.home_team_id
      JOIN teams ta ON ta.id=m.away_team_id
      WHERE m.matchday_id=$1 AND m.status='played'
      ORDER BY m.id
    `, [round.id]);
    if (!matches.rowCount) continue;
    for (const match of matches.rows) {
      for (const side of [
        {teamId: match.home_team_id, goals: Number(match.home_score), against: Number(match.away_score), name: match.home_name, isHome: true},
        {teamId: match.away_team_id, goals: Number(match.away_score), against: Number(match.home_score), name: match.away_name, isHome: false}
      ]) {
        const profiles = await pool.query('SELECT whatsapp_jid FROM legends_profiles WHERE team_id=$1', [side.teamId]);
        const resultXp = side.goals > side.against ? 20 : side.goals === side.against ? 10 : 5;
        const goalXp = Math.min(Math.max(0, side.goals), 5) * 2;
        for (const profile of profiles.rows) {
          const jid = profile.whatsapp_jid;
          if (await legendsAwardXp(jid, seasonId, round.id, `match:${match.id}:result`, 'match_result', resultXp,
            side.goals > side.against ? 'Vittoria in campionato' : side.goals === side.against ? 'Pareggio in campionato' : 'Partita disputata', groupJid, sock)) awarded++;
          if (goalXp && await legendsAwardXp(jid, seasonId, round.id, `match:${match.id}:goals`, 'goals', goalXp,
            `${side.goals} gol segnati da ${side.name}`, groupJid, sock)) awarded++;
          if (side.goals > side.against) {
            await legendsCompleteMission(jid, seasonId, round.id, 'first_win', 'career:first_win', groupJid, sock);
          }
          if (side.goals >= 3) {
            await legendsCompleteMission(jid, seasonId, round.id, 'three_goals', `round:${round.id}`, groupJid, sock);
          }
          if (side.goals >= 2) {
            await legendsCompleteMission(jid, seasonId, round.id, 'double_trouble', `round:${round.id}`, groupJid, sock);
          }
          if (side.goals >= 6) {
            await legendsCompleteMission(jid, seasonId, round.id, 'six_goals', `round:${round.id}`, groupJid, sock);
          }
          if (side.goals > side.against + 1) {
            await legendsCompleteMission(jid, seasonId, round.id, 'win_by_two', `round:${round.id}`, groupJid, sock);
          }
          if (side.goals > 0) {
            await legendsCompleteMission(jid, seasonId, round.id, 'first_goal', 'career:first_goal', groupJid, sock);
          }
          if (side.goals > side.against && side.against === 0) {
            await legendsCompleteMission(jid, seasonId, round.id, 'clean_sheet', `round:${round.id}`, groupJid, sock);
          }
          if (side.isHome && side.goals > side.against) {
            await legendsCompleteMission(jid, seasonId, round.id, 'home_win', `round:${round.id}`, groupJid, sock);
          }
          if (!side.isHome && side.goals > side.against) {
            await legendsCompleteMission(jid, seasonId, round.id, 'away_win', `round:${round.id}`, groupJid, sock);
          }
          if (side.goals > side.against && side.goals - side.against === 1) {
            await legendsCompleteMission(jid, seasonId, round.id, 'narrow_win', `round:${round.id}`, groupJid, sock);
          }
          if (side.goals === 1) {
            await legendsCompleteMission(jid, seasonId, round.id, 'score_one', `round:${round.id}`, groupJid, sock);
          }
          if (side.goals === 2) {
            await legendsCompleteMission(jid, seasonId, round.id, 'score_two', `round:${round.id}`, groupJid, sock);
          }
          if (side.goals < side.against && side.goals === 0) {
            await legendsCompleteMission(jid, seasonId, round.id, 'no_goal_loss', `round:${round.id}`, groupJid, sock);
          }
          if (side.goals < side.against && side.goals >= 3) {
            await legendsCompleteMission(jid, seasonId, round.id, 'high_scoring_loss', `round:${round.id}`, groupJid, sock);
          }
          if (side.goals === side.against && side.goals >= 2) {
            await legendsCompleteMission(jid, seasonId, round.id, 'dramatic_draw', `round:${round.id}`, groupJid, sock);
          }
          if (side.goals + side.against >= 6) {
            await legendsCompleteMission(jid, seasonId, round.id, 'goal_festival', `round:${round.id}`, groupJid, sock);
          }
          if (side.goals >= 4) {
            await legendsCompleteMission(jid, seasonId, round.id, 'poker_4', `round:${round.id}`, groupJid, sock);
          }
          if (side.goals >= 5) {
            await legendsCompleteMission(jid, seasonId, round.id, 'war_machine', `round:${round.id}`, groupJid, sock);
          }
          if (side.goals > side.against) {
            const previous = await pool.query(`
              SELECT CASE
                WHEN m.home_team_id=$1 THEN m.home_score < m.away_score
                ELSE m.away_score < m.home_score
              END AS lost
              FROM matches m
              JOIN matchdays md ON md.id=m.matchday_id
              WHERE md.season_id=$2 AND md.number=$3 AND m.status='played'
                AND (m.home_team_id=$1 OR m.away_team_id=$1)
              LIMIT 1
            `, [side.teamId, seasonId, round.number - 1]);
            if (previous.rows[0]?.lost) {
              await legendsCompleteMission(jid, seasonId, round.id, 'comeback_win', `round:${round.id}`, groupJid, sock);
            }
          }
        }
      }
    }

    // Missione: due giornate consecutive senza sconfitte.
    const unbeatenTwo = await pool.query(`
      WITH results AS (
        SELECT m.home_team_id AS team_id,md.number,(m.home_score >= m.away_score) AS unbeaten
        FROM matches m JOIN matchdays md ON md.id=m.matchday_id
        WHERE md.season_id=$1 AND m.status='played'
        UNION ALL
        SELECT m.away_team_id,md.number,(m.away_score >= m.home_score)
        FROM matches m JOIN matchdays md ON md.id=m.matchday_id
        WHERE md.season_id=$1 AND m.status='played'
      ), recent AS (
        SELECT team_id,number,unbeaten,ROW_NUMBER() OVER(PARTITION BY team_id ORDER BY number DESC) AS rn
        FROM results WHERE number <= $2
      )
      SELECT team_id FROM recent WHERE rn<=2
      GROUP BY team_id HAVING COUNT(*)=2 AND BOOL_AND(unbeaten) AND MAX(number)-MIN(number)=1
    `,[seasonId,round.number]);
    for (const streak of unbeatenTwo.rows) {
      const profiles = await pool.query('SELECT whatsapp_jid FROM legends_profiles WHERE team_id=$1',[streak.team_id]);
      for (const profile of profiles.rows) {
        await legendsCompleteMission(profile.whatsapp_jid,seasonId,round.id,'two_unbeaten',`through:${round.number}`,groupJid,sock);
      }
    }

    // Missione: cinque giornate consecutive senza sconfitte.
    const unbeaten = await pool.query(`
      WITH results AS (
        SELECT m.home_team_id AS team_id,md.number,(m.home_score >= m.away_score) AS unbeaten
        FROM matches m JOIN matchdays md ON md.id=m.matchday_id
        WHERE md.season_id=$1 AND m.status='played'
        UNION ALL
        SELECT m.away_team_id,md.number,(m.away_score >= m.home_score)
        FROM matches m JOIN matchdays md ON md.id=m.matchday_id
        WHERE md.season_id=$1 AND m.status='played'
      ), recent AS (
        SELECT team_id,number,unbeaten,ROW_NUMBER() OVER(PARTITION BY team_id ORDER BY number DESC) AS rn
        FROM results WHERE number <= $2
      )
      SELECT team_id FROM recent WHERE rn<=5
      GROUP BY team_id HAVING COUNT(*)=5 AND BOOL_AND(unbeaten) AND MAX(number)-MIN(number)=4
    `,[seasonId,round.number]);
    for (const streak of unbeaten.rows) {
      const profiles = await pool.query('SELECT whatsapp_jid FROM legends_profiles WHERE team_id=$1',[streak.team_id]);
      for (const profile of profiles.rows) {
        await legendsCompleteMission(profile.whatsapp_jid,seasonId,round.id,'unbeaten_five',`through:${round.number}`,groupJid,sock);
      }
    }

    // Trofeo giornaliero al miglior punteggio realizzato, condiviso in caso di pari merito.
    const best = await pool.query(`
      SELECT team_id, MAX(goals) AS goals FROM (
        SELECT home_team_id AS team_id, home_score AS goals FROM matches WHERE matchday_id=$1 AND status='played'
        UNION ALL
        SELECT away_team_id AS team_id, away_score AS goals FROM matches WHERE matchday_id=$1 AND status='played'
      ) x GROUP BY team_id
      HAVING MAX(goals) = (SELECT MAX(g) FROM (
        SELECT home_score AS g FROM matches WHERE matchday_id=$1 AND status='played'
        UNION ALL SELECT away_score AS g FROM matches WHERE matchday_id=$1 AND status='played'
      ) y)
    `, [round.id]);
    for (const winner of best.rows) {
      const profiles = await pool.query('SELECT whatsapp_jid FROM legends_profiles WHERE team_id=$1', [winner.team_id]);
      for (const profile of profiles.rows) {
        const trophy = await pool.query(`
          INSERT INTO legends_trophies(whatsapp_jid,trophy_code,season_id,matchday_id,details)
          VALUES ($1,'top_score_round',$2,$3,$4::jsonb)
          ON CONFLICT DO NOTHING RETURNING id
        `, [profile.whatsapp_jid, seasonId, round.id, JSON.stringify({giornata: round.number, gol: Number(winner.goals)})]);
        if (trophy.rowCount) {
          const trophyMessage = `🏆 Trofeo miglior punteggio della giornata ${round.number}`;
          const profileGroup = await pool.query('SELECT group_jid FROM legends_profiles WHERE whatsapp_jid=$1', [profile.whatsapp_jid]);
          const notifyGroup = groupJid || profileGroup.rows[0]?.group_jid || null;
          await pool.query(`INSERT INTO legends_events(whatsapp_jid,group_jid,event_type,message)
            VALUES ($1,$2,'trophy',$3)`, [profile.whatsapp_jid, notifyGroup, trophyMessage]);
          if (sock && notifyGroup) await sendMessageSafe(sock, notifyGroup, { text: trophyMessage });
        }
      }
    }

    // Missione serie di tre vittorie, calcolata sui risultati definitivi della squadra.
    const streaks = await pool.query(`
      SELECT team_id
      FROM (
        SELECT m.home_team_id AS team_id, md.number, (m.home_score > m.away_score) AS won
        FROM matches m JOIN matchdays md ON md.id=m.matchday_id
        WHERE md.season_id=$1 AND m.status='played'
        UNION ALL
        SELECT m.away_team_id AS team_id, md.number, (m.away_score > m.home_score) AS won
        FROM matches m JOIN matchdays md ON md.id=m.matchday_id
        WHERE md.season_id=$1 AND m.status='played'
      ) r
      WHERE number BETWEEN $2-2 AND $2
      GROUP BY team_id
      HAVING COUNT(*)=3 AND BOOL_AND(won)
    `, [seasonId, round.number]);
    for (const streak of streaks.rows) {
      const profiles = await pool.query('SELECT whatsapp_jid FROM legends_profiles WHERE team_id=$1', [streak.team_id]);
      for (const profile of profiles.rows) {
        await legendsCompleteMission(profile.whatsapp_jid, seasonId, round.id, 'win_streak_3', `through:${round.number}`, groupJid, sock);
      }
    }

    for (const streakLength of [5, 10]) {
      const longStreaks = await pool.query(`
        WITH results AS (
          SELECT m.home_team_id AS team_id, md.number,
                 (m.home_score > m.away_score) AS won
          FROM matches m JOIN matchdays md ON md.id=m.matchday_id
          WHERE md.season_id=$1 AND m.status='played'
          UNION ALL
          SELECT m.away_team_id AS team_id, md.number,
                 (m.away_score > m.home_score) AS won
          FROM matches m JOIN matchdays md ON md.id=m.matchday_id
          WHERE md.season_id=$1 AND m.status='played'
        ),
        recent AS (
          SELECT team_id, won,
                 ROW_NUMBER() OVER (PARTITION BY team_id ORDER BY number DESC) AS rn
          FROM results WHERE number <= $2
        )
        SELECT team_id
        FROM recent
        WHERE rn <= $3
        GROUP BY team_id
        HAVING COUNT(*)=$3 AND BOOL_AND(won)
      `, [seasonId, round.number, streakLength]);
      const code = streakLength === 5 ? 'win_streak_5' : 'win_streak_10';
      for (const streak of longStreaks.rows) {
        const profiles = await pool.query('SELECT whatsapp_jid FROM legends_profiles WHERE team_id=$1', [streak.team_id]);
        for (const profile of profiles.rows) {
          await legendsCompleteMission(profile.whatsapp_jid, seasonId, round.id, code, `through:${round.number}`, groupJid, sock);
        }
      }
    }

    const maxGoals = Math.max(...matches.rows.flatMap(m => [Number(m.home_score), Number(m.away_score)]));
    for (const match of matches.rows) {
      for (const side of [
        {teamId: match.home_team_id, goals: Number(match.home_score)},
        {teamId: match.away_team_id, goals: Number(match.away_score)}
      ]) {
        if (side.goals !== maxGoals) continue;
        const profiles = await pool.query('SELECT whatsapp_jid FROM legends_profiles WHERE team_id=$1', [side.teamId]);
        for (const profile of profiles.rows) {
          await legendsCompleteMission(profile.whatsapp_jid, seasonId, round.id, 'round_king', `round:${round.id}`, groupJid, sock);
        }
      }
    }

    if (sock) {
      await legendsSendMatchdayReports(sock, seasonId, round, groupJid);
      await sendAutomaticGazzetta(pool, sock, sendMessageSafe, isAuthorizedBotGroup, seasonId, round, groupJid);
    }
  }
  return { processed: rounds.rowCount, awarded };
}

async function legendsGetProfile(jid) {
  const r = await pool.query(`
    SELECT p.whatsapp_jid, p.nickname, t.name AS team_name,
           COALESCE(SUM(x.xp),0)::int AS xp
    FROM legends_profiles p JOIN teams t ON t.id=p.team_id
    LEFT JOIN legends_xp_events x ON x.whatsapp_jid=p.whatsapp_jid
    WHERE p.whatsapp_jid=$1
    GROUP BY p.whatsapp_jid,p.nickname,t.name
  `, [jid]);
  return r.rows[0] || null;
}

async function legendsSendMatchdayReports(sock, seasonId, round, groupFilter = null) {
  if (!sock || !round?.id) return;

  const profilesResult = await pool.query(`
    SELECT p.whatsapp_jid, p.group_jid, p.nickname, t.id AS team_id, t.name AS team_name
    FROM legends_profiles p
    JOIN teams t ON t.id=p.team_id
    WHERE p.group_jid IS NOT NULL
      AND ($1::text IS NULL OR p.group_jid=$1)
    ORDER BY p.group_jid, t.name, p.whatsapp_jid
  `, [groupFilter]);
  if (!profilesResult.rowCount) return;

  const matchesResult = await pool.query(`
    SELECT m.id, m.home_team_id, m.away_team_id, m.home_score, m.away_score,
           th.name AS home_name, ta.name AS away_name
    FROM matches m
    JOIN teams th ON th.id=m.home_team_id
    JOIN teams ta ON ta.id=m.away_team_id
    WHERE m.matchday_id=$1 AND m.status='played'
    ORDER BY m.id
  `, [round.id]);
  if (!matchesResult.rowCount) return;

  const matches = matchesResult.rows;
  const groups = new Map();
  for (const profile of profilesResult.rows) {
    if (!groups.has(profile.group_jid)) groups.set(profile.group_jid, []);
    groups.get(profile.group_jid).push(profile);
  }

  for (const [groupJid, profiles] of groups) {
    for (const profile of profiles) {
      const match = matches.find(m =>
        String(m.home_team_id) === String(profile.team_id) ||
        String(m.away_team_id) === String(profile.team_id)
      );
      if (!match) continue;

      const isHome = String(match.home_team_id) === String(profile.team_id);
      const goalsFor = Number(isHome ? match.home_score : match.away_score);
      const goalsAgainst = Number(isHome ? match.away_score : match.home_score);
      const opponent = isHome ? match.away_name : match.home_name;
      const result = goalsFor > goalsAgainst ? "VITTORIA" : goalsFor === goalsAgainst ? "PAREGGIO" : "SCONFITTA";
      const tablePoints = goalsFor > goalsAgainst ? 3 : goalsFor === goalsAgainst ? 1 : 0;

      const reserved = await pool.query(`
        INSERT INTO legends_matchday_report_sends(group_jid,matchday_id,whatsapp_jid)
        VALUES ($1,$2,$3)
        ON CONFLICT DO NOTHING
        RETURNING whatsapp_jid
      `, [groupJid, round.id, profile.whatsapp_jid]);
      if (!reserved.rowCount) continue;

      try {
        const xpResult = await pool.query(`
          SELECT COALESCE(SUM(xp),0)::int AS xp
          FROM legends_xp_events
          WHERE whatsapp_jid=$1 AND season_id=$2 AND matchday_id=$3
        `, [profile.whatsapp_jid, seasonId, round.id]);
        const totalXpResult = await pool.query(`
          SELECT COALESCE(SUM(xp),0)::int AS xp
          FROM legends_xp_events WHERE whatsapp_jid=$1
        `, [profile.whatsapp_jid]);
        const missionsResult = await pool.query(`
          SELECT c.xp_awarded, m.title
          FROM legends_mission_completions c
          JOIN legends_mission_catalog m ON m.code=c.mission_code
          WHERE c.whatsapp_jid=$1 AND c.season_id=$2 AND c.matchday_id=$3
          ORDER BY c.completed_at, m.title
        `, [profile.whatsapp_jid, seasonId, round.id]);
        const trophiesResult = await pool.query(`
          SELECT trophy_code, details
          FROM legends_trophies
          WHERE whatsapp_jid=$1 AND season_id=$2 AND matchday_id=$3
          ORDER BY awarded_at
        `, [profile.whatsapp_jid, seasonId, round.id]);

        const xpRound = Number(xpResult.rows[0]?.xp || 0);
        const xpTotal = Number(totalXpResult.rows[0]?.xp || 0);
        const missionText = missionsResult.rowCount
          ? missionsResult.rows.map(m => `• ${m.title} (+${m.xp_awarded} XP)`).join("\n")
          : "Nessuna missione completata questa giornata.";
        const trophyNames = {
          top_score_round: "Miglior punteggio della giornata"
        };
        const trophyText = trophiesResult.rowCount
          ? trophiesResult.rows.map(t => `• ${trophyNames[t.trophy_code] || t.trophy_code}`).join("\n")
          : "Nessun nuovo trofeo";

        const displayName = profile.nickname || profile.team_name;
        const message =
          `📊 REPORT PERSONALE | GIORNATA ${round.number}\n\n` +
          `👤 ${displayName}\n⚽ ${profile.team_name}\n` +
          `Avversario: ${opponent}\n` +
          `Risultato: ${goalsFor}-${goalsAgainst} | ${result}\n` +
          `Punti in classifica: ${tablePoints}\n` +
          `Gol fatti: ${goalsFor} | Gol subiti: ${goalsAgainst}\n\n` +
          `✨ XP guadagnati: +${xpRound}\n` +
          `🏅 XP totali: ${xpTotal} | Livello ${legendsLevel(xpTotal)}\n\n` +
          `🎯 OBIETTIVI\n${missionText}\n\n` +
          `🏆 TROFEI\n${trophyText}`;

        await sendMessageSafe(sock, profile.whatsapp_jid, { text: message });
      } catch (error) {
        await pool.query(`
          DELETE FROM legends_matchday_report_sends
          WHERE group_jid=$1 AND matchday_id=$2 AND whatsapp_jid=$3
        `, [groupJid, round.id, profile.whatsapp_jid]);
        console.error("Invio report individuale Legends:", error?.message || error);
      }
    }

    const summaryReserved = await pool.query(`
      INSERT INTO legends_matchday_summary_sends(group_jid,matchday_id)
      VALUES ($1,$2)
      ON CONFLICT DO NOTHING
      RETURNING group_jid
    `, [groupJid, round.id]);
    if (!summaryReserved.rowCount) continue;

    try {
      const totalGoals = matches.reduce((sum, m) => sum + Number(m.home_score) + Number(m.away_score), 0);
      const teamPerformances = [];
      for (const m of matches) {
        const homeGoals = Number(m.home_score);
        const awayGoals = Number(m.away_score);
        teamPerformances.push({ name: m.home_name, goals: homeGoals, points: homeGoals > awayGoals ? 3 : homeGoals === awayGoals ? 1 : 0 });
        teamPerformances.push({ name: m.away_name, goals: awayGoals, points: awayGoals > homeGoals ? 3 : awayGoals === homeGoals ? 1 : 0 });
      }
      const maxGoals = Math.max(...teamPerformances.map(t => t.goals));
      const topScorers = teamPerformances.filter(t => t.goals === maxGoals).map(t => t.name);
      const maxPoints = Math.max(...teamPerformances.map(t => t.points));
      const bestTeams = teamPerformances.filter(t => t.points === maxPoints).map(t => t.name);
      const closest = [...matches].sort((a,b) =>
        Math.abs(Number(a.home_score)-Number(a.away_score)) -
        Math.abs(Number(b.home_score)-Number(b.away_score))
      )[0];

      const podiumResult = await pool.query(`
        SELECT COALESCE(p.nickname,t.name) AS display_name, t.name AS team_name,
               COALESCE(SUM(x.xp),0)::int AS xp
        FROM legends_profiles p
        JOIN teams t ON t.id=p.team_id
        LEFT JOIN legends_xp_events x ON x.whatsapp_jid=p.whatsapp_jid
        WHERE p.group_jid=$1
        GROUP BY p.whatsapp_jid,p.nickname,t.name
        ORDER BY xp DESC, display_name
        LIMIT 3
      `, [groupJid]);
      const podium = podiumResult.rowCount
        ? podiumResult.rows.map((r,i) => `${i+1}. ${r.display_name} (${r.team_name}) | ${r.xp} XP`).join("\n")
        : "Nessun profilo Legends collegato.";

      const resultsText = matches.map(m =>
        `• ${m.home_name} ${m.home_score}-${m.away_score} ${m.away_name}`
      ).join("\n");
      const message =
        `🏁 RIEPILOGO FANTAFULCHO | GIORNATA ${round.number}\n\n` +
        `${resultsText}\n\n` +
        `⚽ Gol complessivi: ${totalGoals}\n` +
        `🔥 Miglior attacco della giornata: ${topScorers.join(", ")} (${maxGoals} gol)\n` +
        `🏅 Più punti in classifica: ${bestTeams.join(", ")} (${maxPoints} pt)\n` +
        `⚔️ Partita più combattuta: ${closest.home_name} ${closest.home_score}-${closest.away_score} ${closest.away_name}\n\n` +
        `🏆 PODIO LEGENDS\n${podium}`;
      await sendMessageSafe(sock, groupJid, { text: message });
    } catch (error) {
      await pool.query(`
        DELETE FROM legends_matchday_summary_sends
        WHERE group_jid=$1 AND matchday_id=$2
      `, [groupJid, round.id]);
      console.error("Invio riepilogo giornata Legends:", error?.message || error);
    }
  }
}

async function legendsWeeklySummary(sock) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Rome', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(new Date());
    const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
    if (p.weekday !== 'Sun' || Number(p.hour) < 20) return;
    const now = new Date();
    const weekKey = `${p.year}-${p.month}-${p.day}`;
    const groups = await pool.query('SELECT group_jid FROM legends_group_settings WHERE weekly_summary=TRUE');
    for (const g of groups.rows) {
      const inserted = await pool.query(`INSERT INTO legends_weekly_summaries(group_jid,week_key)
        VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING group_jid`, [g.group_jid, weekKey]);
      if (!inserted.rowCount) continue;
      const top = await pool.query(`
        SELECT COALESCE(p.nickname,t.name) AS name, t.name AS team, SUM(x.xp)::int AS xp
        FROM legends_profiles p JOIN teams t ON t.id=p.team_id
        JOIN legends_xp_events x ON x.whatsapp_jid=p.whatsapp_jid
        WHERE x.created_at >= NOW()-INTERVAL '7 days'
        GROUP BY p.whatsapp_jid,p.nickname,t.name ORDER BY xp DESC LIMIT 5
      `);
      const body = top.rowCount
        ? top.rows.map((r,i)=>`${i+1}. ${r.name} (${r.team}) +${r.xp} XP`).join('\n')
        : 'Nessun XP assegnato questa settimana.';
      await sendMessageSafe(sock, g.group_jid, { text: `🏆 FANTAFULCHO LEGENDS | RIEPILOGO SETTIMANALE\n\n${body}` });
    }
  } catch (error) {
    console.error('Riepilogo settimanale Legends:', error?.message || error);
  }
}
// ---------------------------------------------------

async function startBot() {
  if (stopping) return;

  const ownsWhatsAppSession = await acquireWhatsAppSingletonLock();
  if (!ownsWhatsAppSession) {
    // Durante un deploy ReverHost può avviare la nuova istanza prima che
    // quella precedente abbia terminato e rilasciato il lock PostgreSQL.
    // Non uscire definitivamente: riprova finché il lock diventa disponibile.
    if (!stopping && !lockRetryTimer) {
      console.log("Sessione WhatsApp già occupata: nuovo tentativo automatico tra 10 secondi.");
      lockRetryTimer = setTimeout(() => {
        lockRetryTimer = null;
        startBot().catch(error => console.error("Riavvio dopo attesa lock fallito:", error));
      }, 10000);
    }
    return;
  }
  if (lockRetryTimer) {
    clearTimeout(lockRetryTimer);
    lockRetryTimer = null;
  }

  await resetWhatsAppSessionSafely();
  await ensureLegendsSchema();
  await ensureV2Schema(pool);
  await ensureEasterEggSchema();
  await ensureTimeoutSchema();
  const { state, saveCreds } = await createAuthState();

  // WhatsApp ha iniziato a rifiutare con HTTP 405 la versione pubblicata
  // nel repository Baileys. Preferiamo la revisione live servita da web.whatsapp.com.
  let version;
  let versionSource = "WhatsApp Web live";
  try {
    const liveVersion = await fetchLatestWaWebVersion({});
    if (!liveVersion?.isLatest || !Array.isArray(liveVersion.version)) {
      throw liveVersion?.error || new Error("Versione live WhatsApp Web non disponibile");
    }
    version = liveVersion.version;
  } catch (liveError) {
    console.error("Recupero versione live WhatsApp Web fallito:", liveError?.message || liveError);
    const fallbackVersion = await fetchLatestBaileysVersion();
    version = fallbackVersion.version;
    versionSource = "fallback Baileys";
  }
  console.log("Versione WhatsApp Web:", version.join("."));
  console.log("Fonte versione:", versionSource);
 const sock = makeWASocket({
    version,
    auth: state,
    logger,
    printQRInTerminal: false,
    browser: ["Fantacalcio Bot", "Chrome", "1.0.0"],
    markOnlineOnConnect: false
  });

  sock.ev.on("creds.update", saveCreds);

  
  sock.ev.on("connection.update", ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      console.log("SCANSIONA IL QR CON WHATSAPP:");
      qrcode.generate(qr, { small: true });
    }

    if (connection === "open") {
      console.log("Fantacalcio Bot connesso!");
      processLegendsFinalizedMatchdays(null, sock).catch(error => console.error('Legends sync:', error));
      if (!globalThis.__legendsTimer) {
        globalThis.__legendsTimer = setInterval(async () => {
          try { await processLegendsFinalizedMatchdays(null, sock); await legendsWeeklySummary(sock); }
          catch (error) { console.error('Timer Legends:', error?.message || error); }
        }, 60 * 60 * 1000);
      }
    }

    if (connection === "close") {
      if (globalThis.__legendsTimer) {
        clearInterval(globalThis.__legendsTimer);
        globalThis.__legendsTimer = null;
      }
      const error = lastDisconnect?.error;
      const status = error?.output?.statusCode;

      console.error("=== DETTAGLI DISCONNESSIONE ===");
      console.error("Errore:", error?.message ?? error);
      console.error("Stack:", error?.stack ?? "Non disponibile");
      console.error("Codice stato:", status ?? "Non disponibile");
      console.error("Output:", error?.output ?? "Non disponibile");
      console.error("================================");

      if (status === DisconnectReason.loggedOut) {
        console.log("Sessione terminata. Serve un nuovo collegamento.");
        return;
      }

      console.log("Nuovo tentativo tra 5 secondi.");

      if (!stopping && !reconnectTimer) {
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          startBot().catch(console.error);
        }, 5000);
      }
    }
  });


sock.ev.on("messages.upsert", async ({ messages, type }) => {
  console.log("EVENTO MESSAGGI:", type, "NUMERO:", messages.length);
  if (type !== "notify") return;
  for (const msg of messages) {
    try {
      if (!msg.message) continue;

      const chat = msg.key.remoteJid;

      const isGroup = Boolean(chat?.endsWith("@g.us"));
      // Il bot non deve elaborare né rispondere alle chat private: opera solo nei gruppi.
      if (!isGroup) continue;

      const contenuto =
        msg.message.ephemeralMessage?.message ||
        msg.message.viewOnceMessage?.message ||
        msg.message;

      // Timeout applicato dal bot: WhatsApp non offre il mute individuale nativo.
      // Se il partecipante scrive durante il timeout, il bot elimina il messaggio.
      if (!msg.key.fromMe && await isAuthorizedBotGroup(chat)) {
        const timeoutSenderIds = [...new Set([msg.key.participantAlt, msg.key.participant].filter(Boolean))];
        if (timeoutSenderIds.length) {
          const activeTimeout = await pool.query(
            "SELECT expires_at FROM group_timeouts WHERE group_jid=$1 AND participant_jid=ANY($2::text[]) AND expires_at>NOW() LIMIT 1",
            [chat, timeoutSenderIds]
          );
          if (activeTimeout.rowCount) {
            let senderIsAdmin = false;
            try {
              const metadata = await sock.groupMetadata(chat);
              const normalizedSenders = timeoutSenderIds.map(jid => jid.split("@")[0].split(":")[0]);
              const participant = metadata.participants.find(p =>
                timeoutSenderIds.includes(p.id) ||
                timeoutSenderIds.includes(p.lid) ||
                normalizedSenders.includes(p.id?.split("@")[0].split(":")[0]) ||
                normalizedSenders.includes(p.phoneNumber?.split("@")[0].split(":")[0])
              );
              senderIsAdmin = Boolean(participant && (participant.admin === "admin" || participant.admin === "superadmin"));
            } catch (error) {
              console.error("Verifica admin durante timeout fallita:", error?.message || error);
            }
            if (!senderIsAdmin) {
              try {
                await sock.sendMessage(chat, { delete: msg.key });
              } catch (error) {
                console.error("Eliminazione messaggio durante timeout fallita. Verifica che il bot sia admin:", error?.message || error);
              }
              continue;
            }
          }
        }
      }

      const documentMessage = contenuto.documentMessage;
      const isXlsx = Boolean(documentMessage &&
        (/spreadsheetml\.sheet/i.test(documentMessage.mimetype || "") ||
         /\.xlsx$/i.test(documentMessage.fileName || "")));
      if (isXlsx) {
        if (isGroup && !(await isAuthorizedBotGroup(chat))) continue;
        const senderJid = msg.key.participantAlt || msg.key.participant || "";
        try {
          const buffer = await downloadMediaMessage(msg, "buffer", {}, {
            logger, reuploadRequest: sock.updateMediaMessage
          });
          if (!Buffer.isBuffer(buffer) || buffer.length > 10 * 1024 * 1024) {
            throw new Error("File non valido oppure superiore al limite di 10 MB.");
          }
          await sendMessageSafe(sock, chat, { text: "📥 File Excel ricevuto. Riconosco il contenuto e controllo i dati..." });
          const leagueResult = await importLeagueXlsx(pool, buffer, senderJid);
          if (leagueResult) {
            try {
              await processLegendsFinalizedMatchdays(chat, sock);
            } catch (legendsError) {
              console.error("Elaborazione FantaLegends dopo import lega non riuscita:", legendsError?.message || legendsError);
            }
            const details = [];
            if (leagueResult.calendarSheet) details.push(
              "Partite nuove: " + leagueResult.matchesInserted + "\\nPartite aggiornate: " + leagueResult.matchesUpdated
            );
            if (leagueResult.standingsSheet) details.push(
              "Righe classifica importate: " + leagueResult.standingsInserted
            );
            await sendMessageSafe(sock, chat, { text:
              "✅ AGGIORNAMENTO LEGA COMPLETATO\\n" + details.join("\\n") +
              "\\n\\nI dati sono stati salvati. Usa !classifica, !calendario e !giornale per consultarli."
            });
          } else {
            const result = await importTransfersFromXlsx(pool, buffer, senderJid);
            await sendMessageSafe(sock, chat, { text:
              "✅ IMPORTAZIONE SCAMBI COMPLETATA\\n" +
              "Nuovi scambi importati: " + result.imported + "\\n" +
              "Calciatori spostati: " + (result.playersMoved || result.imported) + "\\n" +
              "Già registrati: " + result.duplicates + "\\n" +
              "Righe non confermate/vuote: " + result.ignored + "\\n\\n" +
              "Le rose attuali sono state aggiornate e le rose iniziali conservate come riferimento. Usa !scambi per lo storico."
            });
          }
        } catch (error) {
          console.error("Import XLSX fallito:", error?.message || error);
          await sendMessageSafe(sock, chat, { text: "⚠️ Importazione non eseguita: " + (error?.message || "errore nel file") + "\nNessun trasferimento è stato salvato." });
        }
        continue;
      }

      const testoRicevuto = (
        contenuto.conversation ||
        contenuto.extendedTextMessage?.text ||
        contenuto.imageMessage?.caption ||
        contenuto.videoMessage?.caption ||
        contenuto.documentMessage?.caption ||
        ""
      ).trim();
      const testo = testoRicevuto;

      console.log("MESSAGGIO:", JSON.stringify(testo));
      // Identificativo del mittente omesso per privacy.

      const comando = testo.toLowerCase();

      if (!comando.startsWith("!")) continue;

      const mittente = isGroup ? (msg.key.participant || msg.key.participantAlt || msg.key.remoteJid) : chat;
      const mittentiPossibili = [...new Set([msg.key.participant, msg.key.participantAlt].filter(Boolean))];
      const ownerMatch = Boolean(OWNER_JID && (mittentiPossibili.includes(OWNER_JID) || chat === OWNER_JID));

      if (!ownerMatch) {
        const senderIds = [...new Set([...mittentiPossibili, mittente].filter(Boolean))];
        const silenced = await pool.query(
          "SELECT 1 FROM group_bot_silences WHERE group_jid=$1 AND participant_jid=ANY($2::text[]) LIMIT 1",
          [chat, senderIds]
        );
        if (silenced.rowCount) continue;
      }

      if (/^!bot(?:un)?mute\s+/i.test(testo)) {
        if (!ownerMatch) {
          await sendMessageSafe(sock, chat, { text: "⛔ Solo il proprietario del bot può gestire il silenzio del bot." });
          continue;
        }
        if (!(await isAuthorizedBotGroup(chat))) continue;
        const contextInfo = contenuto.extendedTextMessage?.contextInfo ||
          msg.message.extendedTextMessage?.contextInfo || {};
        const mentions = Array.isArray(contextInfo.mentionedJid)
          ? [...new Set(contextInfo.mentionedJid.filter(Boolean))]
          : [];
        if (mentions.length !== 1) {
          await sendMessageSafe(sock, chat, { text: "Menziona una sola persona. Usa !botmute @utente oppure !botunmute @utente." });
          continue;
        }
        let metadata;
        try { metadata = await sock.groupMetadata(chat); }
        catch (error) {
          await sendMessageSafe(sock, chat, { text: "Non riesco a verificare i partecipanti del gruppo. Riprova." });
          continue;
        }
        const targetJid = mentions[0];
        const target = metadata.participants.find(p =>
          p.id === targetJid || p.lid === targetJid || p.phoneNumber === targetJid ||
          p.id?.split("@")[0].split(":")[0] === targetJid.split("@")[0].split(":")[0]
        );
        if (!target) {
          await sendMessageSafe(sock, chat, { text: "La persona menzionata non risulta in questo gruppo." });
          continue;
        }
        const targetIds = [...new Set([target.id, target.lid, target.phoneNumber, targetJid].filter(Boolean))];
        if (/^!botunmute\s+/i.test(testo)) {
          const removed = await pool.query(
            "DELETE FROM group_bot_silences WHERE group_jid=$1 AND participant_jid=ANY($2::text[])",
            [chat, targetIds]
          );
          await sendMessageSafe(sock, chat, { text: removed.rowCount
            ? "🔊 Silenzio del bot rimosso: " + (target.notify || target.id) + " può usare di nuovo i comandi."
            : "Questa persona non era nella lista del silenzio del bot."
          });
        } else {
          for (const targetId of targetIds) {
            await pool.query(`
              INSERT INTO group_bot_silences(group_jid,participant_jid,created_by)
              VALUES ($1,$2,$3)
              ON CONFLICT (group_jid,participant_jid) DO UPDATE
              SET created_by=EXCLUDED.created_by,created_at=NOW()
            `, [chat, targetId, mittente]);
          }
          await sendMessageSafe(sock, chat, { text:
            "🤫 SILENZIO BOT ATTIVATO\n" + (target.notify || target.id) +
            " potrà continuare a scrivere, ma il bot ignorerà i suoi comandi e le sue richieste in questo gruppo."
          });
        }
        continue;
      }

      if (comando === "!attiva-gruppo") {
        if (!ownerMatch || !isGroup) continue;
        await pool.query(`INSERT INTO bot_authorized_group(id,group_jid,updated_at)
          VALUES (1,$1,NOW()) ON CONFLICT (id)
          DO UPDATE SET group_jid=EXCLUDED.group_jid,updated_at=NOW()`, [chat]);
        await sendMessageSafe(sock, chat, { text: "✅ Gruppo Fantafulcho autorizzato. Da ora i comandi e gli invii automatici funzionano solo qui." });
        continue;
      }

      if (isGroup && !(await isAuthorizedBotGroup(chat))) continue;

      if (/^!(?:timeout|time\s+out)\s+/i.test(testo) || /^!untimeout\s+/i.test(testo)) {
        const contextInfo = contenuto.extendedTextMessage?.contextInfo ||
          msg.message.extendedTextMessage?.contextInfo || {};
        const mentions = Array.isArray(contextInfo.mentionedJid)
          ? [...new Set(contextInfo.mentionedJid.filter(Boolean))]
          : [];
        let metadata;
        try {
          metadata = await sock.groupMetadata(chat);
        } catch (error) {
          await sendMessageSafe(sock, chat, { text: "Non riesco a verificare i permessi del gruppo. Riprova tra poco." });
          continue;
        }
        const senderParticipant = metadata.participants.find(p =>
          p.id === mittente || p.id?.split("@")[0].split(":")[0] === mittente.split("@")[0].split(":")[0]
        );
        if (!senderParticipant || (senderParticipant.admin !== "admin" && senderParticipant.admin !== "superadmin")) {
          await sendMessageSafe(sock, chat, { text: "⛔ Solo gli amministratori del gruppo possono usare i timeout." });
          continue;
        }
        const botJids = [sock.user?.id, sock.user?.lid].filter(Boolean);
        const botParticipant = metadata.participants.find(p =>
          botJids.some(jid => p.id === jid || p.id?.split("@")[0].split(":")[0] === jid.split("@")[0].split(":")[0])
        );
        if (!botParticipant || (botParticipant.admin !== "admin" && botParticipant.admin !== "superadmin")) {
          await sendMessageSafe(sock, chat, { text: "⚠️ Per applicare i timeout devo essere amministratore del gruppo, così posso eliminare i messaggi della persona durante la sospensione." });
          continue;
        }
        if (mentions.length !== 1) {
          await sendMessageSafe(sock, chat, { text: "Menziona una sola persona direttamente nel messaggio.\nEsempio: !timeout @utente 10m\nPer togliere il timeout: !untimeout @utente" });
          continue;
        }
        const targetJid = mentions[0];
        const target = metadata.participants.find(p =>
          p.id === targetJid || p.lid === targetJid ||
          p.id?.split("@")[0].split(":")[0] === targetJid.split("@")[0].split(":")[0]
        );
        if (!target) {
          await sendMessageSafe(sock, chat, { text: "La persona menzionata non risulta in questo gruppo." });
          continue;
        }
        if (target.admin === "admin" || target.admin === "superadmin") {
          await sendMessageSafe(sock, chat, { text: "Non posso mettere in timeout un amministratore del gruppo." });
          continue;
        }
        if (targetJid === mittente || target.id === mittente) {
          await sendMessageSafe(sock, chat, { text: "Non puoi mettere in timeout te stesso." });
          continue;
        }

        if (/^!untimeout\s+/i.test(testo)) {
          const targetIds = [...new Set([target.id, target.lid, target.phoneNumber, targetJid].filter(Boolean))];
          const removed = await pool.query(
            "DELETE FROM group_timeouts WHERE group_jid=$1 AND participant_jid=ANY($2::text[])",
            [chat, targetIds]
          );
          await sendMessageSafe(sock, chat, { text: removed.rowCount
            ? "🔓 Timeout rimosso. " + (target.notify || target.id) + " può scrivere di nuovo."
            : "Questa persona non aveva un timeout attivo."
          });
          continue;
        }

        const durationText = testo.match(/(?:^|\s)(\d+(?:d|h|m|s)(?:\d+(?:d|h|m|s))*)\s*$/i)?.[1] || "";
        const durationParts = durationText.match(/\d+[dhms]/gi) || [];
        const durationValid = durationText.length > 0 &&
          durationParts.join("").toLowerCase() === durationText.toLowerCase();
        const durationMs = durationValid ? durationParts.reduce((total, part) => {
          const value = Number(part.slice(0, -1));
          const unit = part.slice(-1).toLowerCase();
          const multiplier = { s: 1000, m: 60000, h: 3600000, d: 86400000 }[unit];
          return total + value * multiplier;
        }, 0) : 0;
        if (!durationValid) {
          await sendMessageSafe(sock, chat, { text: "Formato: !time out @utente 30m\nDurate: 10m, 1h, 2h30m, 1d (massimo 7 giorni)." });
          continue;
        }
        if (!Number.isSafeInteger(durationMs) || durationMs < 10000 || durationMs > 7 * 86400000) {
          await sendMessageSafe(sock, chat, { text: "Durata non valida. Usa almeno 10 secondi e al massimo 7 giorni, per esempio 10m, 2h30m o 1d." });
          continue;
        }
        const expiresAt = new Date(Date.now() + durationMs);
        const targetIds = [...new Set([target.id, target.lid, target.phoneNumber, targetJid].filter(Boolean))];
        for (const targetId of targetIds) {
          await pool.query(`
            INSERT INTO group_timeouts(group_jid,participant_jid,expires_at,created_by)
            VALUES ($1,$2,$3,$4)
            ON CONFLICT (group_jid,participant_jid) DO UPDATE
            SET expires_at=EXCLUDED.expires_at,created_by=EXCLUDED.created_by,created_at=NOW()
          `, [chat, targetId, expiresAt, mittente]);
        }
        const durationLabel = durationText;
        await sendMessageSafe(sock, chat, { text:
          "🔇 TIMEOUT ATTIVATO\n" + (target.notify || target.id) +
          " non potrà partecipare alla chat per " + durationLabel +
          ". I suoi messaggi verranno eliminati automaticamente fino alla scadenza."
        });
        continue;
      }

      // I comandi ordinari sono disponibili solo nel gruppo Fantafulcho autorizzato.

      // I messaggi che iniziano con ! ma non corrispondono a un comando noto non consumano quota.
      if (!comandoRiconosciuto(comando)) {
        await sendMessageSafe(sock, chat, {
          text: "Comando non riconosciuto. Scrivi !help."
        });
        continue;
      }

      console.log("[OWNER CHECK]", {
        ownerConfigured: Boolean(OWNER_JID),
        ownerMatch,
        senderDomains: mittentiPossibili.map(jid => jid.split("@")[1] || "unknown")
      });
      if (ownerMatch) {
        // Il proprietario non consuma la quota comandi.
      } else {
      const adesso = Date.now();
      const statoPrecedente = comandiPerUtente.get(mittente) || { timestamps: [], avvisi: 0 };
      const utilizziRecenti = statoPrecedente.timestamps
        .filter(timestamp => adesso - timestamp < FINESTRA_COMANDI_MS);
      const avvisiRecenti = utilizziRecenti.length ? statoPrecedente.avvisi : 0;

      if (utilizziRecenti.length >= LIMITE_COMANDI) {
        const attesaMs = Math.max(0, FINESTRA_COMANDI_MS - (adesso - utilizziRecenti[0]));
        const secondi = Math.ceil(attesaMs / 1000);
        const minuti = Math.floor(secondi / 60);
        const secondiResidui = secondi % 60;
        const attesaTesto = minuti > 0
          ? `${minuti} min e ${secondiResidui} sec`
          : `${secondi} sec`;

        const nuovoConteggioAvvisi = avvisiRecenti + 1;
        comandiPerUtente.set(mittente, { timestamps: utilizziRecenti, avvisi: nuovoConteggioAvvisi });
        if (nuovoConteggioAvvisi <= MAX_AVVISI_LIMITE) {
          const testoAvviso = nuovoConteggioAvvisi === 1
            ? `⏳ Hai raggiunto il limite di ${LIMITE_COMANDI} comandi ogni 3 minuti. Riprova tra ${attesaTesto}. Se continui a inviare comandi, dopo il secondo avviso non riceverai altre risposte fino al reset.`
            : `⚠️ Secondo e ultimo avviso: per questa finestra ignorerò gli altri comandi. Potrai riprovare tra ${attesaTesto}.`;
          await sendMessageSafe(sock, chat, { text: testoAvviso });
        }
        continue;
      }

      utilizziRecenti.push(adesso);
      comandiPerUtente.set(mittente, { timestamps: utilizziRecenti, avvisi: avvisiRecenti });
      }

      let risposta;
      const rispostaPrivata = comando === "!formazione" || comando.startsWith("!formazione ");
      const mittenteCooldown = mittentiPossibili.find(jid => jid.endsWith("@s.whatsapp.net")) || mittente;
      let easterEggBloccato = false;
      if (EASTER_EGG_COMMANDS.has(comando) || /^!zitto(?:\s+.+)?$/.test(comando)) {
        const cooldown = await reserveEasterEgg(mittenteCooldown);
        if (!cooldown.allowed) {
          easterEggBloccato = true;
          const minuti = Math.floor(cooldown.seconds / 60);
          const secondi = cooldown.seconds % 60;
          risposta = `⏳ Hai già usato un Easter egg. Potrai attivarne un altro tra ${minuti > 0 ? minuti + " min e " : ""}${secondi} sec. Il limite è condiviso tra tutti gli Easter egg e tutti i gruppi.`;
        }
      }
      const v2Response = easterEggBloccato
        ? null
        : await handleV2Command({ pool, mittente, testo, comando, mittentiPossibili });

      if (easterEggBloccato) {
        // La risposta di cooldown è già stata preparata.
      } else if (v2Response !== null) {
        risposta = v2Response;
      } else if (comando === "!zitto" || comando.startsWith("!zitto ")) {
        risposta = "Zitto, seguace di Maometto.";
      } else if (comando === "!viva il duce") {
        risposta = "COMBATTENTI DI TERRA DI MARE DEL'ARIA 🙋🙋🙋🙋";
      } else if (comando === "!ritiro") {
        risposta = "VOGLIO RITIRARMI PERCHE SONO GAY";
      } else if (comando === "!mattia gay") {
        risposta = "Mattia è gay 🌈";
      } else if (comando === "!cambiaso out") {
        risposta = "Cambiaso è il peggior calciatore della storia e non deve vedere il campo. 💀";
      } else if (comando === "!67") {
        risposta = "67676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767";
      } else if (comando === "!jamme ja") {
        risposta = "JAMME JA VESUVIO ERUTTA TUTTA NAPOLI DISTRUTTA";
      } else if (comando === "!bot") {
        risposta = "⚽ Fantafulcho è online e pronto!";
      } else if (comando === "!help") {
        risposta =
          "⚽ FANTAFULCHO | GUIDA COMANDI\n" +
          "I comandi si usano direttamente nel gruppo.\n\n" +
          "📌 GENERALI\n" +
          "!bot  Stato del bot\n" +
          "!help  Questa guida\n" +
          "!stato  Stato della lega e dei dati\n\n" +
          "🏆 CLASSIFICHE E PARTITE\n" +
          "!classifica  Classifica completa\n" +
          "!calendario  Prossime partite\n" +
          "!calendario completo  Calendario completo\n" +
          "!giornata  Giornata corrente\n" +
          "!risultati  Ultimi risultati (!ultimi è un alias)\n" +
          "!confronto <squadra1> vs <squadra2>  Confronto tra squadre\n" +
          "!andamento <squadra>  Ultime 10 partite\n" +
          "!scontri <squadra1> vs <squadra2>  Scontri diretti\n\n" +
          "👥 ROSE E STATISTICHE\n" +
          "!rosa <squadra>  Rosa di una squadra\n" +
          "!rose  Riepilogo di tutte le rose\n" +
          "!attacco  Classifica gol fatti\n" +
          "!difesa  Classifica gol subiti\n" +
          "!forma  Forma recente delle squadre\n" +
          "!casa / !trasferta  Rendimento casa e trasferta\n" +
          "!analisirosa [squadra]  Analisi rosa con AI\n\n" +
          "📥 AGGIORNAMENTO DATI\\n" +
          "Invia nel gruppo un Excel Leghe con il foglio Calendario o Classifica: il bot lo riconosce e aggiorna i dati.\\n\\n" +
          "🔄 MERCATO E SCAMBI\n" +
          "!scambi  Ultimi trasferimenti dal file Excel\n" +
          "!valutascambio Squadra 1: Giocatore | Squadra 2: Giocatore\n" +
          "  Valuta uno scambio tra due giocatori\n" +
          "!consigliascambio [squadra]  Chi potresti mettere sul mercato\n\n" +
          "📰 GAZZETTA E CONTENUTI\n" +
          "!giornale  Gazzetta dell'ultima giornata conclusa\n" +
          "!pagelle  Pagelle della giornata\n" +
          "!mvp / !flop  Migliore e peggiore prestazione\n" +
          "!record  Record statistici\n" +
          "!trash / !processo  Sfottò e processo alla giornata\n\n" +
          "🤖 ASSISTENTE AI\n" +
          "!domanda <testo>  Fai una domanda (max 20 richieste al giorno)\n" +
          "!formazione [squadra]  Migliore formazione, inviata in privato\n\n" +
          "🏅 FANTAFULCHO LEGENDS\n" +
          "!legends  Guida Legends\n" +
          "!collega <squadra>  Richiedi il collegamento\n" +
          "!profilo / !livello  Profilo e livello\n" +
          "!missioni [squadra]  Missioni tue o di un'altra squadra\n" +
          "!statistiche <squadra>  Statistiche di una squadra\n" +
          "!trofei  I tuoi trofei\n" +
          "!halloffame  Hall of Fame storica\n" +
          "!classificalegends  Classifica XP\n" +
          "!classificatrofei  Classifica trofei\n" +
          "!eventi  I tuoi ultimi eventi\n" +
          "!soprannome <nome>  Imposta il soprannome\n" +
          "Collegamento diretto (proprietario): !collega @utente <squadra>\n" +
          "Gestione admin: !conferma <id>, !rifiuta <id>, !legends attiva/disattiva/aggiorna\n" +
          "!time out @utente 30m  Sospende un partecipante (10s-7d)\n" +
          "!timeout @utente 2h30m  Alias con durata composta\n" +
          "!untimeout @utente  Rimuove il timeout\n" +
          "!botmute @utente  Il bot ignora i comandi di quella persona\n" +
          "!botunmute @utente  Riattiva le risposte del bot\n\n" +
          "🎭 EASTER EGG\n" +
          "!zitto @utente  Risposta con menzione\n" +
          "!jamme ja  |  !viva il duce  |  !ritiro  |  !mattia gay\n" +
          "!cambiaso out  |  !67\n" +
          "Limite: 1 Easter egg ogni 10 minuti per persona.";
      } else if (comando === "!legends") {
        risposta = "🏆 FANTAFULCHO LEGENDS\n\n" +
          "Collega la tua squadra con !collega Nome Squadra. Un admin del gruppo dovrà approvare.\n" +
          "Il proprietario può collegare direttamente con !collega @utente Nome Squadra.\n" +
          "XP: risultati definitivi, gol, missioni e trofei. I punti vengono assegnati una sola volta.\n" +
          "Livelli, missioni, trofei e Hall of Fame sono permanenti.\n\n" +
          "Comandi: !profilo, !livello, !missioni, !trofei, !halloffame, !classificalegends, !eventi.\n" +
          "Gli admin: !legends attiva, !legends disattiva, !legends aggiorna.";
      } else if (/^!collega\s+@/i.test(testo)) {
        if (!ownerMatch) {
          risposta = "Solo il proprietario del bot può collegare direttamente un altro allenatore.";
        } else {
          const contextInfo = contenuto.extendedTextMessage?.contextInfo ||
            msg.message.extendedTextMessage?.contextInfo || {};
          const mentions = Array.isArray(contextInfo.mentionedJid)
            ? [...new Set(contextInfo.mentionedJid.filter(Boolean))]
            : [];
          const teamName = testo.replace(/^!collega\s+@\S+\s*/i, "").trim();
          const targetJid = mentions.length === 1 ? mentions[0] : null;

          if (!targetJid || !/@(?:s\.whatsapp\.net|lid)$/.test(targetJid) || !teamName) {
            risposta = "Formato: !collega @utente Nome Squadra. Devi menzionare una sola persona usando la menzione WhatsApp.";
          } else {
            const team = await pool.query(`
              SELECT t.id,t.name FROM teams t
              JOIN seasons s ON s.id=t.season_id
              WHERE s.is_active=TRUE AND t.is_active=TRUE AND LOWER(t.name)=LOWER($1)
              LIMIT 1
            `, [teamName]);
            if (!team.rowCount) {
              risposta = "Non trovo questa squadra tra quelle attive. Controlla il nome e riprova.";
            } else {
              const occupied = await pool.query(`
                SELECT whatsapp_jid FROM legends_profiles
                WHERE team_id=$1 AND whatsapp_jid<>$2 LIMIT 1
              `, [team.rows[0].id, targetJid]);
              if (occupied.rowCount) {
                risposta = `La squadra ${team.rows[0].name} risulta già collegata a un altro profilo. Nessuna modifica effettuata.`;
              } else {
                await pool.query(`
                  INSERT INTO legends_profiles(whatsapp_jid,team_id,group_jid)
                  VALUES ($1,$2,$3)
                  ON CONFLICT (whatsapp_jid) DO UPDATE
                  SET team_id=EXCLUDED.team_id,group_jid=EXCLUDED.group_jid,updated_at=NOW()
                `, [targetJid, team.rows[0].id, chat]);
                risposta = `Collegamento completato: ${team.rows[0].name} è ora associata alla persona menzionata. 🎉`;
                processLegendsFinalizedMatchdays(chat, sock).catch(error => console.error("Aggiornamento Legends dopo collegamento:", error?.message || error));
              }
            }
          }
        }
      } else if (comando.startsWith("!collega ")) {
        const teamName = testo.slice("!collega".length).trim();
        const team = await pool.query(`SELECT t.id,t.name FROM teams t JOIN seasons s ON s.id=t.season_id
          WHERE s.is_active=TRUE AND t.is_active=TRUE AND LOWER(t.name)=LOWER($1)`, [teamName]);
        if (!team.rowCount) {
          risposta = "Non trovo questa squadra tra quelle attive. Controlla il nome e riprova.";
        } else {
          const existing = await pool.query('SELECT team_id FROM legends_profiles WHERE whatsapp_jid=$1', [mittente]);
          if (existing.rowCount) {
            risposta = "Hai già un profilo Legends collegato. Per modificarlo, chiedi a un amministratore.";
          } else {
            const pending = await pool.query(`INSERT INTO legends_link_requests(requester_jid,team_id,group_jid)
              VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id`, [mittente, team.rows[0].id, chat]);
            if (!pending.rowCount) {
              risposta = "Hai già una richiesta di collegamento in attesa di approvazione.";
            } else {
              risposta = `Richiesta inviata per ${team.rows[0].name}. Un amministratore del gruppo può approvarla con !conferma ${pending.rows[0].id}.`;
            }
          }
        }
      } else if (comando.startsWith("!conferma ") || comando.startsWith("!rifiuta ")) {
        const isAdmin = await legendsIsGroupAdmin(sock, chat, mittente);
        if (!isAdmin) {
          risposta = "Solo un amministratore del gruppo può approvare o rifiutare i collegamenti Legends.";
        } else {
          const id = Number(comando.split(/\s+/)[1]);
          const request = await pool.query(`SELECT r.*,t.name AS team_name FROM legends_link_requests r
            JOIN teams t ON t.id=r.team_id WHERE r.id=$1 AND r.group_jid=$2 AND r.status='pending'`, [id, chat]);
          if (!request.rowCount) {
            risposta = "Richiesta non trovata, già gestita o appartenente a un altro gruppo.";
          } else if (comando.startsWith("!conferma ")) {
            const q = request.rows[0];
            const client = await pool.connect();
            try {
              await client.query('BEGIN');
              await client.query(`INSERT INTO legends_profiles(whatsapp_jid,team_id,group_jid)
                VALUES ($1,$2,$3) ON CONFLICT (whatsapp_jid) DO UPDATE SET team_id=EXCLUDED.team_id,group_jid=EXCLUDED.group_jid,updated_at=NOW()`, [q.requester_jid,q.team_id,chat]);
              await client.query(`UPDATE legends_link_requests SET status='approved',reviewed_by=$2,reviewed_at=NOW() WHERE id=$1`, [id,mittente]);
              await client.query('COMMIT');
              risposta = `Collegamento approvato! ${q.team_name} è ora associata al profilo Legends.\nGli XP verranno calcolati anche sulle giornate definitive già presenti.`;
              await processLegendsFinalizedMatchdays(chat, sock);
            } catch (e) {
              await client.query('ROLLBACK');
              throw e;
            } finally {
              client.release();
            }
          } else {
            await pool.query(`UPDATE legends_link_requests SET status='rejected',reviewed_by=$2,reviewed_at=NOW() WHERE id=$1`, [id,mittente]);
            risposta = "Richiesta di collegamento rifiutata.";
          }
        }
      } else if (comando === "!profilo" || comando === "!livello") {
        const profile = await legendsGetProfile(mittente);
        if (!profile) risposta = "Non hai ancora un profilo Legends. Scrivi !collega Nome Squadra.";
        else {
          const level = legendsLevel(profile.xp);
          const floor = legendsLevelFloor(level);
          const next = legendsLevelFloor(level+1);
          risposta = `🏆 PROFILO LEGENDS\n${profile.nickname || profile.team_name}\nSquadra: ${profile.team_name}\nLivello ${level}\nXP: ${profile.xp}\nProssimo livello: ${Math.max(0,next-profile.xp)} XP`;
        }
      } else if (comando === "!soprannome" || comando.startsWith("!soprannome ")) {
        const nickname = testo.slice("!soprannome".length).trim().slice(0,32);
        if (!nickname) risposta = "Usa: !soprannome IlTuoNome";
        else {
          const updated = await pool.query('UPDATE legends_profiles SET nickname=$2,updated_at=NOW() WHERE whatsapp_jid=$1 RETURNING nickname', [mittente,nickname]);
          risposta = updated.rowCount ? `Soprannome Legends aggiornato: ${nickname}` : "Prima collega la tua squadra con !collega Nome Squadra.";
        }
      } else if (comando === "!missioni" || comando.startsWith("!missioni ")) {
        const teamName = testo.slice("!missioni".length).trim();
        let targetJid = mittente, label = "le tue";
        if (teamName) {
          const t = await pool.query("SELECT t.name,p.whatsapp_jid FROM teams t JOIN seasons s ON s.id=t.season_id LEFT JOIN legends_profiles p ON p.team_id=t.id WHERE s.is_active=TRUE AND t.is_active=TRUE AND LOWER(t.name)=LOWER($1) LIMIT 1",[teamName]);
          if (!t.rowCount) risposta = "Squadra non trovata. Controlla il nome."; 
          else if (!t.rows[0].whatsapp_jid) risposta = "Questa squadra non ha un profilo Legends collegato."; 
          else { targetJid=t.rows[0].whatsapp_jid; label=t.rows[0].name; }
        }
        if (!risposta) {
          const profile = await legendsGetProfile(targetJid);
          if (!profile) risposta = "Collega prima la tua squadra con !collega Nome Squadra."; 
          else {
            const missions = await pool.query("SELECT m.title,m.description,m.xp_reward,COUNT(c.id)::int AS completate FROM legends_mission_catalog m LEFT JOIN legends_mission_completions c ON c.mission_code=m.code AND c.whatsapp_jid=$1 WHERE m.is_active=TRUE GROUP BY m.code ORDER BY m.code",[targetJid]);
            risposta = "🎯 MISSIONI LEGENDS: "+label+"\n\n"+missions.rows.map(m=>(m.completate?"🏅":"▫️")+" "+m.title+" (+"+m.xp_reward+" XP)\n"+m.description+(m.completate?" | Ottenuta "+m.completate+" volta/e":"")).join("\n\n")+"\n\n🔁 Le missioni legate alle partite si possono completare di nuovo nelle giornate successive.";
          }
        }      } else if (comando === "!statistiche" || comando.startsWith("!statistiche ")) {
        const teamName = testo.slice("!statistiche".length).trim();
        if (!teamName) risposta = "Usa: !statistiche Nome Squadra."; 
        else {
          const q = await pool.query("WITH p AS (SELECT m.home_team_id AS team_id,m.home_score AS gf,m.away_score AS gs FROM matches m JOIN matchdays md ON md.id=m.matchday_id JOIN seasons s ON s.id=md.season_id WHERE s.is_active=TRUE AND m.status='played' UNION ALL SELECT m.away_team_id,m.away_score,m.home_score FROM matches m JOIN matchdays md ON md.id=m.matchday_id JOIN seasons s ON s.id=md.season_id WHERE s.is_active=TRUE AND m.status='played') SELECT t.name,COUNT(p.team_id)::int AS pg,COUNT(*) FILTER(WHERE p.gf>p.gs)::int AS v,COUNT(*) FILTER(WHERE p.gf=p.gs)::int AS n,COUNT(*) FILTER(WHERE p.gf<p.gs)::int AS perse,COALESCE(SUM(p.gf),0)::int AS gf,COALESCE(SUM(p.gs),0)::int AS gs FROM teams t JOIN seasons s ON s.id=t.season_id LEFT JOIN p ON p.team_id=t.id WHERE s.is_active=TRUE AND t.is_active=TRUE AND LOWER(t.name)=LOWER($1) GROUP BY t.id,t.name LIMIT 1",[teamName]);
          if (!q.rowCount) risposta = "Squadra non trovata. Controlla il nome."; 
          else { const x=q.rows[0]; risposta="📊 STATISTICHE "+x.name+"\n\nPartite: "+x.pg+"\nVittorie: "+x.v+"\nPareggi: "+x.n+"\nSconfitte: "+x.perse+"\nGol fatti: "+x.gf+"\nGol subiti: "+x.gs+"\nDifferenza reti: "+(Number(x.gf)-Number(x.gs))+"\nPunti: "+(Number(x.v)*3+Number(x.n)); }
        }      } else if (comando === "!trofei") {
        const trophies = await pool.query(`SELECT trophy_code,season_id,matchday_id,details,awarded_at
          FROM legends_trophies WHERE whatsapp_jid=$1 ORDER BY awarded_at DESC LIMIT 20`, [mittente]);
        risposta = trophies.rowCount ? "🏆 I TUOI TROFEI\n\n" + trophies.rows.map(t =>
          `• ${t.trophy_code === 'top_score_round' ? 'Miglior punteggio giornata' : t.trophy_code} | Giornata ${t.details?.giornata ?? '?'} | ${t.details?.gol ?? '?'} gol`
        ).join("\n") : "Non hai ancora conquistato trofei. La prossima giornata è tutta da giocare!";
      } else if (comando === "!halloffame" || comando === "!classificalegends") {
        const currentSeason = await pool.query('SELECT id FROM seasons WHERE is_active=TRUE LIMIT 1');
        const board = await pool.query(`SELECT COALESCE(p.nickname,t.name) AS display_name,t.name AS team,
          SUM(x.xp)::int AS xp FROM legends_profiles p JOIN teams t ON t.id=p.team_id
          JOIN legends_xp_events x ON x.whatsapp_jid=p.whatsapp_jid
          WHERE ($1::text='all' OR x.season_id=$2)
          GROUP BY p.whatsapp_jid,p.nickname,t.name ORDER BY xp DESC,display_name LIMIT 10`,
          [comando === '!halloffame' ? 'all' : 'season', currentSeason.rows[0]?.id || 0]);
        risposta = board.rowCount ? `${comando === '!halloffame' ? '🏛️ HALL OF FAME STORICA' : '🏆 CLASSIFICA LEGENDS STAGIONALE'}\n\n` +
          board.rows.map((r,i)=>`${i+1}. ${r.display_name} (${r.team}) | ${r.xp} XP | Lv. ${legendsLevel(r.xp)}`).join("\n") : "La classifica Legends è ancora vuota. Collega una squadra e inizia la scalata!";
      } else if (comando === "!classificatrofei") {
        const board = await pool.query(`SELECT COALESCE(p.nickname,t.name) AS display_name,t.name AS team,
          COUNT(tr.id)::int AS trofei FROM legends_profiles p JOIN teams t ON t.id=p.team_id
          LEFT JOIN legends_trophies tr ON tr.whatsapp_jid=p.whatsapp_jid
          GROUP BY p.whatsapp_jid,p.nickname,t.name ORDER BY trofei DESC,display_name LIMIT 10`);
        risposta = "🏆 CLASSIFICA TROFEI\n\n" + board.rows.map((r,i)=>`${i+1}. ${r.display_name} (${r.team}) | ${r.trofei} trofei`).join("\n");
      } else if (comando === "!eventi") {
        const events = await pool.query(`SELECT message,created_at FROM legends_events
          WHERE whatsapp_jid=$1 ORDER BY created_at DESC LIMIT 10`, [mittente]);
        risposta = events.rowCount ? "📜 I TUOI ULTIMI EVENTI LEGENDS\n\n" + events.rows.map(e =>
          `• ${e.message} (${new Date(e.created_at).toLocaleDateString('it-IT')})`
        ).join("\n") : "Non hai ancora eventi Legends.";
      } else if (comando === "!legends attiva" || comando === "!legends disattiva" || comando === "!legends aggiorna") {
        const isAdmin = await legendsIsGroupAdmin(sock, chat, mittente);
        if (!isAdmin) risposta = "Solo gli amministratori del gruppo possono gestire Legends.";
        else if (comando === "!legends attiva") {
          await pool.query(`INSERT INTO legends_group_settings(group_jid,weekly_summary) VALUES ($1,TRUE)
            ON CONFLICT(group_jid) DO UPDATE SET weekly_summary=TRUE,updated_at=NOW()`, [chat]);
          risposta = "Legends attivato in questo gruppo. Il riepilogo settimanale verrà inviato la domenica sera.";
        } else if (comando === "!legends disattiva") {
          await pool.query(`INSERT INTO legends_group_settings(group_jid,weekly_summary) VALUES ($1,FALSE)
            ON CONFLICT(group_jid) DO UPDATE SET weekly_summary=FALSE,updated_at=NOW()`, [chat]);
          risposta = "Riepilogo settimanale Legends disattivato in questo gruppo.";
        } else {
          const stats = await processLegendsFinalizedMatchdays(chat, sock);
          risposta = `Controllo completato: ${stats.processed} giornate definitive esaminate, ${stats.awarded} assegnazioni XP nuove. Nessun premio duplicato.`;
        }
      } else if (comando === "!classifica") {
        const risultato = await pool.query(`
          WITH partite_squadre AS (
            SELECT
              m.home_team_id AS team_id,
              md.number AS giornata,
              m.id AS partita_id,
              m.home_score AS fatti,
              m.away_score AS subiti
            FROM matches m
            JOIN matchdays md ON md.id = m.matchday_id
            JOIN seasons s ON s.id = md.season_id
            WHERE s.is_active = TRUE AND m.status = 'played'

            UNION ALL

            SELECT
              m.away_team_id AS team_id,
              md.number AS giornata,
              m.id AS partita_id,
              m.away_score AS fatti,
              m.home_score AS subiti
            FROM matches m
            JOIN matchdays md ON md.id = m.matchday_id
            JOIN seasons s ON s.id = md.season_id
            WHERE s.is_active = TRUE AND m.status = 'played'
          ),
          statistiche AS (
            SELECT
              team_id,
              COUNT(*)::int AS giocate,
              COUNT(*) FILTER (WHERE fatti > subiti)::int AS vittorie,
              COUNT(*) FILTER (WHERE fatti = subiti)::int AS pareggi,
              COUNT(*) FILTER (WHERE fatti < subiti)::int AS sconfitte,
              COALESCE(SUM(fatti), 0)::int AS gol_fatti,
              COALESCE(SUM(subiti), 0)::int AS gol_subiti,
              ROUND(AVG(fatti)::numeric, 2) AS media_gol
            FROM partite_squadre
            GROUP BY team_id
          ),
          ultime AS (
            SELECT *,
              ROW_NUMBER() OVER (
                PARTITION BY team_id
                ORDER BY giornata DESC, partita_id DESC
              ) AS posizione
            FROM partite_squadre
          ),
          ultime5 AS (
            SELECT
              team_id,
              COUNT(*)::int AS partite_ultime5,
              SUM(CASE
                WHEN fatti > subiti THEN 3
                WHEN fatti = subiti THEN 1
                ELSE 0
              END)::int AS punti_ultime5,
              STRING_AGG(
                CASE WHEN fatti > subiti THEN 'V'
                     WHEN fatti = subiti THEN 'N'
                     ELSE 'P' END,
                '' ORDER BY posizione DESC
              ) AS forma
            FROM ultime
            WHERE posizione <= 5
            GROUP BY team_id
          )
          SELECT
            s.name AS stagione,
            sr.position,
            t.id AS team_id,
            t.name AS squadra,
            sr.points,
            sr.goal_difference,
            COALESCE(st.giocate, 0) AS giocate,
            COALESCE(st.vittorie, 0) AS vittorie,
            COALESCE(st.pareggi, 0) AS pareggi,
            COALESCE(st.sconfitte, 0) AS sconfitte,
            COALESCE(st.gol_fatti, 0) AS gol_fatti,
            COALESCE(st.gol_subiti, 0) AS gol_subiti,
            COALESCE(st.media_gol, 0) AS media_gol,
            COALESCE(u5.punti_ultime5, 0) AS punti_ultime5,
            COALESCE(u5.partite_ultime5, 0) AS partite_ultime5,
            COALESCE(u5.forma, '-') AS forma
          FROM seasons s
          JOIN standings_snapshots ss ON ss.season_id = s.id
          JOIN standings_rows sr ON sr.snapshot_id = ss.id
          JOIN teams t ON t.id = sr.team_id AND t.is_active = TRUE
          LEFT JOIN statistiche st ON st.team_id = t.id
          LEFT JOIN ultime5 u5 ON u5.team_id = t.id
          WHERE s.is_active = TRUE
            AND ss.id = (
              SELECT ss2.id FROM standings_snapshots ss2
              WHERE ss2.season_id = s.id
              ORDER BY ss2.captured_at DESC, ss2.id DESC LIMIT 1
            )
          ORDER BY sr.position ASC
        `);

        if (risultato.rows.length === 0) {
          risposta = "Classifica non disponibile: importa prima i dati della lega.";
        } else {
          const squadre = risultato.rows;
          const righe = squadre.map((riga) => {
            const punti = Number(riga.points);
            const puntiTesto = Number.isInteger(punti) ? String(punti) : punti.toFixed(1);
            const differenza = Number(riga.goal_difference);
            const differenzaTesto = differenza > 0 ? `+${differenza}` : String(differenza);
            return `${riga.position}. ${riga.squadra} | ${puntiTesto} pt | ${riga.giocate} PG | ` +
              `${riga.vittorie}V ${riga.pareggi}N ${riga.sconfitte}P | ` +
              `GF ${riga.gol_fatti} GS ${riga.gol_subiti} DR ${differenzaTesto} | ` +
              `MG ${Number(riga.media_gol).toFixed(2)} | U5 ${riga.punti_ultime5} pt (${riga.forma})`;
          });

          const conPartite = squadre.filter(s => Number(s.giocate) > 0);
          const primato = (elenco, campo, massimo) => {
            if (elenco.length === 0) return "N/D";
            const valori = elenco.map(s => Number(s[campo]));
            const migliore = massimo ? Math.max(...valori) : Math.min(...valori);
            return elenco
              .filter(s => Number(s[campo]) === migliore)
              .map(s => s.squadra)
              .join(", ");
          };

          const miglioreForma = conPartite.length
            ? Math.max(...conPartite.map(s => Number(s.punti_ultime5)))
            : null;
          const squadreInForma = miglioreForma === null
            ? "N/D"
            : conPartite
                .filter(s => Number(s.partite_ultime5) > 0 && Number(s.punti_ultime5) === miglioreForma)
                .map(s => s.squadra)
                .join(", ");

          risposta =
            `CLASSIFICA FANTAFULCHO\nStagione: ${squadre[0].stagione}\n` +
            `(U5 = punti nelle ultime 5 partite; V = vittoria, N = pareggio, P = sconfitta)\n\n` +
            righe.join("\n") +
            `\n\n🏅 PRIMATI\n` +
            `⚽ Miglior attacco: ${primato(conPartite, "gol_fatti", true)}\n` +
            `🧤 Miglior difesa: ${primato(conPartite, "gol_subiti", false)}\n` +
            `🔥 Più in forma: ${squadreInForma}`;
        }
      } else if (comando === "!rosa" || comando.startsWith("!rosa ")) {
        const nomeSquadra = testo.slice("!rosa".length).trim();

        if (!nomeSquadra) {
          risposta = "Scrivi !rosa seguito dal nome della squadra. Esempio: !rosa Super Barciolona";
        } else {
          const risultato = await pool.query(`
            SELECT
              t.name AS squadra,
              p.name AS giocatore,
              COALESCE(re.role_at_snapshot, p.role, '') AS ruolo,
              re.purchase_price AS costo
            FROM seasons s
            JOIN teams t ON t.season_id = s.id
            JOIN LATERAL (
              SELECT rs.id
              FROM roster_snapshots rs
              WHERE rs.team_id = t.id
              ORDER BY rs.captured_at DESC, rs.id DESC
              LIMIT 1
            ) rs ON TRUE
            JOIN roster_entries re ON re.snapshot_id = rs.id
            JOIN players p ON p.id = re.player_id
            WHERE s.is_active = TRUE
              AND t.is_active = TRUE
              AND t.name ILIKE $1
            ORDER BY ruolo, p.name
          `, [nomeSquadra]);

          if (risultato.rows.length === 0) {
            risposta = "Rosa non trovata o non disponibile. Controlla il nome della squadra.";
          } else {
            const righe = risultato.rows.map((riga) => {
              const ruolo = riga.ruolo ? ` (${riga.ruolo})` : "";
              const costo = riga.costo !== null && riga.costo !== undefined
                ? ` | ${Number(riga.costo)} crediti`
                : "";
              return `• ${riga.giocatore}${ruolo}${costo}`;
            });

            risposta =
              `ROSA ${risultato.rows[0].squadra}\n` +
              `Giocatori: ${righe.length}\n\n` +
              righe.join("\n");
          }
        }
      } else if (comando === "!rose") {
        const risultato = await pool.query(`
          SELECT
            t.name AS squadra,
            COUNT(re.player_id)::int AS giocatori
          FROM seasons s
          JOIN teams t ON t.season_id = s.id
          LEFT JOIN LATERAL (
            SELECT rs.id
            FROM roster_snapshots rs
            WHERE rs.team_id = t.id
            ORDER BY rs.captured_at DESC, rs.id DESC
            LIMIT 1
          ) rs ON TRUE
          LEFT JOIN roster_entries re ON re.snapshot_id = rs.id
          WHERE s.is_active = TRUE
            AND t.is_active = TRUE
          GROUP BY t.id, t.name
          ORDER BY t.name
        `);

        if (risultato.rows.length === 0) {
          risposta = "Nessuna rosa disponibile.";
        } else {
          const righe = risultato.rows.map((riga) =>
            `• ${riga.squadra}: ${riga.giocatori} giocatori`
          );

          risposta = "ROSE FANTAFULCHO\n\n" + righe.join("\n");
        }
      } else if (comando === "!calendario" || comando === "!calendario completo") {
        const completo = comando === "!calendario completo";

        const limite = completo ? "" : "LIMIT 5";

        const risultato = await pool.query(`
          WITH giornate_future AS (
            SELECT
              md.id,
              md.number,
              md.date_start
            FROM matchdays md
            JOIN seasons s ON s.id = md.season_id
            WHERE s.is_active = TRUE
              AND EXISTS (
                SELECT 1
                FROM matches m
                WHERE m.matchday_id = md.id
                  AND m.status = 'scheduled'
              )
            ORDER BY md.number ASC
            ${limite}
          )
          SELECT
            gf.number AS giornata,
            TO_CHAR(gf.date_start, 'DD/MM/YYYY') AS data,
            casa.name AS casa,
            trasferta.name AS trasferta
          FROM giornate_future gf
          JOIN matches m ON m.matchday_id = gf.id
          JOIN teams casa ON casa.id = m.home_team_id
          JOIN teams trasferta ON trasferta.id = m.away_team_id
          WHERE m.status = 'scheduled'
          ORDER BY gf.number ASC, m.id ASC
        `);

        if (risultato.rows.length === 0) {
          risposta = "Non ci sono partite future programmate.";
        } else {
          const gruppi = new Map();

          for (const riga of risultato.rows) {
            if (!gruppi.has(riga.giornata)) {
              gruppi.set(riga.giornata, {
                data: riga.data,
                partite: []
              });
            }

            gruppi.get(riga.giornata).partite.push(
              `- ${riga.casa} - ${riga.trasferta}`
            );
          }

          const righe = Array.from(gruppi.entries()).map(([giornata, dati]) =>
            `GIORNATA ${giornata}${dati.data ? " | " + dati.data : ""}\n` +
            dati.partite.join("\n")
          );

          risposta =
            (completo ? "CALENDARIO COMPLETO FANTAFULCHO\n\n" : "CALENDARIO FANTAFULCHO\n\n") +
            righe.join("\n\n");
        }
      } else if (comando === "!risultati") {
        const risultato = await pool.query(`
          WITH ultima_giornata AS (
            SELECT md.id, md.number
            FROM matchdays md
            JOIN seasons s ON s.id = md.season_id
            WHERE s.is_active = TRUE
              AND EXISTS (
                SELECT 1
                FROM matches m
                WHERE m.matchday_id = md.id
                  AND m.status = 'played'
              )
            ORDER BY md.number DESC
            LIMIT 1
          )
          SELECT
            ug.number AS giornata,
            casa.name AS casa,
            trasferta.name AS trasferta,
            m.home_score,
            m.away_score,
            m.home_fantapoints,
            m.away_fantapoints
          FROM ultima_giornata ug
          JOIN matches m ON m.matchday_id = ug.id
          JOIN teams casa ON casa.id = m.home_team_id
          JOIN teams trasferta ON trasferta.id = m.away_team_id
          WHERE m.status = 'played'
          ORDER BY m.id
        `);

        if (risultato.rows.length === 0) {
          risposta = "Non sono ancora disponibili risultati.";
        } else {
          const righe = risultato.rows.map((riga) => {
            const risultatoGol = `${formatMatchScore(riga.home_score)}-${formatMatchScore(riga.away_score)}`;
            const fantapunti = riga.home_fantapoints !== null && riga.away_fantapoints !== null
              ? ` | FP ${formatMatchScore(riga.home_fantapoints)}-${formatMatchScore(riga.away_fantapoints)}`
              : "";
            return `- ${riga.casa} ${risultatoGol}${fantapunti} ${riga.trasferta}`;
          });

          risposta =
            `RISULTATI GIORNATA ${risultato.rows[0].giornata}\n\n` +
            righe.join("\n");
        }
      } else if (comando === "!ultimi") {
        const risultato = await pool.query(`
          WITH ultime_giornate AS (
            SELECT md.id, md.number
            FROM matchdays md
            JOIN seasons s ON s.id = md.season_id
            WHERE s.is_active = TRUE
              AND EXISTS (
                SELECT 1 FROM matches m
                WHERE m.matchday_id = md.id
                  AND m.status = 'played'
              )
            ORDER BY md.number DESC
            LIMIT 5
          )
          SELECT
            ug.number AS giornata,
            casa.name AS casa,
            trasferta.name AS trasferta,
            m.home_score,
            m.away_score,
            m.home_fantapoints,
            m.away_fantapoints
          FROM ultime_giornate ug
          JOIN matches m ON m.matchday_id = ug.id
          JOIN teams casa ON casa.id = m.home_team_id
          JOIN teams trasferta ON trasferta.id = m.away_team_id
          WHERE m.status = 'played'
          ORDER BY ug.number DESC, m.id
        `);

        if (risultato.rows.length === 0) {
          risposta = "Non ci sono ancora risultati disponibili.";
        } else {
          const gruppi = new Map();

          for (const riga of risultato.rows) {
            if (!gruppi.has(riga.giornata)) {
              gruppi.set(riga.giornata, []);
            }

            const risultatoGol = `${formatMatchScore(riga.home_score)}-${formatMatchScore(riga.away_score)}`;
            const fantapunti = riga.home_fantapoints !== null && riga.away_fantapoints !== null
              ? ` | FP ${formatMatchScore(riga.home_fantapoints)}-${formatMatchScore(riga.away_fantapoints)}`
              : "";
            gruppi.get(riga.giornata).push(
              `- ${riga.casa} ${risultatoGol}${fantapunti} ${riga.trasferta}`
            );
          }

          risposta = "ULTIME GIORNATE FANTAFULCHO\n\n" +
            Array.from(gruppi.entries()).map(([giornata, partite]) =>
              `GIORNATA ${giornata}\n${partite.join("\n")}`
            ).join("\n\n");
        }
      } else if (comando === "!attacco" || comando === "!difesa") {
        const risultato = await pool.query(`
          WITH partite AS (
            SELECT
              m.home_team_id AS team_id,
              m.home_score AS fatti,
              m.away_score AS subiti
            FROM matches m
            JOIN matchdays md ON md.id = m.matchday_id
            JOIN seasons s ON s.id = md.season_id
            WHERE s.is_active = TRUE
              AND m.status = 'played'

            UNION ALL

            SELECT
              m.away_team_id AS team_id,
              m.away_score AS fatti,
              m.home_score AS subiti
            FROM matches m
            JOIN matchdays md ON md.id = m.matchday_id
            JOIN seasons s ON s.id = md.season_id
            WHERE s.is_active = TRUE
              AND m.status = 'played'
          )
          SELECT
            t.name AS squadra,
            COUNT(p.team_id)::int AS giocate,
            COALESCE(SUM(p.fatti), 0) AS fatti,
            COALESCE(SUM(p.subiti), 0) AS subiti
          FROM teams t
          JOIN seasons s ON s.id = t.season_id
          LEFT JOIN partite p ON p.team_id = t.id
          WHERE s.is_active = TRUE
            AND t.is_active = TRUE
          GROUP BY t.id, t.name
        `);

        const squadre = risultato.rows;

        if (squadre.length === 0) {
          risposta = "Statistiche non disponibili.";
        } else {
          if (comando === "!attacco") {
            squadre.sort((a, b) =>
              Number(b.fatti) - Number(a.fatti) ||
              Number(a.subiti) - Number(b.subiti)
            );

            risposta = "CLASSIFICA ATTACCHI\n\n" +
              squadre.map((s, i) =>
                `${i + 1}. ${s.squadra} - ${Number(s.fatti)} gol fatti (${s.giocate} partite)`
              ).join("\n");
          } else {
            squadre.sort((a, b) =>
              Number(a.subiti) - Number(b.subiti) ||
              Number(b.fatti) - Number(a.fatti)
            );

            risposta = "CLASSIFICA DIFESE\n\n" +
              squadre.map((s, i) =>
                `${i + 1}. ${s.squadra} - ${Number(s.subiti)} gol subiti (${s.giocate} partite)`
              ).join("\n");
          }
        }
      } else if (comando === "!forma") {
        const risultato = await pool.query(`
          WITH partite_squadre AS (
            SELECT
              t.id AS team_id,
              t.name AS squadra,
              md.number AS giornata,
              m.id AS partita_id,
              m.home_score AS fatti,
              m.away_score AS subiti
            FROM matches m
            JOIN matchdays md ON md.id = m.matchday_id
            JOIN seasons s ON s.id = md.season_id
            JOIN teams t ON t.id = m.home_team_id
            WHERE s.is_active = TRUE
              AND t.is_active = TRUE
              AND m.status = 'played'

            UNION ALL

            SELECT
              t.id AS team_id,
              t.name AS squadra,
              md.number AS giornata,
              m.id AS partita_id,
              m.away_score AS fatti,
              m.home_score AS subiti
            FROM matches m
            JOIN matchdays md ON md.id = m.matchday_id
            JOIN seasons s ON s.id = md.season_id
            JOIN teams t ON t.id = m.away_team_id
            WHERE s.is_active = TRUE
              AND t.is_active = TRUE
              AND m.status = 'played'
          ),
          ultime AS (
            SELECT *,
              ROW_NUMBER() OVER (
                PARTITION BY team_id
                ORDER BY giornata DESC, partita_id DESC
              ) AS posizione
            FROM partite_squadre
          )
          SELECT
            squadra,
            COUNT(*)::int AS giocate,
            STRING_AGG(
              CASE
                WHEN fatti > subiti THEN 'V'
                WHEN fatti = subiti THEN 'N'
                ELSE 'P'
              END,
              ' ' ORDER BY posizione DESC
            ) AS forma
          FROM ultime
          WHERE posizione <= 5
          GROUP BY team_id, squadra
          ORDER BY squadra
        `);

        if (risultato.rows.length === 0) {
          risposta = "Non ci sono ancora dati sufficienti per la forma.";
        } else {
          risposta = "FORMA ULTIME 5 PARTITE\n\n" +
            risultato.rows.map(s =>
              `${s.squadra}: ${s.forma} (${s.giocate} partite)`
            ).join("\n") +
            "\n\nV = Vittoria | N = Pareggio | P = Sconfitta";
        }
      } else if (comando === "!confronto" || comando.startsWith("!confronto ")) {
        const nomi = testo.slice("!confronto".length).trim().split(/\s+vs\s+/i);

        if (nomi.length !== 2 || !nomi[0].trim() || !nomi[1].trim()) {
          risposta = "Usa: !confronto Squadra 1 vs Squadra 2";
        } else {
          const risultato = await pool.query(`
            WITH partite AS (
              SELECT
                m.home_team_id AS team_id,
                m.home_score AS fatti,
                m.away_score AS subiti
              FROM matches m
              JOIN matchdays md ON md.id = m.matchday_id
              JOIN seasons s ON s.id = md.season_id
              WHERE s.is_active = TRUE
                AND m.status = 'played'

              UNION ALL

              SELECT
                m.away_team_id AS team_id,
                m.away_score AS fatti,
                m.home_score AS subiti
              FROM matches m
              JOIN matchdays md ON md.id = m.matchday_id
              JOIN seasons s ON s.id = md.season_id
              WHERE s.is_active = TRUE
                AND m.status = 'played'
            ),
            statistiche AS (
              SELECT
                team_id,
                COUNT(*)::int AS giocate,
                COALESCE(SUM(fatti), 0) AS fatti,
                COALESCE(SUM(subiti), 0) AS subiti,
                SUM(CASE
                  WHEN fatti > subiti THEN 3
                  WHEN fatti = subiti THEN 1
                  ELSE 0
                END) AS punti,
                SUM(CASE WHEN fatti > subiti THEN 1 ELSE 0 END) AS vittorie,
                SUM(CASE WHEN fatti = subiti THEN 1 ELSE 0 END) AS pareggi,
                SUM(CASE WHEN fatti < subiti THEN 1 ELSE 0 END) AS sconfitte
              FROM partite
              GROUP BY team_id
            )
            SELECT
              t.name AS squadra,
              COALESCE(st.giocate, 0) AS giocate,
              COALESCE(st.fatti, 0) AS fatti,
              COALESCE(st.subiti, 0) AS subiti,
              COALESCE(st.punti, 0) AS punti,
              COALESCE(st.vittorie, 0) AS vittorie,
              COALESCE(st.pareggi, 0) AS pareggi,
              COALESCE(st.sconfitte, 0) AS sconfitte
            FROM teams t
            JOIN seasons s ON s.id = t.season_id
            LEFT JOIN statistiche st ON st.team_id = t.id
            WHERE s.is_active = TRUE
              AND t.is_active = TRUE
              AND LOWER(t.name) = ANY($1::text[])
          `, [[nomi[0].trim().toLowerCase(), nomi[1].trim().toLowerCase()]]);

          if (risultato.rows.length !== 2) {
            risposta = "Non trovo entrambe le squadre. Controlla i nomi e riprova.";
          } else {
            risposta = "CONFRONTO FANTAFULCHO\n\n" +
              risultato.rows.map(s =>
                `${s.squadra}\n` +
                `Partite: ${s.giocate}\n` +
                `Vittorie/Pareggi/Sconfitte: ${s.vittorie}/${s.pareggi}/${s.sconfitte}\n` +
                `Gol fatti/subiti: ${Number(s.fatti)}/${Number(s.subiti)}\n` +
                `Punti: ${s.punti}`
              ).join("\n\n");
          }
        }
      } else if (comando === "!giornata") {
        const risultato = await pool.query(`
          WITH giornata_corrente AS (
            SELECT md.id, md.number
            FROM matchdays md
            JOIN seasons s ON s.id = md.season_id
            WHERE s.is_active = TRUE
            ORDER BY
              CASE WHEN EXISTS (
                SELECT 1 FROM matches m
                WHERE m.matchday_id = md.id AND m.status = 'scheduled'
              ) THEN 0 ELSE 1 END,
              CASE WHEN EXISTS (
                SELECT 1 FROM matches m
                WHERE m.matchday_id = md.id AND m.status = 'scheduled'
              ) THEN md.number END ASC,
              CASE WHEN NOT EXISTS (
                SELECT 1 FROM matches m
                WHERE m.matchday_id = md.id AND m.status = 'scheduled'
              ) THEN md.number END DESC
            LIMIT 1
          )
          SELECT
            gc.number AS giornata,
            casa.name AS casa,
            trasferta.name AS trasferta,
            m.home_score,
            m.away_score,
            m.status
          FROM giornata_corrente gc
          JOIN matches m ON m.matchday_id = gc.id
          JOIN teams casa ON casa.id = m.home_team_id
          JOIN teams trasferta ON trasferta.id = m.away_team_id
          ORDER BY m.id
        `);

        if (risultato.rows.length === 0) {
          risposta = "Giornata non disponibile.";
        } else {
          const righe = risultato.rows.map((riga) => {
            if (riga.status === "played") {
              return `• ${riga.casa} ${riga.home_score}-${riga.away_score} ${riga.trasferta}`;
            }

            return `• ${riga.casa} - ${riga.trasferta} (da giocare)`;
          });

          risposta =
            `GIORNATA ${risultato.rows[0].giornata}\n\n` +
            righe.join("\n");
        }
      } else if (comando === "!scambi") {
        const result = await listRecentTransfers(pool);
        risposta = result.rowCount
          ? "📋 ULTIMI SCAMBI FANTAFULCHO\n\n" + result.rows.map(x =>
              "• " + x.player_name + ": " + x.seller + " → " + x.buyer +
              (Number(x.credits_seller_paid) ? " | Cedente versa: " + x.credits_seller_paid : "") +
              (Number(x.credits_seller_received) ? " | Cedente riceve: " + x.credits_seller_received : "") +
              (x.operation_type ? " | " + x.operation_type : "") +
              (x.operation_date ? " | " + new Date(x.operation_date).toLocaleDateString("it-IT") : "")
            ).join("\n")
          : "Non risultano ancora scambi importati.";
      } else if (comando === "!stato") {
        const risultato = await pool.query(`
          SELECT
            s.name AS stagione,
            (SELECT COUNT(*) FROM participants) AS partecipanti,
            (SELECT COUNT(*) FROM teams WHERE season_id = s.id) AS squadre,
            (SELECT COUNT(*) FROM import_batches
             WHERE status = 'pending') AS importazioni_in_attesa
          FROM seasons s
          WHERE s.is_active = TRUE
          LIMIT 1
        `);

        if (risultato.rows.length === 0) {
          risposta = "Non è ancora configurata una stagione attiva.";
        } else {
          const stato = risultato.rows[0];
          risposta =
            "📊 STATO DI FANTAFULCHO\n\n" +
            `🏆 Stagione: ${stato.stagione}\n` +
            `👥 Partecipanti: ${stato.partecipanti}\n` +
            `⚽ Squadre: ${stato.squadre}\n` +
            `📥 Importazioni in attesa: ${stato.importazioni_in_attesa}`;
        }
      } else {
        risposta = "Comando non riconosciuto. Scrivi !help.";
      }

      console.log("RISPOSTA PREPARATA:", risposta);

      const contextInfo = contenuto.extendedTextMessage?.contextInfo ||
        msg.message.extendedTextMessage?.contextInfo || {};
      const menzioni = Array.isArray(contextInfo.mentionedJid)
        ? [...new Set(contextInfo.mentionedJid.filter(Boolean))]
        : [];
      const payloadRisposta = { text: risposta };
      if ((comando === "!zitto" || comando.startsWith("!zitto ")) && menzioni.length) {
        payloadRisposta.text = `@${menzioni[0].split("@")[0]} ${risposta}`;
        payloadRisposta.mentions = [menzioni[0]];
      }
      try {
        if (rispostaPrivata) {
          const linkedJid = await pool.query(
            "SELECT whatsapp_jid FROM legends_profiles WHERE whatsapp_jid=ANY($1::text[]) LIMIT 1",
            [[...new Set([mittente, ...mittentiPossibili].filter(Boolean))]]
          );
          const destinatario = linkedJid.rows[0]?.whatsapp_jid ||
            mittentiPossibili.find(jid => jid.endsWith("@s.whatsapp.net")) || mittente;
          try {
            const invio = await sock.sendMessage(destinatario, payloadRisposta);
            if (!invio) throw new Error("WhatsApp non ha confermato l'invio privato.");
            console.log("FORMAZIONE INVIATA IN PRIVATO:", invio?.key?.id || "ID non disponibile");
          } catch (privateError) {
            console.error("Invio formazione privata fallito:", privateError?.message || privateError);
            await sendMessageSafe(sock, chat, { text: "⚠️ Non riesco a consegnare la formazione in privato. Apri prima una chat privata con il bot e scrivigli un messaggio, poi riprova." });
          }
        } else {
          const invio = await sendMessageSafe(sock, chat, payloadRisposta);
          console.log("MESSAGGIO INVIATO:", invio?.key?.id || "ID non disponibile");
        }
      } catch (sendError) {
        console.error("INVIO RISPOSTA FALLITO:", sendError?.message || sendError);
        throw sendError;
      }

    } catch (error) {
      console.error("ERRORE GESTIONE MESSAGGIO:", error);
    }
  }
});


}

const PORT = Number(process.env.PORT || 3000);

http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("Fantacalcio Bot attivo");
}).listen(PORT, "0.0.0.0", () => {
  console.log(`Server attivo sulla porta ${PORT}`);
});

startBot().catch(console.error);

process.on("SIGTERM", async () => {
  stopping = true;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  if (lockRetryTimer) clearTimeout(lockRetryTimer);
  if (globalThis.__legendsTimer) clearInterval(globalThis.__legendsTimer);
  if (whatsappLockClient) {
    try {
      if (whatsappLockAcquired) {
        await whatsappLockClient.query("SELECT pg_advisory_unlock($1::bigint)", [WHATSAPP_LOCK_ID]);
      }
    } catch (error) {
      console.error("Errore rilascio lock WhatsApp:", error?.message || error);
    }
    whatsappLockClient.release();
    whatsappLockClient = null;
    whatsappLockAcquired = false;
  }
  await pool.end();
  process.exit(0);
});
