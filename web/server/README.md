# FantaHub API

Backend PostgreSQL indipendente dal bot WhatsApp. Il server serve anche il frontend da `web/index.html`.

## Avvio
1. Configura un database PostgreSQL dedicato.
2. Applica `web/server/schema.sql`.
3. Imposta `FANTAHUB_DATABASE_URL`.
4. Avvia `node web/server/index.js`.
5. Apri la porta HTTP configurata (default 3100).

Variabili: `FANTAHUB_DATABASE_URL`, `PORT` o `FANTAHUB_PORT`, `FANTAHUB_APP_ORIGIN`, `NODE_ENV=production`, `PGSSL=require`, `FANTAHUB_FREE_LAUNCH` (default attivo; `false` chiude le nuove adesioni). Gli account registrati durante il lancio ricevono tutte le funzioni Premium per 12 mesi dalla registrazione; la scadenza è memorizzata per utente in `launch_access_until`.

## API principali
- Account: `POST /api/register`, `POST /api/login`, `POST /api/logout`, `GET /api/me`.
- Leghe: `GET/POST /api/leagues`, inviti con `/api/leagues/:id/invites`; membri e ruoli con `GET /api/leagues/:id/members` e `PATCH /api/leagues/:id/members/:userId` (solo owner può assegnare admin).
- Squadre: `GET/POST /api/leagues/:id/teams`, rinomina con `PATCH /api/teams/:id`.
- Rose: `GET/POST /api/teams/:id/roster`, modifica con `PUT /api/teams/:id/roster/:entryId`, eliminazione con `DELETE` sullo stesso percorso; storico con `GET /api/leagues/:id/roster-history`.
- Classifica: `GET/PUT /api/leagues/:id/standings`. Le correzioni manuali creano snapshot.
- Calendario: `GET /api/leagues/:id/calendar`, nuova partita con `POST /api/leagues/:id/matches`, modifica risultato con `PATCH /api/matches/:id`, eliminazione con `DELETE`.
- Mercato: `GET/POST /api/leagues/:id/transactions`; importazione multipla con `POST /api/leagues/:id/transactions/batch`. Scambi, acquisti, svincoli e plusvalenze aggiornano la rosa e il registro audit nella stessa transazione.
- Import: `POST /api/leagues/:id/import` per un singolo file; `POST /api/leagues/:id/import/batch` per 1-4 file in un'unica transazione atomica. Se una categoria fallisce, l'intero pacchetto viene annullato.
- Legends: `GET /api/leagues/:id/legends` calcola missioni idempotenti e restituisce XP, trofei e classifica; `POST /api/leagues/:id/legends/profile` salva il soprannome personale.
- Stato servizio e database: `GET /api/health` (risponde 503 se PostgreSQL manca o non è raggiungibile).

## Permessi e sicurezza
Ogni lettura richiede membership alla lega. Import, modifiche alle rose, calendario, classifica e mercato sono riservati a owner/admin e verificati lato server. Le modifiche manuali alle rose sono registrate in `fantahub.roster_changes`. Le query usano parametri PostgreSQL; password derivate con scrypt e salt casuale; sessioni casuali con solo hash memorizzato; cookie HttpOnly, SameSite=Lax e Secure in produzione. Le richieste di scrittura con sessione in produzione richiedono un header Origin verificabile.

## Limiti prima di una beta pubblica
L'importazione batch atomica è implementata ma deve essere verificata con PostgreSQL reale, inclusi rollback e file combinati. Prima di una beta pubblica servono test end-to-end, backup/ripristino, verifica email e recupero password, monitoraggio, privacy policy e termini. Le integrazioni AI e pagamenti sono implementate ma richiedono chiavi e configurazione esterna prima dell'attivazione. I piani proposti sono €2,99/mese Individuale, €5,99/mese Lega e €1,49 per partecipante/mese Complete. Complete include entrambi i piani e aggiorna la quantità dell'abbonamento in base ai membri effettivi della lega. Le funzioni di analisi sono basate sui dati importati o inseriti: non è collegata una fonte live per infortuni e probabili formazioni.

Non usare il database del bot WhatsApp e non inserire credenziali Leghe.it.


Codici regalo Premium: configurare `FANTAHUB_ADMIN_EMAILS` con le email autorizzate. API amministrazione `GET/POST /api/premium-codes`, revoca `DELETE /api/premium-codes/:id`; riscatto utente `POST /api/premium-codes/redeem`. I codici sono hashati, monouso per account, multi-riscatto fino al limite impostato e concedono il piano completo per la durata configurata senza Stripe.


Email transazionali: il server preferisce Mailjet Send API v3.1 quando sono presenti `MAILJET_API_KEY` e `MAILJET_SECRET_KEY`; `FANTAHUB_EMAIL_FROM` deve contenere un indirizzo mittente già validato in Mailjet (formato supportato: `FantaHub <indirizzo@dominio>` oppure il solo indirizzo). Se le credenziali Mailjet non sono configurate, può essere usato `RESEND_API_KEY` come fallback. Le chiavi vanno conservate esclusivamente nelle variabili ambiente del servizio, mai nel repository.
