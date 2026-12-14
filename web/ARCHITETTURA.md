# FantaHub Web 2.0 - architettura effettiva

Questo documento descrive il codice presente nel branch `rebuild/fantahub-2-real-product`. La specifica funzionale e i blocchi di rilascio sono in [PRODUCT-SPEC-2.0.md](./PRODUCT-SPEC-2.0.md).

## Componenti

- **Frontend:** `web/index.html`, `web/command-center.js`, `web/command-center.css`, `web/fantahub-2.css`, `web/fantahub-theme.js`.
- **Backend:** server Node.js HTTP in `web/server/index.js`, API JSON e sessioni server-side.
- **Database:** PostgreSQL, schema applicativo `fantahub`, schema base in `web/server/schema.sql` e migrazioni idempotenti eseguite dal server.
- **Deploy:** blueprint Render in `render.yaml`, servizio web separato dal bot WhatsApp.
- **Test:** `web/server/integration.test.mjs`, `web/scripts/check-frontend.mjs` e workflow `.github/workflows/fintahub-web-check.yml`.

## Separazione del prodotto

FantaHub è un centro multi-lega per analisi e gestione. Leghe Fantacalcio resta la piattaforma ufficiale di gioco. Non viene richiesta o memorizzata la password Leghe.it e non esiste un'API automatica autorizzata: gli aggiornamenti reali arrivano dagli export caricati dagli amministratori o dalle modifiche manuali.

Legends Manager è invece un mondo manageriale multiplayer autonomo, con club, calciatori, monete, mercato, partite e competizioni virtuali. Non usa le rose reali della lega come roster di gioco.

## Isolamento e autorizzazioni

- Gli account sono identificati da email normalizzata e password con hash scrypt.
- Le sessioni sono conservate lato server e distribuite tramite cookie HttpOnly, SameSite e Secure in produzione.
- Le query sulle leghe verificano l'appartenenza e il ruolo lato server. Nascondere una pagina nel frontend non costituisce autorizzazione.
- Le operazioni proprietario/amministratore sono verificate sul backend.
- CSRF/origin checks, rate limiting, audit delle modifiche, revoca sessioni e cancellazione account sono coperti dalla suite.
- La registrazione pubblica resta bloccata finché `FANTAHUB_LEGAL_PUBLISHED=true` e i campi legali obbligatori non sono configurati. L'email amministratore configurata può creare l'account iniziale per il setup.

## Dati principali

Lo schema base include account, token, sessioni, leghe, membri, squadre, rose, movimenti, giornate, partite, snapshot classifica, importazioni, disponibilità giocatori, catalogo, transazioni, inviti, abbonamenti, eventi billing e contatori AI.

Le migrazioni runtime aggiungono tabelle per:
- codici regalo e riscatti Premium;
- profili e progressi Legends;
- mondo Legends: club, giocatori, partite, azioni, calendario, stagioni, campioni, coppe, Supercoppa, Torneo Estivo, sfide, staff e scouting.

Le tabelle sono create/migrate in modo idempotente. Non eseguire `DROP SCHEMA` o reset sul database reale.

## Importazione e provenienza

1. L'amministratore seleziona la lega e il tipo di import.
2. Il parser legge XLSX/XLS/CSV, riconosce fogli e intestazioni e mostra un'anteprima.
3. Il backend valida i dati e applica l'import in transazione; in caso di errore non lascia dati parziali.
4. Le modifiche che cambiano rose o mercato generano audit e storico.
5. Le correzioni specifiche Fantafulcho sono limitate alla lega omonima e non alterano gli import di altre leghe.

I test sintetici verificano il parser e l'isolamento delle correzioni; manca ancora il collaudo con export autentici Leghe.it rappresentativi.

## AI e fonti esterne

- Coach AI usa il contesto della sola lega selezionata e applica limiti per account e globali.
- Il prompt vieta di inventare ruoli, prezzi, statistiche, indisponibilità e titolarità.
- Il controllo news usa Google News RSS e conserva fonte/data; non è una garanzia di feed ufficiale o aggiornamento live.
- I limiti di richiesta e i costi vanno monitorati prima di aumentare l'utilizzo.

## Legends Manager

Il mondo Legends è condiviso per divisione e stagione:
- calendario round-robin con ritorno casa/trasferta e avversari virtuali quando una divisione è dispari o non ha un manager disponibile;
- risultati condivisi e persistenti per i due club coinvolti;
- promozioni/retrocessioni e campioni determinati dalla classifica completa della stagione;
- Coppa Legends, Coppa Primavera, Supercoppa e Torneo Estivo;
- staff, stipendi, scouting, sviluppo giovani, infortuni e riabilitazione;
- archivio carriera e Albo d'Oro globale.

Le azioni di competizione condivise sono serializzate con lock PostgreSQL per evitare doppie assegnazioni concorrenti. I test coprono divisioni con due, tre e quattro manager e progressione su due stagioni.

**Limite attuale:** non è ancora configurato uno scheduler esterno per scadenze, recuperi e simulazione temporizzata quando tutti i manager sono offline. Render Free può spegnersi e non offre cron job.

## Piani

- Free: funzioni base.
- Premium Individuale e Premium Lega: piani iniziali con capacità effettivamente implementate.
- Pro: pacchetto completo previsto per una fase successiva; `FANTAHUB_PRO_ENABLED=false` di default.
- `FANTAHUB_FREE_LAUNCH=true`: accesso avanzato gratuito per 12 mesi ai nuovi account creati durante la promozione.
- `FANTAHUB_LEGAL_PUBLISHED=false`: blocca le registrazioni pubbliche.
- Checkout resta disabilitato finché non terminano promozione gratuita, dati legali e configurazione del provider.

## Hosting e rilascio

- Render Free Web è usato come host applicativo iniziale, con cold start dopo inattività.
- Non usare Render Free Postgres: scade dopo 30 giorni e non offre backup.
- Il database deve essere PostgreSQL esterno persistente; la guida [DATABASE-HOSTING.md](./DATABASE-HOSTING.md) descrive Neon Free e la migrazione non distruttiva.
- Il blueprint usa `PGSSL=require` e `/api/health/ready`.
- La CI esegue test PostgreSQL, backup custom e restore in un database vuoto. Questo non sostituisce un backup/restore sul database effettivo di produzione.

## Verifiche ancora necessarie

- import con file reali Leghe.it;
- preview separata e collaudo visuale/interattivo su Android e desktop;
- scheduler esterno autenticato per finestre e recuperi Legends;
- consegna reale delle email di verifica/recupero;
- titolare, privacy, termini e pubblicazione legale;
- provider effettivo del database, backup/restore e rollback di produzione.

Il deploy definitivo non è stato eseguito. Il bot WhatsApp, il sito esistente e il database di produzione non sono stati modificati da questo branch.
