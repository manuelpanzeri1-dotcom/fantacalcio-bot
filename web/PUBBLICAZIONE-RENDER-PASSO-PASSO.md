# Pubblicazione FantaHub su Render: procedura guidata

Questa guida riguarda la release verificata nel branch `release/fantahub-site-only-clean` e la PR [#4](https://github.com/manuelpanzeri1-dotcom/fantacalcio-bot/pull/4).

## Stato della release

- Branch di rilascio: `release/fantahub-site-only-clean`.
- Commit verificato: `e584663565a6eb64b73a039fe46f509bdcef612b`.
- CI: superata, inclusi controlli JavaScript, frontend, XLSX/CSV, browser smoke, test PostgreSQL e backup/ripristino su database temporaneo.
- Artifact schermate: `fantahub-current-ui-renders`, generato dalla run [49361852434](https://github.com/manuelpanzeri1-dotcom/fantacalcio-bot/actions/runs/49361852434).
- La PR #4 verso `main` resta aperta. Per pubblicare questa release non serve fare merge su `main`: Render può essere collegato direttamente al branch di rilascio.
- Il vecchio branch `feature/fantafulcho-web-v1` è molto divergente dalla release attuale (643 commit indietro e 40 avanti nel confronto effettuato). Non selezionarlo per questo rilascio.
- Il bot WhatsApp è escluso dal branch di rilascio; i branch e la cronologia storici non vengono cancellati.

La CI usa API simulate e un database temporaneo: non certifica ancora l'istanza Render, le credenziali reali, il mittente email o l'importazione di un export reale della lega.

## 1. Mettere in sicurezza il servizio Render

1. Apri [Render Dashboard](https://dashboard.render.com/) e seleziona il Web Service FantaHub già esistente.
2. In **Settings → Build & Deploy**, controlla il branch attualmente collegato.
3. Imposta **Auto-Deploy = No** e salva. Non avviare ancora il deploy.
4. Non creare un nuovo servizio o un nuovo database e non cancellare il servizio esistente.
5. Non fare merge della PR #4 durante questa procedura: il branch di rilascio verrà collegato direttamente a Render.

## 2. Collegare la release corretta

Nel servizio FantaHub, in **Settings → Build & Deploy**, imposta:

| Campo | Valore |
|---|---|
| Branch | `release/fantahub-site-only-clean` |
| Root Directory | vuoto |
| Runtime | Node |
| Build Command | `npm ci` |
| Start Command | `node web/server/index.js` |
| Health Check Path | `/api/health/ready` |

Il progetto richiede Node.js 22 o superiore. Se Render mostra un campo Node version, usa Node 22 LTS o una versione successiva supportata.

Salva le modifiche, ma lascia **Auto-Deploy = No**. Non premere ancora Manual Deploy.

## 3. Variabili d'ambiente

In **Environment** verifica i nomi e i valori già configurati. Non inviare chiavi o valori segreti in chat e non inserirli in GitHub.

| Variabile | Impostazione |
|---|---|
| `NODE_ENV` | `production` |
| `FANTAHUB_DATABASE_URL` | URL PostgreSQL del progetto/branch Neon di produzione già usato |
| `PGSSL` | `require` |
| `FANTAHUB_APP_ORIGIN` | URL HTTPS esatto del servizio Render, senza slash finale |
| `FANTAHUB_FREE_LAUNCH` | `true` per la promozione gratuita di lancio di 12 mesi |
| `FANTAHUB_PRO_ENABLED` | `false` |
| `FANTAHUB_LEGAL_PUBLISHED` | `false` finché termini, privacy e dati del titolare non sono pubblicati e verificati |
| `FANTAHUB_LEGAL_NAME` | Nome effettivo del titolare, dopo verifica |
| `FANTAHUB_LEGAL_ADDRESS` | Indirizzo effettivo del titolare, dopo verifica |
| `FANTAHUB_PRIVACY_EMAIL` | Email di contatto privacy realmente presidiata |
| `FANTAHUB_TERMS_URL` | URL pubblico dei termini |
| `FANTAHUB_PRIVACY_URL` | URL pubblico dell'informativa privacy |
| `FANTAHUB_ADMIN_EMAILS` | Email esatta dell'account amministratore |
| `FANTAHUB_AI_GLOBAL_DAILY_LIMIT` | Limite globale giornaliero AI approvato |
| `OPENAI_API_KEY` | Chiave API, se AI Coach deve essere attivo |
| `OPENAI_MODEL` | Modello API disponibile nell'account |
| `MAILJET_API_KEY` | Chiave API Mailjet |
| `MAILJET_SECRET_KEY` | Secret Mailjet |
| `MAILJET_FROM_EMAIL` | Mittente verificato in Mailjet |
| `FANTAHUB_EMAIL_FROM` | Mittente coerente con quello verificato |

`RESEND_API_KEY` è facoltativa se Mailjet è configurato correttamente. Non servono chiavi Stripe: Pro e checkout devono restare disattivati.

**Database:** prima del deploy crea un backup manuale dal pannello Neon e conserva il backup fuori dal database di produzione. Verifica che `FANTAHUB_DATABASE_URL` punti allo stesso progetto e branch Neon già usati dal servizio funzionante. Non sostituire l'URL con un database nuovo, non cancellare il branch Neon e non lanciare reset/drop.

## 4. Controlli prima del deploy

- [ ] Backup Neon completato e database/branch di produzione confermato.
- [ ] Render collegato a `release/fantahub-site-only-clean`.
- [ ] Auto-Deploy impostato su No.
- [ ] Start Command: `node web/server/index.js`.
- [ ] Health Check Path: `/api/health/ready`.
- [ ] `FANTAHUB_DATABASE_URL` punta al database corretto.
- [ ] `PGSSL=require`.
- [ ] `FANTAHUB_APP_ORIGIN` coincide con l'URL pubblico.
- [ ] Mittente Mailjet verificato.
- [ ] Email admin corretta.
- [ ] Pro e checkout disattivati.
- [ ] Documenti legali e dati del titolare verificati prima di aprire le registrazioni.

## 5. Pubblicare la release

Solo dopo aver completato i controlli:

1. In Render apri **Manual Deploy**.
2. Seleziona **Deploy latest commit**. Controlla che il commit sia `e584663565a6eb64b73a039fe46f509bdcef612b` o un commit successivo del medesimo branch.
3. Apri **Logs** e attendi il completamento senza errori.
4. Apri `https://TUO-SERVIZIO.onrender.com/api/health/ready`.
5. Il risultato atteso è un JSON con `ok: true`, servizio `fantahub-api` e database `connected`.
6. Se health check o log falliscono, non aprire il servizio al pubblico: usa **Events → deploy precedente → Rollback** e conserva i log.

## 6. Collaudo dopo il deploy

1. Apri la home in una finestra anonima e controlla che non ci siano errori JavaScript.
2. Accedi con l'email amministratore e verifica il riconoscimento del profilo admin.
3. Verifica creazione/invito alla lega e selezione della squadra.
4. Prima di importare dati veri, usa un export di prova: controlla anteprima, ruoli P/D/C/A, prezzi interi, prestiti e numero di righe.
5. Confronta manualmente l'import con Leghe.it. Non esiste una sincronizzazione automatica ufficiale.
6. Verifica dashboard, rose, classifica, calendario, mercato e Legends con i dati reali.
7. Testa email di verifica e recupero password su una casella reale.
8. Se un controllo fallisce, ferma il rollout e fai rollback. Non tentare di correggere errori applicativi cancellando o resettando dati Neon.

## 7. Apertura pubblica

- `FANTAHUB_FREE_LAUNCH=true` abilita la promozione gratuita di lancio per i nuovi account.
- Le registrazioni pubbliche restano bloccate finché `FANTAHUB_LEGAL_PUBLISHED=false`. Imposta `true` soltanto dopo aver pubblicato e verificato termini, privacy, titolare, indirizzo e contatto.
- Non attivare Stripe, Pro o checkout in questa release.
- Non considerare concluso il lancio finché non sono stati verificati import reali, email reali, mobile e backup/restore del database effettivo.

## 8. Render delle schermate aggiornate

La run [FantaHub Web Check #49361852434](https://github.com/manuelpanzeri1-dotcom/fantacalcio-bot/actions/runs/49361852434) ha caricato l'artefatto `fantahub-current-ui-renders`. Apri la run e scarica l'artefatto dalla sezione **Artifacts**.

Le schermate sono generate dal frontend di questo branch con API simulate: mostrano la UI e i relativi stati, non i dati reali di Neon e non il sito live su Render. L'artefatto è conservato fino al 28 dicembre 2026.
