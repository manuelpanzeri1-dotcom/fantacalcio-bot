# FantaHub 2.0 — implementazione del prodotto reale

## Regole di prodotto non negoziabili
- FantaHub è il centro di analisi e gestione del fantacalcio reale; Leghe.it resta la sede ufficiale in cui si gioca. Non costruire un secondo fantacalcio che sostituisce Leghe.it.
- Non chiedere né conservare password Leghe.it. L'accesso ai dati avviene solo tramite esportazioni/importazioni dell'utente o integrazioni ufficiali autorizzate. Non dichiarare una sincronizzazione automatica Leghe.it che non esiste.
- Legends Manager è un gioco separato con account condiviso ma mondo, squadre, calciatori, valute, progressione e risultati virtuali indipendenti dai dati del fantacalcio reale.
- Nessun dato demo, giocatore fittizio, ruolo dedotto o statistica inventata deve apparire come dato reale. Ogni dato deve indicare provenienza e aggiornamento; distinguere importato, verificato, stimato e simulato.
- Nessun pulsante decorativo: ogni azione deve essere collegata e testata oppure disabilitata con spiegazione.
- Mobile-first, utilizzabile da Android e desktop; interfaccia nuova, coerente e professionale, con tema chiaro/scuro e identità visiva arancione.
- Non attivare pagamenti reali senza onboarding legale/fiscale e titolare maggiorenne richiesto dal provider.

## FantaHub
- Account, verifica email, recupero password, sessioni sicure e isolamento rigoroso dei dati per lega.
- Multi-lega e multi-squadra; ruoli owner/admin/member e inviti.
- Onboarding che spiega come importare dati da Leghe.it senza chiedere credenziali.
- Import guidato XLSX/XLS/CSV con anteprima, controlli, conferma atomica, report errori, deduplicazione e audit log. Supportare rose, listone, classifica, calendario e risultati quando presenti nel file.
- Dashboard basata solo sulla lega selezionata e sugli ultimi dati importati.
- Rose e listone con ruoli ufficiali P/D/C/A, club, quotazioni/prezzi, foto solo se fonte/licenza verificate; mai dedurre il ruolo da fonti secondarie.
- Classifica, calendario e Match Center con giornate navigabili, risultati, stato giocato/non giocato e data di aggiornamento.
- Gestione mercato: acquisti, scambi, svincoli e plusvalenze, crediti e storico verificabile; simulatore scambi non modifica le rose.
- Formazione: nomi reali dalla rosa, ruoli corretti, alternative e motivazioni; non inventare titolarità/infortuni.
- FantaRadar, scouting avversari, confronti, statistiche e report con campione, metodo e limiti espliciti.
- Coach AI usa il contesto della lega selezionata; limite già deciso di 20 richieste/account/giorno, con limite globale configurabile. Non fingere notizie live o informazioni non presenti.
- Free, Premium e Pro devono differire solo per capacità implementate e verificate. Non mostrare paywall o vantaggi fittizi.
- Legends Manager è incluso in Premium Lega e Pro; gli account con accesso promozionale attivo e gli amministratori mantengono l'accesso. Premium Individuale da solo non sblocca il mondo Legends. Il backend applica il controllo anche alle API e mostra un percorso di upgrade agli account non abilitati.
- Rollout commerciale progressivo: Free come base, Premium come prima offerta a pagamento; Pro resta nascosto/non acquistabile finché `FANTAHUB_PRO_ENABLED=true` non viene attivato nella fase successiva. I codici regalo Premium concedono Premium Individuale, non Pro.

## Legends Manager — mondo separato
- Gioco manageriale persistente e multiplayer, non una semplice lista di missioni.
- Club personalizzabili, gestione rosa virtuale, mercato, economia, allenamento, staff, strutture, tattiche, partite e carriera pluriennale.
- Sistema medico completo: diagnosi, gravità, recupero, staff, riabilitazione, prevenzione, ricadute e rischio del rientro anticipato.
- Scouting internazionale con osservatori specializzati, report progressivi e incerti, scouting giovani e concorrenza.
- Ecosistema completo pianificato: più divisioni, coppe nazionali/internazionali, supercoppe, tornei estivi, competizioni giovanili, promozioni/retrocessioni, premi, classifiche storiche, record e Hall of Fame.
- Multiplayer con calendario condiviso e finestre flessibili, recuperi, scadenze, simulazione automatica per utenti offline e classifiche sincronizzate.
- Prima rilasciare un ciclo di gioco piccolo ma completo e testato; estendere solo dopo aver verificato persistenza, bilanciamento e multiplayer.

## Stato tecnico verificato al 2026-12-14
- Il servizio Render avvia `node web/server/index.js`; il backend contiene API e schema PostgreSQL multi-tenant.
- Il server serve l'applicazione principale `web/index.html`, non il prototipo statico `web/prototype/index.html`.
- `web/prototype/index.html` e `prototype.js` sono una demo separata: contengono nomi/valori fittizi e avvisi di anteprima; Legends è disabilitato e le pagine secondarie sono dimostrative.
- `web/prototype/INTEGRATION-PLAN.md` descrive già il percorso corretto: trasferire il design nel frontend reale e collegarlo alle API esistenti, iniziando da login → selezione lega → dashboard reale → rosa reale.
- Non promuovere il prototipo statico a produzione: prima collegare e testare le pagine. Non cambiare il branch del bot WhatsApp.
- Il branch di rebuild è isolato: nessun deploy automatico o modifica al sito live deve essere considerato approvato.

## Sequenza di implementazione e criteri di accettazione
1. Inventario endpoint/API e mappa delle pagine esistenti; test baseline.
2. Design system e shell responsive nuove, mantenendo accessibilità, sessione e navigazione.
3. Collegare in modo end-to-end account → lega → dashboard → rose; verificare con database di preview e dati importati di test.
4. Collegare listone, classifica, calendario, risultati, mercato e audit log.
5. Collegare formazione, scouting, FantaRadar, report e Coach AI; ogni risultato deve essere derivato da dati presenti.
6. Costruire Legends come modulo separato con schema e motore di gioco propri; rilasciare il primo ciclo manageriale completo.
7. Test automatici API, integrazione, permessi, import, mobile e regressioni; nessun deploy live senza approvazione esplicita.

## Definition of done
Una funzione è completa solo quando esiste UI, API autorizzata, persistenza corretta, stati loading/empty/error, validazione, test e verifica su mobile. Screenshot o mockup non sono prova di implementazione.

## Avanzamento reale del rebuild — 2026-12-14

### Implementato nel branch `rebuild/fantahub-2-real-product`
- Nuovo sistema visivo arancione, navigazione laterale desktop, navigazione mobile e selettore tema chiaro/scuro persistente.
- Nuovo modulo Legends Manager separato dal fantacalcio reale: non legge né modifica rose, crediti, risultati o classifiche Leghe.it.
- Mondo Legends persistente con club, valuta virtuale, 400 calciatori originali, rosa iniziale, mercato condiviso, acquisti e cessioni.
- Ciclo manageriale giocabile: allenamento quotidiano, tattiche, partite, infortuni, cure, accademia giovani, staff con bonus, potenziamento strutture.
- Multiplayer asincrono: sfide dirette tra account e accoppiamento automatico dei manager nella stessa divisione e giornata; il risultato viene registrato per entrambi anche se uno è offline.
- Carriera con stagioni da 36 partite, riepilogo storico e promozione/retrocessione basata sui punti stagionali.
- Test di integrazione per creazione mondo senza lega fantacalcio, mercato, allenamento, partite, tattiche, infortuni, accademia, staff, sfide tra due account e chiusura stagione.
- Controllo sintattico del frontend e verifica che CSS e script siano effettivamente serviti dal backend.

### Aggiornamento implementazione — scouting progressivo
- Aggiunta persistenza dei rapporti scouting per manager e calciatore, con tre livelli di precisione.
- Ogni manager può svolgere una sessione al giorno; il rapporto sullo stesso talento migliora nelle sessioni successive, fino alla valutazione completa.
- Il costo dipende dal livello del centro scouting e dalla presenza del direttore scouting; i rapporti non sono visibili agli altri manager.
- Il mercato mostra il livello del rapporto e la fascia di potenziale stimata; il backend controlla disponibilità del talento, limite giornaliero e saldo prima di registrare l'azione.
- Test d'integrazione aggiunti per persistenza, stima, limite giornaliero e avanzamento da livello 1 a livello 2.

### Ancora da completare prima della pubblicazione
- Legends: restano da completare finestre flessibili e recuperi del calendario, competizioni nazionali/interdivisione e scheduler esterno per simulare le giornate quando tutti i manager sono offline. Sono già presenti la stagione round-robin di 36 giornate, le coppe divisionali, Supercoppa, Torneo Estivo, Coppa Primavera, scouting progressivo e progressione giovanile. Il bilanciamento economico nel lungo periodo e la tenuta con divisioni molto popolose restano da collaudare.
- Legends: restano da collaudare bilanciamento economico su più stagioni e multiplayer su più account nel tempo. Contratti staff, stipendi settimanali, livelli fino a 10 e gli effetti principali di allenatore/osservatore/medico/preparatore sono già implementati; trattative contrattuali, rinnovi negoziati e protocolli medici specialistici restano fuori dalla versione attuale.
- FantaHub: revisione visuale e funzionale di tutte le schermate su Android e desktop; verifica di ogni pulsante e di tutti gli stati vuoti/errore/caricamento.
- FantaHub: collaudo con esportazioni reali di più leghe Leghe.it e verifica delle fonti/aggiornamenti mostrati nelle singole schermate.
- Revisione finale di privacy, termini, titolare e configurazione pagamenti. Il checkout non va attivato finché i requisiti legali e del titolare non sono pronti.

### Gate di rilascio
**Non pubblicare ancora questo branch.** Il ciclo Legends ora comprende calendario condiviso di 36 giornate, competizioni di divisione, Supercoppa, Torneo Estivo, Coppa Primavera, progressione stagionale e archivio. I test automatici coprono le regole principali, ma non sostituiscono il collaudo con utenti reali, il bilanciamento economico nel lungo periodo e uno scheduler esterno affidabile per l'avanzamento quando tutti sono offline. Restano inoltre obbligatori i controlli su export autentico, preview, email reale, database di produzione e documenti legali.


### Aggiornamento implementazione — Coppa Legends condivisa
- Aggiunte tabelle persistenti per coppe divisionali e singole partite del tabellone.
- Una coppa per divisione e stagione, condivisa da tutti i club iscritti a quella divisione.
- Tabellone a eliminazione diretta con teste di serie determinate da reputazione e forza della rosa; gestione automatica del bye quando il numero dei club è dispari.
- I turni vengono simulati una sola volta e i risultati restano visibili a tutti i manager della divisione; i club ricevono premi in monete e il vincitore viene archiviato come campione.
- La schermata Legends include la sezione Coppa, i risultati e il comando per avviare/avanzare il turno.
- Test di integrazione: avvio coppa con due account, salvataggio del risultato, proclamazione del campione e visibilità identica per entrambi i manager.
- Limite attuale: la Coppa Legends è divisionale, non una coppa nazionale tra divisioni. Sono presenti anche Supercoppa, Torneo Estivo e Coppa Primavera con i rispettivi flussi; le finestre flessibili e i recuperi del calendario restano da completare e collaudare. L'avanzamento automatico quando tutti i manager sono offline richiede ancora uno scheduler esterno.


### Aggiornamento implementazione — Contratti e progressione dello staff
- Le quattro figure dello staff hanno contratti persistenti con livello, stipendio settimanale e data dell'ultimo pagamento.
- Aggiunta l'azione per promuovere ciascuna figura fino al livello 10: costo crescente, stipendio settimanale aggiornato e registrazione nel registro attività.
- I livelli hanno effetti progressivi reali: allenatore sulla forza squadra, osservatore sul costo delle sessioni e dello sviluppo giovani, medico su recupero e rischio infortuni, preparatore sul recupero fitness.
- La schermata mostra livello contrattuale, costo del prossimo upgrade e stipendio; il pulsante è collegato all'API.
- Test di integrazione: ingaggio, addebito settimanale, upgrade livello 2, aumento stipendio, persistenza e verifica della UI.
- Il mancato pagamento degli arretrati comporta la risoluzione automatica del contratto e una voce nel registro attività.
- Limite attuale: non esistono ancora trattative contrattuali, durata negoziata, bonus fedeltà o rinnovi automatici; gli stipendi sono settimanali e le promozioni sono gestite dal club.


### Aggiornamento — Gestione dei contratti staff
- Aggiunta la risoluzione volontaria dei contratti direttamente dalla schermata del club, con conferma esplicita.
- Dopo la risoluzione lo staff viene rimosso dal libro paga e non maturano ulteriori stipendi.
- Test di integrazione: risoluzione del contratto, aggiornamento della rosa staff e verifica che la figura non compaia più tra gli ingaggiati.


### Aggiornamento implementazione — Sistema medico Legends
- Ogni infortunio registra diagnosi, gravità (lieve, moderata, grave), prognosi e avanzamento della riabilitazione.
- Gli infortuni generati dalle partite hanno tipologie e durate diverse; il livello del centro medico e del medico sociale riduce rischio e tempi.
- Riabilitazione individuale per calciatore, con progresso persistente, costo e limite di una seduta al giorno per giocatore.
- Rientro anticipato negli ultimi due giorni di prognosi: esito con rischio di ricaduta, nuova prognosi e azzeramento del percorso se il rientro è prematuro.
- Programma di prevenzione acquistabile che riduce il rischio di nuovi infortuni per tre giorni.
- L'infermeria mostra diagnosi, gravità, giorni residui, percentuale di riabilitazione e azioni disponibili.
- Test di integrazione: diagnosi persistente, trattamento, progressione riabilitativa, limite giornaliero, esito del rientro anticipato e copertura preventiva.
- Limite attuale: la diagnosi è simulata dal motore di gioco e non rappresenta una valutazione medica reale; non ci sono ancora protocolli specialistici distinti per tipo di lesione o storico clinico completo.


---

## Stato aggiornato del rebuild — 2026-12-14

Questa sezione sostituisce le descrizioni del precedente stato del calendario e dello staff riportate sopra. I risultati si riferiscono al branch isolato `rebuild/fantahub-2-real-product`, non al sito di produzione.

### Verificato con test automatici PostgreSQL e frontend
- L'import del Listone sostituisce il catalogo della stagione e sincronizza il ruolo dei calciatori già presenti nelle rose, senza cambiare squadra proprietaria o prezzo d'acquisto. UI e test di integrazione ora descrivono e verificano esattamente questo comportamento.
- La guida tecnica dei tracciati di import è documentata in [`IMPORT-FORMATS.md`](./IMPORT-FORMATS.md), inclusi alias delle colonne, ruoli italiani, prestiti, listone, classifica, calendario e risultati.
- Il parser è stato verificato anche sui tracciati del workbook Fantafulcho preparato già presente nella Library: rose con `Squadra/Giocatore/Ruolo/Costo`, classifica con `position/team_name/league_points/total_fantapoints` e calendario `league_matchday/team_a/team_b/goals_a/goals_b`. I test riconoscono 180 partite e separano correttamente le 55 con risultato dalle 125 future. È compatibilità col workbook preparato, non ancora una certificazione su un export grezzo appena scaricato da Leghe.it.
- Il provider email preferisce `MAILJET_FROM_EMAIL` per il mittente Mailjet, con fallback su `FANTAHUB_EMAIL_FROM`; Resend usa `FANTAHUB_EMAIL_FROM`. La readiness viene testata anche con il solo mittente Mailjet configurato.
- I prezzi Premium/Pro non hanno più valori predefiniti inventati: finché non vengono configurati importi approvati, l'interfaccia mostra `Prezzo da definire` e i checkout restano disabilitati. Premium Lega usa un prezzo unitario per partecipante, come richiesto; Stripe riceve la quantità dei partecipanti al momento dell'attivazione. Le variazioni successive non vengono promesse come automatiche.

- Il frontend reale è `web/index.html`; in produzione le route del vecchio prototipo `/prototype*` restituiscono 404.
- La prevenzione infortuni mostra il costo effettivo calcolato dal livello del centro medico, non un prezzo fisso.
- I contratti staff hanno livelli fino a 10, stipendi settimanali, upgrade, risoluzione e controllo esplicito contro una riassunzione duplicata nello stesso giorno.
- Il recupero password valida l'indirizzo prima del controllo del provider email; quando il provider non è configurato, il servizio risponde con un errore esplicito e non finge di inviare il messaggio.
- Le sessioni di produzione usano cookie HttpOnly, SameSite=Lax e Secure; i test controllano anche il rifiuto di richieste di scrittura con origine esterna o non verificabile.
- Il calendario Legends genera un girone condiviso di andata e ritorno per i club registrati nella stessa divisione e stagione, con campi invertiti nel ritorno. Gli abbinamenti senza un club disponibile usano un avversario virtuale.
- Le azioni di partita sono serializzate per divisione/stagione per evitare doppie simulazioni concorrenti. Entrambi i manager registrano lo stesso risultato, con punteggio casa/trasferta e indicazione casa/trasferta coerenti.
- La schermata Legends visualizza tutte le 36 giornate, distingue le partite già disputate da quelle da giocare e mostra risultati e sede.
- I test coprono anche un girone a quattro manager, oltre al caso a due account, le richieste simultanee, la migrazione di tabelle preesistenti e la persistenza dei risultati.
- L'endpoint `GET /api/leagues/:id/data-status` e la relativa interfaccia mostrano ultimo import, categorie e righe caricate. La fonte viene indicata come file forniti dall'utente; l'interfaccia chiarisce che non esiste accesso automatico all'account Leghe.it.

### Ultima verifica automatica
- Commit verificato: `3b1562c76c3c15d7d87075febcefe963b92612fe`.
- GitHub Actions `49330670161`: successo su sintassi, frontend, Chromium browser smoke desktop/mobile, workbook XLSX/CSV, integrazione PostgreSQL, legal gate, email readiness e backup/restore PostgreSQL 16.
- Il browser smoke verifica il caricamento del Legends Manager indipendente, il disclaimer sullo scheduler offline non configurato, il layout Android da 390 px e il percorso di upgrade per gli account senza accesso.
- I test di autorizzazione verificano accesso con promozione di lancio attiva, blocco dopo la scadenza, accesso con Premium Lega attivo e blocco con il solo Premium Individuale.
- I test import includono CSV italiano con intestazioni `Nome squadra,Giocatore,Ruolo,Prezzo`, 250 calciatori, 10 squadre e tutti i ruoli; verificano inoltre le correzioni Fantafulcho per Theate, Marcandalli e Skorupski e impediscono che si propaghino alle altre leghe.
- `.env.example` è verificato in CI contro i nomi delle variabili prezzo effettivamente letti dal backend, evitando una configurazione Stripe incoerente.
- La suite automatica comprende ora regressioni per classifica storica stabile durante le promozioni/retrocessioni, Supercoppa bloccata finché tutti i manager non hanno completato le 36 giornate, rifiuto lato API delle richieste premature e occultamento di un eventuale campione provvisorio obsoleto.
- Le competizioni Legends sono serializzate per divisione/stagione. La Coppa, Coppa Primavera, Supercoppa e Torneo Estivo hanno persistenza condivisa e test; i risultati estivi distinguono correttamente vittorie, pareggi e sconfitte, con premi e audit coerenti.
- Il calendario è testato con due, tre e quattro manager. Le divisioni dispari assegnano un avversario virtuale al club in pausa e ripetono lo stesso avversario nel ritorno, invertendo casa/trasferta. Anche Coppa Legends e Coppa Primavera sono collaudate con tre manager e passaggio del bye.
- La carriera persistente è collaudata su due stagioni consecutive, con avanzamento alla terza e archivio che conserva entrambe le stagioni. L'Albo d'Oro globale raccoglie i campioni di campionato, Coppa Legends, Coppa Primavera, Supercoppa e Torneo Estivo; il test verifica tutte e cinque le competizioni e il controllo frontend verifica che Albo d'Oro e carriera personale siano entrambi visibili.
- Lo staff è collaudato su ingaggio, stipendi arretrati, upgrade, risoluzione volontaria e uscita automatica quando il club non può pagare. I conflitti di azioni duplicate ora restituiscono un messaggio corretto, non un falso errore di sfida.
- La classifica live e quella di fine stagione conservano i manager che hanno già terminato e cambiato divisione, mostrando anche la destinazione di promozione/retrocessione. Il campione viene registrato soltanto quando tutti i club hanno completato 36 partite; la Supercoppa resta bloccata fino a quel momento.
- Il rollout Free → Premium → Pro è ora esplicito: Render imposta `FANTAHUB_FREE_LAUNCH=true` e `FANTAHUB_PRO_ENABLED=false`; il backend rifiuta il checkout Pro finché non viene abilitato, i codici regalo concedono Premium Individuale senza sbloccare Pro e il controllo frontend impedisce che Pro venga mostrato come acquistabile prima dell'attivazione.
- Il blueprint Render usa ora `/api/health/ready`, che verifica la connessione PostgreSQL e la presenza dello schema prima di dichiarare il servizio pronto.
- Il controllo frontend verifica il caricamento del redesign arancione dopo gli stili legacy, la presenza del toggle tema e le regole del tema chiaro anche per i componenti Legends.
- Playwright/Chromium verifica la shell desktop, il cambio tema, il modale account, il blocco legale, la navigazione autenticata in stato lega vuota, il menu mobile che resta nascosto finché non viene aperto e si richiude dopo la selezione, oltre all'assenza di overflow orizzontale a 390 px. È uno smoke test locale, non sostituisce il collaudo del preview Render con database e file reali.
- CI esegue anche un backup PostgreSQL in formato custom, lo ripristina in un database vuoto e confronta i conteggi di utenti, leghe, club, giocatori e partite. Il test è passato su PostgreSQL 16.
- Il gate legale è collaudato anche con i campi legali valorizzati: finché `FANTAHUB_LEGAL_PUBLISHED=false`, gli utenti pubblici non possono registrarsi, mentre l'email amministratore può creare l'account di configurazione.
- Questa verifica non equivale a una prova di backup/restore sul database effettivo di produzione né a una verifica visuale reale su dispositivi.

### Blocchi ancora necessari prima di dichiarare il rilascio pronto
1. **Import reale Leghe.it**: eseguire un collaudo con esportazioni autentiche e rappresentative della lega dell'utente, confrontando conteggi, ruoli, prezzi, prestiti, risultati e calendario. I test sintetici non dimostrano che ogni variante di export Leghe.it venga riconosciuta correttamente.
2. **Preview e browser QA**: avviare questa versione su un ambiente preview collegato a un database separato, verificare migrazioni e dati iniziali, poi controllare tutte le schermate su Android e desktop. I test di sintassi e API non sostituiscono il collaudo grafico/interattivo.
3. **Calendario multiplayer**: completare finestre flessibili e recuperi e la simulazione automatica programmata delle giornate per tutti gli utenti offline. Attualmente il risultato dell'avversario manageriale viene registrato quando l'altro club gioca, ma non è ancora dimostrato un motore schedulato che avanzi le giornate quando tutti sono offline. Render Free non offre cron job e il servizio web può spegnersi: servirà uno scheduler esterno autenticato oppure un piano hosting che supporti cron.
4. **Legends progressione e bilanciamento**: i test ora coprono calendario e coppe con divisioni pari/dispari, carriera su due stagioni, scouting/giovani, staff e stipendi, infortuni e premi. Restano da verificare il bilanciamento economico nel lungo periodo, l'equilibrio delle divisioni con molti manager e il gameplay manuale in preview.
5. **Account e deliverability**: verificare realmente ricezione e link delle email di verifica/recupero con i provider configurati, dominio mittente e URL pubblica effettivi. I test attuali verificano la logica, non la consegna presso caselle esterne.
6. **Aspetti legali e pagamenti**: pubblicare informativa privacy, termini, contatti del titolare e configurazione legale/fiscale. `FANTAHUB_LEGAL_PUBLISHED=false` blocca le registrazioni pubbliche e consente solo il bootstrap dell'account amministratore; attivarlo dopo pubblicazione e revisione dei documenti. Il checkout resta disabilitato finché non sono configurati titolare idoneo, provider di pagamento e prezzi esplicitamente approvati. Non esistono più prezzi predefiniti; Premium Lega e Pro richiedono almeno €1 per partecipante.
7. **Rilascio operativo e database persistente**: verificare il provider dietro `FANTAHUB_DATABASE_URL`, backup e ripristino, migrazioni in ambiente preview, health-check, log, limiti e rollback. Render Free Postgres non è idoneo ai dati reali: scade dopo 30 giorni e non offre backup. La guida consiglia un PostgreSQL esterno persistente, per esempio Neon Free nella fase iniziale. Il deploy di produzione rimane manuale e non è stato eseguito.

**Decisione attuale: NON PUBBLICARE ANCORA.** La suite automatica è verde, ma restano prove con dati reali, ambiente preview, verifica browser, automazione calendario e controlli operativi/legali. Non presentare questi blocchi come completati finché non esistono prove verificabili.


### Aggiornamento visuale — 2026-12-15
- Creato il branch isolato `rebuild/fantahub-visual-finish`, derivato dal rebuild completo; nessuna modifica a `main`, Render o Neon.
- Rafforzata l'identità arancione FantaHub su navigazione, CTA, testate pagina, KPI, pannelli, controlli, menu mobile e stati attivi.
- Uniformato il tema chiaro a superfici bianche e grigi leggibili, con accenti arancioni e controlli coerenti; mantenuto il tema scuro.
- Sistemato un separatore letterale errato nella shell HTML.
- Il CSS nuovo è caricato dopo gli stili legacy e contiene override per entrambi i temi.
- Stato: intervento visuale in corso. Non dichiarare completato finché non passano CI e controllo browser su desktop/mobile e non viene verificata una preview isolata con database separato.


## Rifinitura visuale FantaHub — 2026-12-15
- Homepage ospite ricostruita come presentazione del prodotto: hero, anteprima visuale delle aree e quattro pilastri funzionali. I contenuti dimostrativi sono esplicitamente illustrativi e non mostrano statistiche o dati di lega inventati.
- Identità arancione applicata anche agli accenti precedentemente rimasti verde lime, alla navigazione e al marchio.
- Navigazione desktop rifinita per evitare che il selettore del tema occupi lo spazio elastico centrale.
- Legends su mobile: calendario, albo d'oro, stagioni concluse e registro attività diventano pannelli comprimibili; le funzioni restano disponibili senza imporre lo scorrimento integrale.
- Modifiche verificate tramite la pipeline browser/XLSX/CSV/PostgreSQL in corso sul branch isolato. Nessun deploy o intervento sul database di produzione autorizzato.


### Aggiornamento implementazione — Scheduler giornaliero Legends
- Aggiunto `POST /api/internal/legends/scheduler`, protetto da `FANTAHUB_LEGENDS_SCHEDULER_TOKEN` con confronto costante del bearer token.
- Il runner acquisisce un advisory lock PostgreSQL globale, quindi due esecuzioni concorrenti non possono simulare la stessa giornata.
- Per ogni club crea una sessione casuale temporanea di due minuti, richiama il normale endpoint autenticato `/api/legends/world` con tattica equilibrata e cancella la sessione in un blocco `finally`. Se il processo si interrompe, la sessione scade automaticamente.
- Il motore conserva le regole esistenti: abbinamenti speculari, risultati, ricompense, fitness, infortuni, promozioni/retrocessioni e chiusura stagione. Un club con meno di undici calciatori disponibili può essere simulato solo dalla richiesta interna autenticata, con penalità di forza per la rosa incompleta; l'azione manuale continua a richiedere undici disponibili.
- Gli errori di simulazione fanno restituire HTTP 500 al runner, mentre le giornate già giocate o non eleggibili vengono conteggiate come skip. Il workflow riprova e la giornata resta recuperabile perché il motore determina la prossima giornata dal numero di partite di campionato già registrate. La risposta contiene solo contatori aggregati, senza nomi dei manager o dettagli delle singole partite, per non esporre attività privata nei log del repository.
- Aggiunto `.github/workflows/legends-daily-scheduler.yml`: cron giornaliero alle 03:15 UTC e avvio manuale. Il cron GitHub diventa attivo solo quando il workflow è sul branch predefinito; prima del merge si può avviare manualmente selezionando il branch preview.
- La preview richiede il token dedicato su Render e i secret GitHub `FANTAHUB_SCHEDULER_URL` e `FANTAHUB_SCHEDULER_TOKEN`. Senza questi valori il workflow si disattiva senza chiamare il server.
- CI contiene un controllo del contratto di sicurezza dello scheduler. Non è ancora stato eseguito un test runtime contro il database preview né una prova di carico con una divisione popolosa. Lo scheduler non va dichiarato operativo finché la preview isolata non è configurata e collaudata.
