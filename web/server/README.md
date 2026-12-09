# FantaHub API - MVP foundation

Backend indipendente dal processo WhatsApp. Avvio: `node web/server/index.js`.

## Configurazione
- PostgreSQL dedicato o database/schema dedicato: imposta `FANTAHUB_DATABASE_URL`.
- `FANTAHUB_PORT` (default 3100).
- `FANTAHUB_APP_ORIGIN` con l'origine esatta del frontend per proteggere le richieste che modificano dati.
- In produzione imposta `NODE_ENV=production` per cookie Secure.
- Esegui una volta `web/server/schema.sql` sul database PostgreSQL.

Non usare la stessa tabella/schema del bot: tutte le tabelle FantaHub sono nello schema PostgreSQL `fantahub`. Per isolamento operativo è preferibile un database dedicato.

## API presenti
- GET /api/health
- POST /api/register {email, displayName, password}
- POST /api/login {email, password}
- POST /api/logout
- GET /api/me
- GET/POST /api/leagues
- GET/POST /api/leagues/:id/teams

Le password sono derivate con scrypt e salt casuale; i token di sessione sono casuali e nel database viene salvato solo il loro hash. I cookie sono HttpOnly e SameSite=Lax; Secure in produzione. Le query delle leghe sono vincolate all'utente autenticato e alla membership.

## Stato e limiti
Questa è una base MVP, non ancora pronta per una beta pubblica. Mancano verifica email/recupero password, inviti e ruoli completi, importazione server-side transazionale, viste reali, test automatizzati, logging/monitoraggio, backup e documenti privacy/termini. Non caricare dati reali finché non è configurato un database dedicato e testato.
