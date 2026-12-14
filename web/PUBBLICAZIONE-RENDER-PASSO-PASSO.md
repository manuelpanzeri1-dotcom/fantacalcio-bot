# Pubblicazione FantaHub su Render: procedura guidata

Questa guida riguarda il rilascio del branch `release/fantahub-site-only` dopo il merge della PR #3. Il merge aggiorna il codice su GitHub; **non eseguire un deploy automatico o manuale finché non hai completato i controlli qui sotto**.

## 0. Cosa è pronto e cosa no

- Il branch release contiene il backend FantaHub, il frontend principale, il modulo Legends separato e la configurazione Render.
- Il bot WhatsApp è escluso da questo branch. La cronologia e i branch storici restano su GitHub per un eventuale recupero.
- La suite CI verifica sintassi, frontend, workbook XLSX/CSV, browser smoke, API PostgreSQL e backup/restore su un database temporaneo.
- Il prototipo statico in `web/prototype/` contiene dati dimostrativi e **non è la pagina di produzione**.
- Prima di aprire le registrazioni servono verifica del mittente email, backup reale Neon, collaudo con export autentico Leghe.it e documenti legali pubblicati.
- I pagamenti restano disattivati. Non aggiungere chiavi Stripe live né abilitare Pro in questa prima pubblicazione.

## 1. Mettere in sicurezza il rilascio

1. Apri GitHub e vai alla PR [#3](https://github.com/manuelpanzeri1-dotcom/fantacalcio-bot/pull/3).
2. Non premere Merge finché Render non è configurato per non pubblicare automaticamente.
3. Apri [Render Dashboard](https://dashboard.render.com/), seleziona il Web Service FantaHub che vuoi usare per la produzione.
4. In **Settings → Build & Deploy**, controlla il branch collegato e disattiva **Auto-Deploy** (impostazione **No**). Salva.
5. Torna su GitHub e unisci la PR #3 con metodo **Squash and merge** o **Merge pull request**. Non eliminare i branch storici.
6. Dopo il merge, verifica che il branch predefinito `main` contenga FantaHub e che il bot non sia nell'albero del branch principale.
7. In Render lascia Auto-Deploy su **No** fino al termine dei controlli. Non usare ancora **Manual Deploy**.

## 2. Controllare il servizio Render

Nel servizio Web FantaHub, in **Settings → Build & Deploy**, imposta:

| Campo | Valore |
|---|---|
| Branch | `main` |
| Root Directory | vuoto |
| Runtime | Node |
| Build Command | `npm ci` |
| Start Command | `node web/server/index.js` |
| Health Check Path | `/api/health/ready` |

Il progetto richiede Node.js 22 o superiore. Se Render mostra un campo Node version, usa Node 22 LTS o una versione successiva supportata.

**Non creare un nuovo database Render.** FantaHub deve continuare a usare il database PostgreSQL esterno Neon già esistente.

## 3. Verificare le variabili d'ambiente

In **Environment** controlla che siano presenti. Non inviare mai i valori segreti in chat e non inserirli in GitHub.

| Variabile | Impostazione |
|---|---|
| `NODE_ENV` | `production` |
| `FANTAHUB_DATABASE_URL` | URL PostgreSQL del progetto Neon di produzione già usato |
| `PGSSL` | `require` |
| `FANTAHUB_APP_ORIGIN` | URL HTTPS esatto del servizio Render, senza slash finale |
| `FANTAHUB_FREE_LAUNCH` | `true` per la promozione di lancio di 12 mesi |
| `FANTAHUB_PRO_ENABLED` | `false` |
| `FANTAHUB_LEGAL_PUBLISHED` | `false` finché termini, privacy e dati del titolare non sono pubblicati e verificati |
| `FANTAHUB_LEGAL_NAME` | Nome del titolare effettivo, dopo verifica |
| `FANTAHUB_LEGAL_ADDRESS` | Indirizzo del titolare, dopo verifica |
| `FANTAHUB_PRIVACY_EMAIL` | Email di contatto privacy realmente presidiata |
| `FANTAHUB_TERMS_URL` | URL pubblico dei termini |
| `FANTAHUB_PRIVACY_URL` | URL pubblico dell'informativa privacy |
| `FANTAHUB_ADMIN_EMAILS` | Email esatta dell'account amministratore |
| `FANTAHUB_AI_GLOBAL_DAILY_LIMIT` | Limite globale giornaliero AI approvato |
| `OPENAI_API_KEY` | Chiave API OpenAI, se vuoi attivare AI Coach |
| `OPENAI_MODEL` | Modello API disponibile nel tuo account |
| `MAILJET_API_KEY` | Chiave API Mailjet |
| `MAILJET_SECRET_KEY` | Secret Mailjet |
| `MAILJET_FROM_EMAIL` | Indirizzo mittente verificato in Mailjet |
| `FANTAHUB_EMAIL_FROM` | Mittente di fallback, coerente con il mittente verificato |

`RESEND_API_KEY` è facoltativa se Mailjet è configurato correttamente. Le chiavi Stripe non servono per il lancio gratuito e il checkout deve restare disabilitato.

**Attenzione al database:** confronta il nome del progetto/branch Neon con quello già usato dal servizio funzionante. Non sostituire la stringa con un nuovo database, non cancellare il branch Neon e non lanciare reset o drop. Prima di procedere crea un backup manuale dal pannello Neon e conserva il backup fuori dal database di produzione.

## 4. Controlli prima del primo deploy

- [ ] Neon: backup completato e database/branch di produzione confermato.
- [ ] Render: Auto-Deploy è No.
- [ ] Render: Start Command è `node web/server/index.js`.
- [ ] Render: `FANTAHUB_DATABASE_URL` punta al database corretto.
- [ ] Render: `PGSSL=require`.
- [ ] Render: `FANTAHUB_APP_ORIGIN` coincide esattamente con l'URL pubblico.
- [ ] Mailjet: il mittente è verificato e le chiavi sono corrette.
- [ ] Admin: email corretta in `FANTAHUB_ADMIN_EMAILS`.
- [ ] Pagamenti: Pro disattivato, checkout non configurato per incassi live.
- [ ] Legale: se privacy/termini non sono pronti, `FANTAHUB_LEGAL_PUBLISHED=false` resta così e le registrazioni pubbliche restano chiuse.

## 5. Eseguire la pubblicazione

Solo dopo aver completato i controlli:

1. In Render apri **Manual Deploy**.
2. Seleziona **Deploy latest commit** del branch `main`.
3. Apri **Logs** e attendi che il deploy termini senza errori.
4. Apri `https://TUO-SERVIZIO.onrender.com/api/health/ready`.
5. Il risultato atteso è un JSON con `ok: true`, servizio `fantahub-api` e database `connected`. Se il controllo non passa, non aprire il servizio al pubblico: leggi i log e fai rollback al deploy precedente.
6. Apri la home in una finestra anonima e verifica che la pagina si carichi senza errori JavaScript.

## 6. Collaudo dopo il deploy

1. Accedi con l'email amministratore configurata.
2. Verifica che il profilo admin sia riconosciuto correttamente.
3. Verifica invito/creazione lega e selezione squadra.
4. Prima di importare dati veri, usa un export di prova e controlla anteprima, ruoli P/D/C/A, prezzi interi, prestiti e numero di righe.
5. Confronta manualmente i risultati dell'import con Leghe.it. Non esiste una sincronizzazione automatica ufficiale.
6. Verifica dashboard, rose, classifica, calendario, mercato e Legends con i dati realmente presenti.
7. Testa email di verifica e recupero password su una casella reale.
8. Se un controllo fallisce, ferma il rollout e torna al deploy precedente da **Events → deploy precedente → Rollback**. Non modificare o cancellare dati Neon per tentare di correggere un errore applicativo.

## 7. Apertura pubblica e pagamenti: non confondere i due passaggi

- Per la promozione gratuita di 12 mesi, `FANTAHUB_FREE_LAUNCH=true` deve essere attivo quando vengono creati i nuovi account.
- Le registrazioni pubbliche restano bloccate finché `FANTAHUB_LEGAL_PUBLISHED=false`. Impostare `true` soltanto dopo aver pubblicato e verificato termini, privacy, titolare, indirizzo e contatto.
- Non attivare Stripe o Pro in questo rilascio. La parte commerciale richiede una verifica separata di titolarità, requisiti fiscali, prezzi, webhook, rimborsi e condizioni.
- Non dichiarare concluso il lancio finché non sono stati testati import reali, email reali, mobile e backup/restore del database effettivo.

## 8. Se qualcosa va storto

1. Non cancellare il database e non cambiare le credenziali Neon alla cieca.
2. In Render usa il rollback al deploy precedente.
3. Conserva i log dell'errore e il commit SHA del deploy.
4. Se il database segnala schema o migrazioni mancanti, fermati: prima va analizzato il log e verificata la compatibilità dello schema, senza reset.


## 9. Ottenere le schermate aggiornate del frontend

Il workflow GitHub Actions include ora la cattura di quattro schermate del frontend reale usando il browser Chromium e API simulate, senza dati personali o dati della produzione:
- desktop ospite;
- mobile ospite;
- desktop autenticato senza lega collegata;
- mobile autenticato.

Per generare l'anteprima:
1. Apri [GitHub Actions](https://github.com/manuelpanzeri1-dotcom/fantacalcio-bot/actions/workflows/fintahub-web-check.yml).
2. Seleziona **FantaHub Web Check**.
3. Premi **Run workflow** e scegli il branch `release/fantahub-site-only`.
4. Attendi che il job termini con successo.
5. Scarica l'artefatto **fantahub-current-ui-renders** dalla sezione Artifacts della run.

Queste immagini rappresentano il codice del branch con risposte API simulate: mostrano la UI e i suoi stati, non i dati reali di Neon né il sito già pubblicato su Render. Il collaudo visivo live va eseguito separatamente dopo il deploy di preview.
