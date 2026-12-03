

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

// Limite comandi: 5 per persona in una finestra mobile di 5 minuti.
const comandiPerUtente = new Map();
const LIMITE_COMANDI = 5;
const FINESTRA_COMANDI_MS = 5 * 60 * 1000;

function comandoRiconosciuto(comando) {
  const esatti = new Set([
    "!mattia gay",
    "!cambiaso out",
    "!67",
    "!bot",
    "!help",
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
    "!stato"
  ]);

  return esatti.has(comando) ||
    /^!rosa(?:\s|$)/.test(comando) ||
    /^!confronto(?:\s|$)/.test(comando);
}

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

      // I messaggi che iniziano con ! ma non corrispondono a un comando noto non consumano quota.
      if (!comandoRiconosciuto(comando)) {
        await sock.sendMessage(chat, {
          text: "Comando non riconosciuto. Scrivi !help."
        });
        continue;
      }

      const mittente = msg.key.participant || msg.key.remoteJid;
      const adesso = Date.now();
      const utilizziRecenti = (comandiPerUtente.get(mittente) || [])
        .filter(timestamp => adesso - timestamp < FINESTRA_COMANDI_MS);

      if (utilizziRecenti.length >= LIMITE_COMANDI) {
        const attesaMs = FINESTRA_COMANDI_MS - (adesso - utilizziRecenti[0]);
        const secondi = Math.ceil(attesaMs / 1000);
        const minuti = Math.floor(secondi / 60);
        const secondiResidui = secondi % 60;
        const attesaTesto = minuti > 0
          ? `${minuti} min e ${secondiResidui} sec`
          : `${secondi} sec`;

        comandiPerUtente.set(mittente, utilizziRecenti);
        await sock.sendMessage(chat, {
          text: `⏳ Hai già utilizzato i 5 comandi disponibili. Riprova tra ${attesaTesto}.`
        });
        continue;
      }

      utilizziRecenti.push(adesso);
      comandiPerUtente.set(mittente, utilizziRecenti);

      let risposta;

      if (comando === "!mattia gay") {
        risposta = "Mattia è gay 🌈";
      } else if (comando === "!cambiaso out") {
        risposta = "Cambiaso è il peggior calciatore della storia e non deve vedere il campo. 💀";
      } else if (comando === "!67") {
        risposta = "67676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767676767";
      } else if (comando === "!bot") {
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
          "!ultimi - Mostra gli ultimi risultati\n" +
          "!attacco - Classifica dei gol fatti\n" +
          "!difesa - Classifica delle difese\n" +
          "!forma - Forma recente delle squadre\n" +
          "!confronto <squadra1> vs <squadra2> - Confronta due squadre\n" +
          "!giornata - Mostra la giornata corrente\n" +
          "!stato - Mostra lo stato della lega\n" +
          "!mattia gay - Easter egg\n" +
          "!cambiaso out - Easter egg\n" +
          "!67 - Easter egg";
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
          const formatScore = (valore) => {
            const numero = Number(valore);
            return Number.isFinite(numero) ? String(numero) : "-";
          };

          const righe = risultato.rows.map((riga) =>
            `- ${riga.casa} ${formatScore(riga.home_score)}-${formatScore(riga.away_score)} ${riga.trasferta}`
          );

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
            m.away_score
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
          const formatScore = (valore) => {
            const numero = Number(valore);
            return Number.isFinite(numero) ? String(numero) : "-";
          };

          const gruppi = new Map();

          for (const riga of risultato.rows) {
            if (!gruppi.has(riga.giornata)) {
              gruppi.set(riga.giornata, []);
            }

            gruppi.get(riga.giornata).push(
              `- ${riga.casa} ${formatScore(riga.home_score)}-${formatScore(riga.away_score)} ${riga.trasferta}`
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
