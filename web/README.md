# FantaHub Web 2.0

FantaHub è un centro multi-lega per analisi, gestione, statistiche e strategia del fantacalcio. **Leghe Fantacalcio resta la piattaforma ufficiale in cui si gioca la lega**: FantaHub non la sostituisce e non chiede né conserva la password Leghe.it.

Il bot WhatsApp è un progetto separato e non viene modificato da questa applicazione.

## Prodotto

### FantaHub
- Account con verifica email, recupero password, sessioni e ruoli per lega.
- Più leghe e più squadre per account, inviti e permessi proprietario/amministratore/membro.
- Import guidato XLSX/XLS/CSV con anteprima, controlli, conferma atomica e audit. Supporta rose, listone, classifica, calendario e risultati quando presenti nel file. Per le rose Leghe, la mappatura colori testata è giallo=P, verde=D, blu=C e rosso=A.
- Rose con ruoli ufficiali P/D/C/A, club, prezzo d'acquisto e storico dei movimenti.
- Classifica, calendario, risultati, forma, attacco/difesa e confronti basati sui dati importati.
- Mercato con acquisti, scambi, svincoli, crediti e plusvalenze. Le operazioni sono registrate nello storico e il simulatore di scambi non modifica le rose.
- Formazione consigliata con nomi presenti nella rosa, ruoli, alternative e motivazioni basate sui dati disponibili.
- FantaRadar, scouting avversari e report dettagliati.
- Coach AI contestuale alla lega selezionata, con limiti per account e globali. L'AI non deve inventare ruoli, prezzi, statistiche, infortuni o titolarità.
- Controlli notizie/indisponibilità basati su fonti esterne, con indicazione della provenienza e della freschezza. Non sono un feed ufficiale né una garanzia di aggiornamento live.

### Legends Manager
Legends è un gioco manageriale multiplayer separato dal fantacalcio reale e non richiede una lega Leghe.it:
- club virtuale, rosa di calciatori fittizi, mercato, monete e progressione;
- allenamento, tattiche, staff, strutture e gestione economica;
- scouting progressivo e accademia giovani;
- infortuni e riabilitazione riferiti esclusivamente ai personaggi virtuali;
- partite condivise, divisioni, promozioni/retrocessioni, coppe, Supercoppa e Torneo Estivo;
- archivio carriera e Albo d'Oro globale.

Monete, giocatori, risultati e premi Legends sono elementi simulati e non hanno valore monetario reale.

## Dati, fonti e limiti

- Non esiste un'integrazione automatica autorizzata con Leghe Fantacalcio. I dati si aggiornano tramite file esportati dall'amministratore o modifiche manuali.
- Non inserire credenziali Leghe.it o chiavi segrete nel repository o nelle chat.
- Ogni dato importato deve mantenere provenienza e data di aggiornamento; non presentare stime o simulazioni come dati reali.
- I file devono essere esportati da una lega che l'utente è autorizzato a gestire.
- I test sintetici del parser non sostituiscono il collaudo con esportazioni autentiche Leghe.it.

## Interfaccia e sicurezza

- Interfaccia FantaHub 2.0 responsive, ottimizzata per telefono e desktop, identità arancione e temi chiaro/scuro.
- I dati sono separati per lega e ogni lettura richiede un account membro autorizzato.
- Le operazioni amministrative sono protette lato server.
- Password protette con hash scrypt; cookie di sessione HttpOnly, SameSite e Secure in produzione; controlli CSRF/origin, rate limiting, audit e revoca delle sessioni.
- Le registrazioni pubbliche restano bloccate finché i documenti legali non sono pubblicati e il flag `FANTAHUB_LEGAL_PUBLISHED=true` non è attivato. L'email amministratore configurata può creare l'account iniziale.
- Le bozze in `web/legal/` sono modelli da completare e far verificare: non sono informative o termini pronti per la pubblicazione.

## Piani e rollout

- **Free:** funzioni base sempre disponibili.
- **Premium Individuale:** strumenti personali avanzati e Coach AI.
- **Premium Lega:** funzioni condivise e strumenti avanzati a livello di lega.
- **Pro:** pacchetto completo previsto per una fase successiva. Rimane nascosto/non acquistabile finché `FANTAHUB_PRO_ENABLED=true` non viene attivato.

Durante il lancio, `FANTAHUB_FREE_LAUNCH=true` concede le funzioni avanzate per 12 mesi agli account creati nel periodo promozionale. Non vengono creati addebiti automatici alla scadenza. I codici regalo concedono Premium Individuale e non sbloccano Pro.

Stripe è integrato tecnicamente ma il checkout resta bloccato durante il lancio gratuito e finché non sono completati titolare, documenti legali, provider e onboarding commerciale. Non attivare pagamenti senza un titolare idoneo e una verifica legale/fiscale.

## Configurazione

Il blueprint Render è in `render.yaml`:
- servizio web gratuito con `node web/server/index.js`;
- `/api/health/ready` come health check;
- PostgreSQL esterno tramite `FANTAHUB_DATABASE_URL`;
- `PGSSL=require`;
- lancio gratuito attivo, Pro e registrazioni pubbliche disattivati per impostazione iniziale.

Variabili richieste/configurate in Render:
- `FANTAHUB_DATABASE_URL`, `FANTAHUB_APP_ORIGIN`, `FANTAHUB_ADMIN_EMAILS`;
- `FANTAHUB_FREE_LAUNCH`, `FANTAHUB_PRO_ENABLED`, `FANTAHUB_LEGAL_PUBLISHED`;
- `FANTAHUB_LEGAL_NAME`, `FANTAHUB_LEGAL_ADDRESS`, `FANTAHUB_PRIVACY_EMAIL`, `FANTAHUB_TERMS_URL`, `FANTAHUB_PRIVACY_URL`;
- `FANTAHUB_EMAIL_FROM`, `MAILJET_API_KEY`, `MAILJET_SECRET_KEY`, `MAILJET_FROM_EMAIL`;
- `OPENAI_API_KEY`, `OPENAI_MODEL`, `FANTAHUB_AI_GLOBAL_DAILY_LIMIT`;
- `NODE_ENV=production`, `PGSSL=require`.

Il blueprint usa `sync:false` per i segreti: inserire i valori nella dashboard Render, mai nei file Git.

### Database

**Non usare Render Free Postgres per i dati reali**: scade dopo 30 giorni e non offre backup. La guida [DATABASE-HOSTING.md](./DATABASE-HOSTING.md) descrive un PostgreSQL esterno, con Neon Free come possibile opzione iniziale, i suoi limiti e una procedura di migrazione non distruttiva.

Render Free Web può spegnersi dopo 15 minuti di inattività e richiedere circa un minuto per riattivarsi. Per il piano di hosting gratuito non è configurato un cron job affidabile: l'automazione temporizzata delle giornate Legends resta un punto da completare con uno scheduler esterno autenticato.

## Ambiente preview isolato

Il blueprint dedicato è `render.preview.yaml` e la procedura completa è in [PREVIEW-SETUP.md](./PREVIEW-SETUP.md). Crea il servizio `fantahub-preview` sul branch `rebuild/fantahub-visual-finish`, con deploy automatico disattivato. Richiede un database Neon separato e l'URL pubblico assegnato da Render. Non riutilizzare mai il database o i segreti di produzione. Registrazioni pubbliche e pagamenti restano disabilitati.

## Avvio locale

1. Crea un database PostgreSQL dedicato.
2. Configura le variabili da `.env.example`.
3. Applica `web/server/schema.sql` oppure avvia il server, che esegue le migrazioni previste.
4. Avvia `node web/server/index.js`.
5. Apri la porta configurata da `PORT` (default 3100).

## Verifiche automatiche

Il workflow GitHub Actions **FantaHub Web Check** verifica:
- sintassi backend e frontend, collegamento degli asset e smoke test Playwright/Chromium su desktop, cambio tema, modale account, legal gate e viewport mobile;
- parser XLSX isolato e correzioni specifiche limitate alla lega Fantafulcho;
- autenticazione, CSRF, isolamento tra account, verifica email e recupero password;
- import atomico, mercato, plusvalenze, report, Coach AI e limiti Premium;
- Legends multiplayer, calendario con divisioni pari/dispari, coppe, Supercoppa, Torneo Estivo, promozioni/retrocessioni, Albo d'Oro e carriera su più stagioni;
- stipendi staff, insolvenza e gestione degli infortuni;
- blocco registrazioni pubbliche prima della pubblicazione legale;
- backup PostgreSQL 16, ripristino in database vuoto e confronto dei conteggi principali.

Il test backup/restore in CI non equivale a una prova sul database reale di produzione.

## Blocchi prima del rilascio definitivo

Non pubblicare finché non sono verificati:
1. import con file autentici e rappresentativi esportati da Leghe.it;
2. preview collegata a database separato e collaudo browser su Android e desktop;
3. finestre calendario, recuperi e scheduler autenticato per simulare le giornate quando tutti sono offline;
4. bilanciamento Legends su più stagioni e con più configurazioni di manager;
5. consegna reale delle email di verifica e recupero su caselle esterne;
6. titolare, privacy, termini, regole minori e configurazione legale/fiscale;
7. provider effettivo di `FANTAHUB_DATABASE_URL`, backup/restore sul database reale e rollback.

**Il deploy di produzione non è stato eseguito.** Il branch di sviluppo è separato dal bot WhatsApp e dal sito esistente. Seguire [DEPLOYMENT_CHECKLIST.md](./DEPLOYMENT_CHECKLIST.md) solo dopo il superamento dei blocchi sopra.
