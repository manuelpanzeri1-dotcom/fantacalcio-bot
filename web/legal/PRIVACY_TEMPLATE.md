# Informativa privacy FantaHub (bozza da completare e validare)

> **Non pubblicare questa bozza senza completare i campi tra parentesi quadre e farla verificare da un professionista.** Il testo deve essere allineato al servizio, ai fornitori e alle impostazioni effettivamente attive alla data di pubblicazione.

## 1. Titolare del trattamento
- Titolare: [DENOMINAZIONE / NOME E COGNOME]
- Sede/indirizzo: [INDIRIZZO COMPLETO]
- Contatto privacy: [EMAIL PRIVACY]
- Eventuale DPO: [DATI O “NON NOMINATO” DOPO VERIFICA]

## 2. Categorie di dati trattati
FantaHub può trattare:
- **Account e sicurezza:** email, nome visualizzato, hash della password, verifica email, sessioni, richieste di recupero account, log tecnici e segnali anti-abuso.
- **Leghe di fantacalcio:** nomi delle squadre e dei partecipanti, rose, ruoli, club, quotazioni/prezzi, crediti, formazioni, calendario, risultati, classifiche, movimenti di mercato, inviti, ruoli amministrativi e storico delle modifiche.
- **Import e fonti esterne:** file XLS/XLSX/CSV caricati dagli amministratori, dati importati e metadati di provenienza/aggiornamento. Gli utenti devono avere titolo a caricare i dati condivisi.
- **Legends Manager:** nome del club virtuale, rosa di calciatori fittizi, valori di gioco, età e potenziale dei personaggi virtuali, allenamenti, tattiche, staff, strutture, monete virtuali, acquisti/vendite, partite, competizioni, classifiche, promozioni, trofei, scouting e progressi di carriera. Gli infortuni e i trattamenti registrati in Legends riguardano personaggi virtuali e non sono dati sanitari degli utenti.
- **Coach AI:** domande, richieste e dati della lega selezionata necessari a generare la risposta.
- **Pagamenti:** stato dell'abbonamento e identificativi tecnici forniti da Stripe, solo quando i pagamenti saranno attivati. I dati completi della carta sono gestiti da Stripe e non vengono salvati nel database FantaHub.

## 3. Finalità e basi giuridiche
Descrivere separatamente, indicando per ciascuna finalità la base giuridica applicabile:
- creazione e gestione dell'account;
- erogazione delle funzioni di lega, import, statistiche e Legends Manager;
- gestione di inviti, ruoli, movimenti di mercato e storico;
- sicurezza, prevenzione abusi, rate limiting e tutela del servizio;
- assistenza e comunicazioni transazionali;
- generazione di risposte tramite AI;
- pagamenti, fatturazione e gestione abbonamenti, solo dopo l'attivazione;
- adempimenti legali e gestione di eventuali contestazioni.

Non inserire basi giuridiche generiche: farle verificare in relazione al titolare, al pubblico effettivo e ai flussi reali.

## 4. Fornitori e destinatari
Completare con i fornitori realmente utilizzati, i rispettivi ruoli contrattuali, la sede e gli eventuali trasferimenti extra SEE:
- hosting applicativo: [FORNITORE / SEDE];
- database PostgreSQL: [FORNITORE / SEDE];
- email transazionali: Mailjet e/o Resend, solo se effettivamente configurati;
- elaborazione AI: OpenAI, se configurato. Le domande e i dati della lega selezionata necessari alla risposta vengono inviati al provider;
- notizie e fonti esterne: Google News RSS e le fonti originali collegate, quando viene eseguito il controllo disponibilità;
- pagamenti: Stripe, solo se attivato. Il pagamento avviene nell'interfaccia ospitata da Stripe.

Verificare accordi sul trattamento, localizzazione dei dati, sub-responsabili e garanzie per eventuali trasferimenti extra SEE. Non indicare un fornitore solo perché è presente una variabile d'ambiente: deve essere realmente attivo.

## 5. Conservazione
Definire periodi concreti per account, sessioni, token email, dati delle leghe, storico, profili Legends, richieste AI, log tecnici e dati contabili. Indicare cosa accade dopo cancellazione dell'account e quali dati devono essere conservati per obblighi di legge o tutela dei diritti. Non lasciare questa sezione generica.

## 6. Diritti degli interessati
Descrivere come esercitare accesso, rettifica, cancellazione, limitazione, opposizione, portabilità e revoca del consenso quando applicabile. Contatto: [EMAIL PRIVACY]. Indicare il diritto di proporre reclamo al Garante per la protezione dei dati personali.

## 7. Sicurezza
Descrivere solo misure effettivamente attive e verificate, ad esempio:
- password protette con hash scrypt;
- cookie di sessione HttpOnly, SameSite e Secure in produzione;
- controlli di autorizzazione lato server e separazione dei dati per lega;
- protezione CSRF/origin, rate limiting e audit delle operazioni;
- token email non conservati in chiaro e webhook Stripe verificati, se Stripe è attivo;
- backup, tempi di conservazione e procedura di ripristino realmente configurati.

## 8. Cookie e tecnologie
Descrivere il cookie strettamente necessario `fh_session`, durata e finalità. Verificare anche risorse caricate da CDN, preferenze tema conservate nel browser e ogni eventuale strumento di analisi aggiunto in futuro. Non dichiarare l'assenza di cookie o tracciamenti senza una verifica tecnica.

## 9. Minori
Definire in modo esplicito il pubblico del servizio, le regole applicabili ai minori, le modalità di autorizzazione eventualmente necessarie e le responsabilità del titolare. Non attivare pagamenti o abbonamenti per un account commerciale non idoneo. Far verificare questa sezione prima di accettare utenti.

## 10. Aggiornamenti
- Data di efficacia: [DATA]
- Versione: [VERSIONE]
- Ultimo aggiornamento: [DATA]
