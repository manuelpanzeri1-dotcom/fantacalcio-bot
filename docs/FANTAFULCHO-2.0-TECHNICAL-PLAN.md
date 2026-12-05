# Fantafulcho 2.0 — Piano tecnico

## Decisioni approvate

- Competizione: 10 squadre, turno preliminare, quarti, semifinali e finale.
- Gazzetta del Fulcho: generazione automatica dopo la chiusura effettiva di ogni giornata; comando manuale disponibile.
- AI: massimo 20 richieste per persona per giorno, conteggio persistente su PostgreSQL.
- Filosofia: gratuita, nessuna carta richiesta, AI solo su richiesta, nessun invio a gruppi non autorizzati.

## Stato di partenza verificato

Branch di partenza: `feature/fantafulcho-v1`.

Il progetto attuale usa Node.js in modalità ES modules, Baileys, PostgreSQL tramite `pg`, e concentra la logica WhatsApp e gran parte delle funzioni in `index.js`. Sono già presenti autenticazione WhatsApp persistita in `whatsapp_auth`, allowlist del gruppo in `bot_authorized_group`, dati campionato/rose, profili e progressione Legends, report personali e riepiloghi di giornata.

Il file `package.json` attuale dichiara solo lo script `start` e non dichiara ancora framework di test o librerie AI. Nella radice del branch di partenza non risulta presente il workflow `.github/workflows/fantafulcho-deploy.yml` citato in alcune istruzioni precedenti: prima di qualsiasi deploy occorre identificare il workflow effettivamente disponibile, senza crearne o avviarne uno alla cieca.

Non è stato eseguito un test runtime o un deploy durante la preparazione di questo documento. La lettura statica del codice evidenzia inoltre che il bot, al momento, ignora i messaggi privati in ingresso; i DM sono usati per inviare i report personali. L'eventuale assistente AI in privato richiederà quindi un'estensione esplicita e controllata del routing.

## Regole di compatibilità e sicurezza

1. Non cancellare, ricreare o svuotare il database esistente.
2. Non modificare o eliminare `DATABASE_URL`, `OWNER_JID` o le credenziali WhatsApp.
3. Non alterare `whatsapp_auth`, `bot_authorized_group` o gli identificativi delle squadre già importate.
4. Le nuove tabelle vanno create con migrazioni additive, idempotenti e versionate.
5. Ogni invio in un gruppo deve passare dal controllo del gruppo autorizzato. I messaggi privati sono ammessi solo per risposte dirette richieste e report già previsti.
6. Ogni automazione deve avere una chiave univoca di idempotenza nel database, per impedire duplicati dopo riavvii o riconnessioni.
7. Le richieste AI non devono essere eseguite su ogni messaggio: solo su comando esplicito o richiesta chiaramente riconosciuta.
8. Le funzioni devono dichiarare quando un dato è assente o parziale. Nessun risultato, quotazione, infortunio o statistica deve essere inventato.
9. Nessun deploy o build automatico durante la preparazione; eseguire il deploy solo dopo test e approvazione esplicita.

## Architettura obiettivo

Separare gradualmente il monolite, senza riscrivere tutto in un solo passaggio:

- `src/bot/start.js`: avvio Baileys, connessione, riconnessione e lifecycle.
- `src/bot/router.js`: parsing messaggi, allowlist, autorizzazioni e dispatch comandi.
- `src/bot/safe-send.js`: invio controllato e gestione errori.
- `src/commands/`: comandi campionato, statistiche, Legends, coppa, giornale, AI, mercato e intrattenimento.
- `src/services/`: logica applicativa indipendente da WhatsApp.
- `src/db/pool.js`: pool PostgreSQL.
- `src/db/migrations/`: migrazioni additive versionate.
- `src/jobs/`: elaborazione giornate, Gazzetta e riepiloghi.
- `src/config/limits.js`: limiti e configurazione non segreta.

La migrazione da `index.js` dovrà essere progressiva: prima estrarre funzioni esistenti senza cambiarne la logica, poi aggiungere funzionalità nuove. Mantenere `index.js` come entry point compatibile finché il nuovo avvio non è verificato.

## Moduli e specifiche funzionali

### A. Campionato e statistiche

Estendere i dati già presenti in `seasons`, `teams`, `matchdays` e `matches`. Comandi pianificati:

- `!record`: record stagionali e storici, solo su dati disponibili.
- `!andamento [squadra]`: punti e posizione giornata per giornata; richiede snapshot classifica affidabili.
- `!casa` e `!trasferta`: classifiche separate.
- `!scontri Squadra1 vs Squadra2`: storico degli scontri diretti.
- `!previsioni`: proiezioni matematiche esplicitamente indicate come stime, non risultati certi.
- `!giornata numero`: dettaglio di una giornata.

Prima di implementare l'andamento, verificare quando e come vengono salvati gli snapshot di classifica. Non dedurre posizioni mancanti.

### B. Coppa Fantafulcho

Con 10 squadre: turno preliminare con 4 squadre (2 partite), 6 squadre qualificate direttamente ai quarti; 8 squadre ai quarti, 4 in semifinale, 2 in finale. La formula deve essere approvata dall'amministratore prima della prima edizione. Il sorteggio deve essere riproducibile e salvato, con eventuali teste di serie configurabili.

Tabelle additive proposte:

- `competitions`: stagione, nome, tipo, stato e configurazione.
- `competition_entries`: squadre partecipanti e stato di qualificazione.
- `competition_rounds`: fase, ordine e stato.
- `competition_matches`: accoppiamenti, punteggi, vincitore e collegamento opzionale ai matchday.
- `competition_events`: sorteggi, qualificazioni e modifiche amministrative.

Vincoli: una sola iscrizione per squadra e competizione; una sola partita per slot/accoppiamento; risultati modificabili solo da amministratore; nessuna sovrascrittura delle partite di campionato. Gestire i pareggi con criteri espliciti configurati prima dell'avvio, non inventare fantapunti o regole di spareggio.

Comandi: `!coppa`, `!tabellone`, `!albodoro`; amministrazione protetta per creare competizione, iscrivere squadre, sorteggiare e registrare risultati.

### C. Fantafulcho Legends 2.0

Conservare integralmente profili, XP, missioni, trofei ed eventi esistenti. Aggiungere solo nuove missioni dopo aver verificato la disponibilità e la correttezza degli snapshot di classifica.

Missioni candidate:
- Batti il primo: vittoria contro la capolista prima del calcio d'inizio della giornata.
- Scalata: guadagna una o più posizioni rispetto alla classifica precedente.
- Schiacciasassi: vittoria con almeno 4 gol di scarto.
- Sopravvissuto: cinque giornate consecutive senza sconfitte.
- Re del girone: primo posto al termine della fase configurata.

Ogni missione deve avere chiave univoca per stagione/giornata o carriera e deve poter essere ricalcolata senza assegnare XP duplicati.

### D. Gazzetta del Fulcho

La generazione automatica deve partire solo quando tutte le partite della giornata risultano definitive e complete. Riutilizzare il ciclo di elaborazione delle giornate, ma introdurre una coda separata e una tabella di invio con chiave univoca `(group_jid, matchday_id, edition_type)`.

La Gazzetta deve includere:
- risultati reali e classifica verificata;
- pagelle editoriali dichiarate come giudizi/ironia, non dati ufficiali;
- migliore e peggiore prestazione con criteri pubblicati;
- interviste e dichiarazioni satiriche, chiaramente inventate;
- anteprima del turno successivo solo se il calendario è disponibile.

Comandi: `!giornale`, `!pagelle`, `!mvp`, `!flop`, `!editoriale`.

L'automatismo non deve inviare due edizioni in seguito a riavvio, retry o aggiornamento dati. Se la generazione fallisce, registrare l'errore e consentire un retry amministrativo. Per messaggi lunghi, suddividere in segmenti ordinati con limite WhatsApp e numero di edizione.

### E. AI e quota giornaliera

Nessun provider è ancora selezionato. Prima di implementare, verificare un servizio effettivamente utilizzabile senza carta e senza abbonamento obbligatorio. Non promettere disponibilità gratuita permanente di servizi terzi.

Tabella proposta `ai_usage_daily`:
- `user_jid`, `usage_date` (data Europe/Rome), `request_count`, `updated_at`.
- Chiave primaria `(user_jid, usage_date)`.
- Incremento atomico PostgreSQL solo quando una richiesta viene accettata.
- Limite 20 richieste per utente per giorno; proprietario incluso salvo diversa scelta esplicita.
- Le richieste rifiutate per quota non consumano ulteriore quota.
- Coda limitata, timeout, limite di output, gestione errori e protezione contro richieste duplicate.

Comandi previsti: `!domanda testo`, `!analisirosa squadra`, `!consiglio`, `!avversario`, `!scambio`, `!mercato`. I comandi devono usare contesto strutturato del database e distinguere fatti, stime e opinioni.

Il routing DM deve essere aggiunto solo per richieste esplicite: il bot attualmente ignora i DM in ingresso. I DM non devono diventare un canale per inviare messaggi automatici non richiesti.

### F. Mercato

Importare quotazioni, operazioni e valori solo da file forniti dall'utente o fonti autorizzate. Predisporre schema per movimenti e valutazioni, ma non attivare plusvalenze o valutazioni numeriche finché non è disponibile un dataset affidabile. Non inventare prezzi.

### G. Intrattenimento

Comandi pianificati: `!sfida`, `!trash`, `!sondaggio`, `!figuracce`, `!rivalità`. I contenuti devono restare bonari e rivolti alle squadre/prestazioni, non a caratteristiche personali. Sondaggi e sfide devono avere scadenza, autore, stato e prevenzione dei voti duplicati.

### H. Automazioni e amministrazione

- Report privati Legends già esistenti: conservarli.
- Riepilogo gruppo esistente: conservarlo e verificare che la destinazione sia sempre il gruppo autorizzato.
- Gazzetta automatica: idempotente.
- Job scheduler: un solo timer per processo; protezione da sovrapposizione e recupero dopo riavvio.
- Backup: verificare prima le possibilità reali del piano hosting e del database; non esportare credenziali o sessioni in log.
- `!stato`: stato WhatsApp, database, ultima elaborazione, ultima Gazzetta, stato AI e quota, senza mostrare segreti.

## Migrazioni database previste

Le migrazioni devono essere numerate e applicate in transazione ove possibile. Prima di ogni migrazione:
1. verificare connessione e schema;
2. creare backup o snapshot disponibile;
3. verificare che la migrazione non elimini o modifichi dati esistenti;
4. registrare versione applicata in `schema_migrations`;
5. rendere l'operazione idempotente.

Le nuove tabelle sopra sono proposte, non sono state ancora create nel database di produzione.

## Test e criteri di accettazione

Prima del deploy:
- test sintassi Node e import di tutti i moduli;
- test unitari per parsing comandi, classifica, spareggi e calcolo missioni;
- test database su schema temporaneo, non sul database di produzione;
- test idempotenza per report, Gazzetta, XP e sorteggio;
- test quota AI a 20 richieste, reset giornaliero Europe/Rome e concorrenza;
- test invio: gruppo autorizzato consentito, gruppi estranei bloccati, DM solo su richiesta;
- test riconnessione WhatsApp senza duplicare job;
- prova di regressione per tutti i comandi attuali, inclusi `!help`, `!bot`, `!classifica`, `!missioni`, `!statistiche`, Legends e report privati.

Il deploy è autorizzato solo dopo revisione del diff e conferma esplicita dell'utente.

## Sequenza di realizzazione

1. Verifica repository, workflow effettivo, entry point e baseline test.
2. Aggiunta harness test e test di regressione senza cambiare il comportamento.
3. Estrazione progressiva dei moduli esistenti.
4. Migrazioni additive e statistiche/storico.
5. Motore Coppa e comandi amministrativi.
6. Missioni Legends basate su dati verificati.
7. Gazzetta manuale, poi invio automatico idempotente.
8. Selezione provider AI compatibile con vincolo gratuito, quota persistente e routing DM esplicito.
9. Mercato e intrattenimento.
10. Collaudo completo, revisione finale e deploy approvato.

## Fuori ambito finché non ci sono dati o autorizzazioni

- Accesso non autorizzato o scraping di Leghe.it.
- Quotazioni, plusvalenze, infortuni o formazioni non verificabili.
- Provider AI dichiarati gratuiti senza verifica delle condizioni correnti.
- Invii a gruppi diversi da quello autorizzato.
- Migrazioni distruttive o reset di database/sessione.
