# FantaHub API

Backend MVP indipendente dal bot WhatsApp. Il server serve anche il frontend statico da `web/index.html`.

## Avvio locale
1. Configura PostgreSQL e imposta `FANTAHUB_DATABASE_URL` (non usare il database del bot: crea un database dedicato).
2. Esegui `web/server/schema.sql` sul database.
3. Avvia `node web/server/index.js`.
4. Apri `http://localhost:3100` (oppure la porta impostata da `PORT`).

Variabili:
- `FANTAHUB_DATABASE_URL`: connection string PostgreSQL.
- `PORT` oppure `FANTAHUB_PORT`: porta HTTP.
- `FANTAHUB_APP_ORIGIN`: origine pubblica esatta, se vuoi fissarla esplicitamente.
- `NODE_ENV=production`: abilita cookie Secure.
- `PGSSL=require`: abilita SSL PostgreSQL con certificato gestito dal provider.

## Pubblicazione
È presente un blueprint `render.yaml`. Per una prima prova gratuita:
1. Crea un database PostgreSQL separato presso un provider che offra un piano gratuito.
2. Applica `schema.sql`.
3. Crea un Web Service da questo repository e seleziona il branch `feature/fantafulcho-web-v1`; Render può usare il blueprint.
4. Imposta il secret `FANTAHUB_DATABASE_URL` con la connection string del database.
5. Verifica `/api/health`, poi prova registrazione, login, creazione lega/squadra e import rose.

Non incollare la connection string in GitHub o in chat. Inseriscila soltanto nel pannello Secrets/Environment del provider.

## API disponibili
- GET `/api/health`
- POST `/api/register` con `{email, displayName, password}`
- POST `/api/login` con `{email, password}`
- POST `/api/logout`
- GET `/api/me`
- GET/POST `/api/leagues`
- GET/POST `/api/leagues/:id/teams`
- POST `/api/leagues/:id/import` con `{kind:"rosters", rows:[{team,player,role,price}]}`
- GET `/api/teams/:id/roster`

## Sicurezza e limiti attuali
Password derivate con scrypt e salt casuale; token sessione casuali, nel DB viene salvato solo l'hash; cookie HttpOnly, SameSite=Lax e Secure in produzione; query dati lega limitate alla membership autenticata; query parametrizzate; limiti sui tentativi di login/registrazione e sulla dimensione delle richieste.

Questa è una base di test, NON ancora pronta per una beta pubblica. Mancano verifica email e recupero password, inviti e gestione completa dei ruoli, import di classifica/calendario/risultati, test d'integrazione con database reale, backup e monitoraggio, protezione account avanzata, privacy policy e termini. I numeri di classifica e gli incontri in dashboard sono ancora demo. Non inserire dati personali o credenziali Leghe.it.