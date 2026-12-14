# FantaHub

FantaHub è una piattaforma indipendente di supporto alle leghe di fantacalcio già esistenti. Non sostituisce Leghe.it e non richiede né conserva le credenziali della piattaforma: i dati vengono inseriti tramite file esportati dall'utente o modifiche manuali autorizzate.

## Funzioni

- Gestione account, sessioni e verifica email.
- Leghe, squadre, ruoli e inviti.
- Import guidato di rose, listone, classifiche, calendari e risultati da XLSX/XLS/CSV.
- Dashboard, rose, mercato, calendario, classifiche, analisi, formazione e strumenti AI basati sui dati disponibili.
- Legends Manager come gioco separato, con dati e progressione virtuali indipendenti dalla lega reale.

## Avvio

Richiede Node.js 22+ e PostgreSQL.

1. Copiare `.env.example` in `.env` e configurare le variabili necessarie.
2. Installare le dipendenze con `npm ci`.
3. Avviare con `npm start`.

Il servizio Render usa `node web/server/index.js` e il controllo di disponibilità `/api/health/ready`.

## Dati e sicurezza

Non inserire segreti nel repository. Usare un database PostgreSQL persistente esterno e fare un backup prima di migrazioni o import massivi. Le registrazioni pubbliche e i pagamenti restano disattivati finché titolare, privacy, termini e configurazione commerciale non sono stati completati e verificati.

## Test

`npm run check:web` esegue i controlli statici del backend e del frontend. Il workflow GitHub Actions esegue inoltre smoke test browser, test workbook e test d'integrazione PostgreSQL.

## Stato

Il branch `release/fantahub-site-only` contiene esclusivamente l'applicazione FantaHub. Il precedente bot WhatsApp è stato messo in pausa e i suoi file runtime e workflow sono esclusi da questo ramo. I branch storici restano conservati per consentire un eventuale recupero futuro.
