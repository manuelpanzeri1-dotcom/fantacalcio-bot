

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
          "!stato - Mostra lo stato della lega";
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
