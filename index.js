
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason
} from "@whiskeysockets/baileys";

import P from "pino";
import qrcode from "qrcode-terminal";

const AUTH_DIR = process.env.AUTH_DIR || "./auth_info";

async function startBot() {
  const { state, saveCreds } =
    await useMultiFileAuthState(AUTH_DIR);

  const sock = makeWASocket({
    auth: state,
    logger: P({ level: "silent" }),
    printQRInTerminal: false,
    browser: ["Fantacalcio Bot", "Chrome", "1.0.0"]
  });

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      console.log("SCANSIONA QUESTO QR CON WHATSAPP:");
      qrcode.generate(qr, { small: true });
    }

    if (connection === "open") {
      console.log("Fantacalcio Bot connesso!");
    }

    if (connection === "close") {
      const status = lastDisconnect?.error?.output?.statusCode;

      if (status !== DisconnectReason.loggedOut) {
        console.log("Connessione interrotta. Riprovo...");
        startBot();
      } else {
        console.log("Sessione terminata. Serve un nuovo collegamento.");
      }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;

    for (const msg of messages) {
      if (!msg.message || msg.key.fromMe) continue;

      const chat = msg.key.remoteJid;
      if (!chat?.endsWith("@g.us")) continue;

      const testo =
        msg.message.conversation ||
        msg.message.extendedTextMessage?.text ||
        "";

      if (testo.trim().toLowerCase() === "!bot") {
        await sock.sendMessage(chat, {
          text: "⚽ Fantacalcio Bot è online!"
        });
      }

      if (testo.trim().toLowerCase() === "!help") {
        await sock.sendMessage(chat, {
          text: "⚽ FANTACALCIO BOT\n\n!bot - Controlla se sono online\n!help - Mostra i comandi\n\nNuove funzioni in arrivo!"
        });
      }
    }
  });
}

startBot().catch(console.error);
