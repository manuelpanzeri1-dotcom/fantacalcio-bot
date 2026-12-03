FANTAFULCHO LEGENDS + PROMEMORIA FORMAZIONE SERIE A

CONTENUTO
- Fantafulcho-Legends-index.js: versione completa del bot, basata sul file aggiornato fornito, con Legends e promemoria Serie A.
- Fantafulcho-Legends-migrazione.sql: migrazione idempotente per creare le tabelle Legends e quelle dei promemoria.

PROMEMORIA FORMAZIONE
- Il bot controlla il calendario Serie A ogni 5 minuti.
- Invia un messaggio nel gruppo circa 2 ore prima del calcio d'inizio della prima partita di ogni giornata.
- I gruppi vengono attivati automaticamente quando il bot riceve un messaggio nel gruppo.
- Comandi: !promemoria (stato), !promemoria attiva, !promemoria disattiva.
- Solo gli amministratori del gruppo possono attivare/disattivare.
- Ogni gruppo riceve un solo promemoria per giornata, anche dopo riavvii del bot.
- Se la giornata risulta già iniziata nei risultati pubblicati, il promemoria viene saltato.

FONTE CALENDARIO
open-matchday, file CSV Serie A 2026/27 e stagioni successive. Aggiornamento giornaliero; fonte non live.
https://github.com/oladeeayo/open-matchday
La fonte pubblica gli orari con convenzione fissa CET (UTC+1); la visualizzazione in Europe/Rome tiene conto dell'ora legale.
Uso personale/non commerciale e attribuzione alla fonte, secondo le condizioni del progetto.

INSTALLAZIONE
1. Eseguire la migrazione SQL nel database ReverHost una sola volta (è idempotente).
2. Sostituire il file index.js con Fantafulcho-Legends-index.js.
3. Verificare node --check index.js prima del deploy.
4. Effettuare il deploy solo quando si è pronti.

Non contiene credenziali o dati di autenticazione WhatsApp.
