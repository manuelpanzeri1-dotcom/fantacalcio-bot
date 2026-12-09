# Informativa privacy FantaHub (bozza da completare e validare)

> **Non pubblicare questa bozza senza completare i campi tra parentesi quadre e farla verificare da un professionista.** Questa bozza descrive le funzioni implementate nel codice, ma non sostituisce una valutazione GDPR del titolare.

## 1. Titolare del trattamento
- Titolare: [DENOMINAZIONE / NOME E COGNOME]
- Sede/indirizzo: [INDIRIZZO COMPLETO]
- Contatto privacy: [EMAIL PRIVACY]
- Eventuale DPO: [DATI O “NON NOMINATO” DOPO VERIFICA]

## 2. Dati trattati
FantaHub può trattare:
- dati account: email, nome visualizzato, hash della password, data di verifica email e sessioni;
- dati della lega: nomi delle squadre, rose, ruoli, prezzi, calendario, risultati, classifica, movimenti di mercato, inviti, ruoli e storico delle modifiche;
- dati Legends: soprannomi, XP, trofei e missioni;
- richieste inviate al Coach AI e dati della lega necessari a rispondere;
- dati tecnici e di sicurezza generati dal servizio;
- stato dell'abbonamento e identificativi tecnici del pagamento forniti da Stripe. I dati completi della carta sono gestiti da Stripe e non vengono salvati nel database FantaHub.

## 3. Finalità e basi giuridiche
Descrivere separatamente: creazione e gestione account; erogazione delle funzioni di lega; sicurezza e prevenzione abusi; assistenza; pagamenti e fatturazione; generazione delle risposte AI. Indicare per ogni finalità la base giuridica applicabile e la necessità del trattamento.

## 4. Fornitori e destinatari
Completare con i fornitori realmente utilizzati e i rispettivi ruoli contrattuali:
- hosting applicativo: [FORNITORE / SEDE];
- database: [FORNITORE / SEDE];
- email transazionali: Resend, se configurato;
- elaborazione AI: OpenAI, se configurato. Le domande e i dati della lega selezionata necessari alla risposta vengono inviati al provider;
- pagamenti: Stripe, se configurato. Il pagamento avviene nell'interfaccia ospitata da Stripe.

Verificare accordi sul trattamento, localizzazione dei dati e garanzie per eventuali trasferimenti extra SEE.

## 5. Conservazione
Definire periodi concreti per account, sessioni, token email, dati delle leghe, audit, richieste AI, log tecnici e dati contabili. Non lasciare questa sezione generica.

## 6. Diritti degli interessati
Descrivere come esercitare accesso, rettifica, cancellazione, limitazione, opposizione, portabilità e revoca del consenso quando applicabile. Contatto: [EMAIL PRIVACY]. Indicare il diritto di proporre reclamo al Garante per la protezione dei dati personali.

## 7. Sicurezza
Descrivere le misure effettivamente attive: password con hash scrypt, cookie di sessione HttpOnly, SameSite e Secure in produzione, accessi separati per lega, autorizzazioni lato server, token email non conservati in chiaro e webhook Stripe verificati.

## 8. Cookie e tecnologie
Descrivere il cookie strettamente necessario `fh_session`, durata e finalità. Verificare anche le risorse caricate da CDN e gli eventuali strumenti di analisi aggiunti in futuro.

## 9. Minori
Definire in modo esplicito il pubblico del servizio, le regole applicabili ai minori e le modalità di autorizzazione eventualmente necessarie. Non attivare pagamenti per un account commerciale non idoneo.

## 10. Aggiornamenti
Data di efficacia: [DATA]. Versione: [VERSIONE].
