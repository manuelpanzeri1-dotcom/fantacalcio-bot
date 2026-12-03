

import makeWASocket, {
  DisconnectReason,
  BufferJSON,
  initAuthCreds,
  proto,
  fetchLatestBaileysVersion
} from "@whiskeysockets/baileys";

import P from "pino";
import qrcode from "qrcode-terminal";
import pg from "pg";
import http from "node:http";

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

      set: async (entries) => {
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
      }
    }
  };

  const saveCreds = async () => {
    await pool.query(
      `INSERT INTO whatsapp_auth (category, key_id, data)
       VALUES ('creds', 'main', $1::jsonb)
       ON CONFLICT (category, key_id)
       DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`,
      [JSON.stringify(encode(creds))]
    );
  };

  return { state, saveCreds };
}

let reconnectTimer;
let stopping = false;

async function startBot() {
  if (stopping) return;

  const { state, saveCreds } = await createAuthState();

   const { version, isLatest } = await fetchLatestBaileysVersion();
  console.log("Versione WhatsApp Web:", version.join("."));
  console.log("Versione aggiornata:", isLatest);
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
    }

    if (connection === "close") {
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

      if (!chat?.endsWith("@g.us")) continue;

      const contenuto =
        msg.message.ephemeralMessage?.message ||
        msg.message.viewOnceMessage?.message ||
        msg.message;

      const testo = (
        contenuto.conversation ||
        contenuto.extendedTextMessage?.text ||
        contenuto.imageMessage?.caption ||
        contenuto.videoMessage?.caption ||
        contenuto.documentMessage?.caption ||
        ""
      ).trim();

      console.log("MESSAGGIO:", JSON.stringify(testo));
      console.log("MITTENTE:", msg.key.participant || msg.key.remoteJid);

      const comando = testo.toLowerCase();

      if (!comando.startsWith("!")) continue;

      let risposta;

      if (comando === "!bot") {
        risposta = "⚽ Fantafulcho è online e pronto!";
      } else if (comando === "!help") {
        risposta =
          "⚽ FANTAFULCHO\n\n" +
          "!bot - Controlla se sono online\n" +
          "!help - Mostra i comandi\n" +
          "!classifica - Mostra la classifica della lega\n" +
          "!rosa <squadra> - Mostra la rosa di una squadra\n" +
          "!rose - Riepilogo di tutte le rose\n" +
          "!calendario - Mostra le prossime partite\n" +
          "!risultati - Mostra gli ultimi risultati\n" +
          "!giornata - Mostra la giornata corrente\n" +
          "!stato - Mostra lo stato della lega";
      } else if (comando === "!classifica") {
        const risultato = await pool.query(`
          SELECT
            s.name AS stagione,
            sr.position,
            t.name AS squadra,
            sr.points,
            sr.goal_difference
          FROM seasons s
          JOIN standings_snapshots ss
            ON ss.season_id = s.id
          JOIN standings_rows sr
            ON sr.snapshot_id = ss.id
          JOIN teams t
            ON t.id = sr.team_id
          WHERE s.is_active = TRUE
            AND ss.id = (
              SELECT ss2.id
              FROM standings_snapshots ss2
              WHERE ss2.season_id = s.id
              ORDER BY ss2.captured_at DESC, ss2.id DESC
              LIMIT 1
            )
          ORDER BY sr.position ASC
        `);

        if (risultato.rows.length === 0) {
          risposta = "Classifica non disponibile: importa prima i dati della lega.";
        } else {
          const righe = risultato.rows.map((riga) => {
            const punti = Number(riga.points);
            const puntiTesto = Number.isInteger(punti)
              ? String(punti)
              : punti.toFixed(1);
            const differenza = Number(riga.goal_difference);
            const differenzaTesto = differenza > 0
              ? `+${differenza}`
              : String(differenza);

            return `${riga.position}. ${riga.squadra} | ${puntiTesto} pt | DR ${differenzaTesto}`;
          });

          risposta =
            `CLASSIFICA FANTAFULCHO\nStagione: ${risultato.rows[0].stagione}\n\n` +
            righe.join("\n");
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
              COALESCE(re.role_at_snapshot, p.role, '') AS ruolo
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
            const righe = risultato.rows.map((riga) =>
              `• ${riga.giocatore}${riga.ruolo ? " (" + riga.ruolo + ")" : ""}`
            );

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
      } else if (comando === "!calendario") {
        const risultato = await pool.query(`
          SELECT
            md.number AS giornata,
            TO_CHAR(md.date_start, 'DD/MM/YYYY') AS data,
            casa.name AS casa,
            trasferta.name AS trasferta
          FROM matches m
          JOIN matchdays md ON md.id = m.matchday_id
          JOIN seasons s ON s.id = md.season_id
          JOIN teams casa ON casa.id = m.home_team_id
          JOIN teams trasferta ON trasferta.id = m.away_team_id
          WHERE s.is_active = TRUE
            AND m.status = 'scheduled'
          ORDER BY md.number ASC, md.date_start ASC NULLS LAST, m.id ASC
          LIMIT 10
        `);

        if (risultato.rows.length === 0) {
          risposta = "Non ci sono partite future programmate.";
        } else {
          const righe = risultato.rows.map((riga) =>
            `G${riga.giornata}${riga.data ? " | " + riga.data : ""}\n${riga.casa} - ${riga.trasferta}`
          );

          risposta = "CALENDARIO FANTAFULCHO\n\n" + righe.join("\n\n");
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
            m.away_score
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
          const righe = risultato.rows.map((riga) =>
            `• ${riga.casa} ${riga.home_score}-${riga.away_score} ${riga.trasferta}`
          );

          risposta =
            `RISULTATI GIORNATA ${risultato.rows[0].giornata}\n\n` +
            righe.join("\n");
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

      const invio = await sock.sendMessage(chat, {
        text: risposta
      });

      console.log("MESSAGGIO INVIATO:", invio?.key?.id || "ID non disponibile");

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
  await pool.end();
  process.exit(0);
});
