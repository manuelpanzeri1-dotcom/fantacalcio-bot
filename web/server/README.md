# FantaHub API

Backend PostgreSQL indipendente dal bot WhatsApp. Il server serve anche il frontend da `web/index.html`.

## Avvio
1. Configura un database PostgreSQL dedicato.
2. Applica `web/server/schema.sql`.
3. Imposta `FANTAHUB_DATABASE_URL`.
4. Avvia `node web/server/index.js`.
5. Apri la porta HTTP configurata (default 3100).

Variabili: `FANTAHUB_DATABASE_URL`, `PORT` o `FANTAHUB_PORT`, `FANTAHUB_APP_ORIGIN`, `NODE_ENV=production`, `PGSSL=require`.

## API principali
- Account: `POST /api/register`, `POST /api/login`, `POST /api/logout`, `GET /api/me`.
- Leghe: `GET/POST /api/leagues`, inviti con `/api/leagues/:id/invites`.
- Squadre: `GET/POST /api/leagues/:id/teams`, rinomina con `PATCH /api/teams/:id`.
- Rose: `GET/POST /api/teams/:id/roster`, modifica con `PUT /api/teams/:id/roster/:entryId`, eliminazione con `DELETE` sullo stesso percorso.
- Classifica: `GET/PUT /api/leagues/:id/standings`. Le correzioni manuali creano snapshot.
- Calendario: `GET /api/leagues/:id/calendar`, nuova partita con `POST /api/leagues/:id/matches`, modifica risultato con `PATCH /api/matches/:id`, eliminazione con `DELETE`.
- Mercato: `GET/POST /api/leagues/:id/transactions`.
- Import: `POST /api/leagues/:id/import` con tipo e righe già normalizzate.
- Stato servizio: `GET /api/health`.

## Permessi e sicurezza
Ogni lettura richiede membership alla lega. Import, modifiche alle rose, calendario, classifica e mercato sono riservati a owner/admin e verificati lato server. Le modifiche manuali alle rose sono registrate in `fantahub.roster_changes`. Le query usano parametri PostgreSQL; password derivate con scrypt e salt casuale; sessioni casuali con solo hash memorizzato; cookie HttpOnly, SameSite=Lax e Secure in produzione.

## Limiti prima di una beta pubblica
Servono test end-to-end con database reale, import batch atomico, backup/ripristino, verifica email e recupero password, monitoraggio, privacy policy e termini. Le funzioni di analisi statistiche sono basate sui dati importati o inseriti: non è ancora collegato un provider AI o una fonte live per infortuni e probabili formazioni.

Non usare il database del bot WhatsApp e non inserire credenziali Leghe.it.
