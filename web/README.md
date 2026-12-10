# FantaHub Web

Piattaforma web multi-lega per gestire un campionato di fantacalcio. Il bot WhatsApp resta separato e non viene modificato da questo progetto.

## Funzioni presenti

- Dashboard con posizione, punti, fantapunti, prossima giornata, risultati e riepiloghi.
- Gestione rose per squadra, con ruoli P/D/C/A e prezzi in crediti interi.
- Modifica manuale delle rose: aggiunta, modifica e rimozione dei calciatori.
- Classifica con posizione, punti, fantapunti, partite giocate, vittorie, pareggi, sconfitte, gol fatti/subiti, differenza reti e forma recente.
- Modifica manuale di posizione, punti e fantapunti con creazione di uno snapshot storico.
- Calendario diviso per giornata, filtro giornata, inserimento partite, modifica risultati e cancellazione.
- Mercato con acquisti, scambi, svincoli e plusvalenze; ogni operazione che modifica una rosa aggiorna anche lo storico audit. La plusvalenza registra la cessione, rimuove il calciatore dalla rosa e calcola utile/perdita confrontando incasso e prezzo d'acquisto storico, quando disponibile. Lo storico distingue incasso, costo storico e risultato netto.
- Centro analisi con strumenti equivalenti alle funzioni statistiche del bot: classifica, rose, calendario, ultimi risultati, attacco, difesa, forma, confronto, giornata e stato della lega.
- Gestione squadre, rinomina, stemma emoji, colori e stile maglia (tinta unita, righe verticali/orizzontali o diagonale) salvati nel database, inviti e importazione di file XLSX/XLS/CSV.
- Legends con missioni automatiche basate su risultati, sequenze, classifica e mercato, XP, livelli, trofei e classifica personale. Le sfide includono prima vittoria, riscossa dopo una sconfitta, serie di tre e cinque vittorie, imbattibilità, fortezza casalinga, podio, miglior attacco/difesa, colpi in trasferta, scambi ripetuti e traguardi di plusvalenza.
- Analisi comparativa delle rose con conteggio per ruolo, crediti investiti e calciatori a costo zero, usando esclusivamente i dati caricati.
- Interfaccia responsive, con navigazione ottimizzata per telefono, avatar grafici personalizzati per ogni calciatore, con iniziali e reparto (senza fingere fotografie ufficiali), stati missione leggibili e micro-interazioni sulle schede.
- Sicurezza account: verifica email e recupero password tramite Resend configurato, cambio password autenticato, cancellazione account con trasferimento della proprietà delle leghe e revoca delle sessioni.

## Dati e permessi

- I dati sono separati per lega e ogni lettura richiede un account membro della lega.
- Solo proprietario e amministratori possono importare dati o modificare rose, calendario, classifica e mercato.
- Modifiche manuali, importazioni e movimenti di mercato che cambiano le rose generano un registro di audit in `fantahub.roster_changes`, consultabile nell'area Mercato.
- Le modifiche manuali alla classifica creano nuovi snapshot, senza sovrascrivere quelli precedenti.
- Prezzi di acquisto e crediti sono gestiti come numeri interi.
- Non è prevista alcuna integrazione automatizzata con Leghe Fantacalcio: il servizio ha negato l'autorizzazione. I dati vanno importati da file o aggiornati manualmente.

## Account e sicurezza

L'endpoint `POST /api/account/delete` richiede password attuale e conferma esplicita. Prima di eliminare l'account cancella gli abbonamenti attivi; trasferisce le leghe ai membri rimasti oppure elimina le leghe senza altri partecipanti, quindi rimuove i dati personali e revoca le sessioni. L'endpoint `POST /api/account/password` richiede la sessione autenticata, la password attuale e una nuova password di almeno 10 caratteri. Il cambio aggiorna l'hash scrypt, ruota il cookie della sessione corrente e revoca le altre sessioni dell'account. Il flusso è coperto dai test d'integrazione.

Verifica email e recupero password sono implementati ma richiedono `RESEND_API_KEY`, un mittente verificato in `FANTAHUB_EMAIL_FROM` e `FANTAHUB_APP_ORIGIN`. Senza queste variabili, il servizio dichiara che l'email non è configurata e non finge di inviare messaggi.

## Premium, AI Coach e pagamenti

Il Coach AI usa esclusivamente rose, classifica e risultati registrati nella lega selezionata. Non fornisce infortuni, titolarità o probabili formazioni live. Durante il lancio, ogni nuovo account creato mentre `FANTAHUB_FREE_LAUNCH=true` riceve tutte le funzioni avanzate per 12 mesi dalla registrazione; gli account precedenti non vengono inclusi retroattivamente. La promozione include Coach AI, simulatore scambi, Legends avanzata e report condivisi. Restano attivi 20 richieste AI al giorno per account e un tetto globale configurabile (default 100 richieste/giorno). Alla scadenza non parte alcun addebito automatico. Impostando `FANTAHUB_FREE_LAUNCH=false` si chiudono le nuove adesioni, senza revocare gli accessi già concessi. Richiede `OPENAI_API_KEY`; senza la chiave il servizio dichiara che non è configurato.

Stripe è integrato lato server: checkout ricorrente mensile, portale di gestione e webhook firmati con protezione dagli eventi duplicati. I prezzi proposti sono €2,99/mese Individuale, €5,99/mese Lega e €1,49 per partecipante/mese per FantaHub Complete. Complete combina tutte le funzioni Individual e Lega; ogni membro della lega Complete ottiene anche l'accesso Individual nelle altre leghe. Il conteggio usa i membri effettivi della lega e la quantità dell'abbonamento viene aggiornata quando un partecipante entra o esce. I prezzi sono configurabili tramite `FANTAHUB_INDIVIDUAL_PRICE_CENTS`, `FANTAHUB_LEAGUE_PRICE_CENTS` e `FANTAHUB_COMPLETE_PRICE_PER_PARTICIPANT_CENTS`. Gli incassi restano disattivati finché Stripe, webhook e dati legali obbligatori non sono configurati. Configurare il webhook Stripe su `/api/webhooks/stripe` per gli eventi indicati in `.env.example`.

Questa integrazione tecnica non sostituisce termini, privacy, informazioni fiscali, titolarità del servizio o verifica dei requisiti legali del venditore. Prima di attivare pagamenti reali, il titolare dell'attività deve completare l'onboarding del gestore pagamenti. Se il titolare ha meno di 18 anni, Stripe richiede che un genitore o tutore legale assuma il ruolo di titolare dell'account prima di poter accettare addebiti e trasferire fondi ([requisiti ufficiali](https://support.stripe.com/questions/age-requirement-to-create-a-stripe-account?locale=it-IT)). e validare prezzo, rinnovo, cancellazione e rimborsi.

## Configurazione per un unico deploy

Prima del deploy finale, inserisci su Render le variabili indicate in `.env.example`. Non inserire mai le chiavi in GitHub.

- Database: `FANTAHUB_DATABASE_URL`, `PGSSL=require`, `NODE_ENV=production`, `FANTAHUB_APP_ORIGIN`.
- Email: `RESEND_API_KEY` e `FANTAHUB_EMAIL_FROM`. Il dominio mittente deve essere verificato su Resend.
- AI: `OPENAI_API_KEY` e, facoltativamente, `OPENAI_MODEL`.
- Pagamenti: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`; configura un webhook su `/api/webhooks/stripe` per customer.subscription.created/updated/deleted e invoice.payment_failed/paid.
- Venditore e documenti: `FANTAHUB_LEGAL_NAME`, `FANTAHUB_PRIVACY_EMAIL`, `FANTAHUB_LEGAL_ADDRESS`, `FANTAHUB_TERMS_URL`, `FANTAHUB_PRIVACY_URL`.

Checkout resta bloccato finché non sono presenti tutte le chiavi e le informazioni legali. I prezzi iniziali proposti sono €2,99/mese Individuale e €5,99/mese Lega, modificabili con le variabili in centesimi. Non sono un'approvazione commerciale o fiscale: il titolare deve validarli prima di incassare.

## Avvio

1. Configura un database PostgreSQL dedicato.
2. Applica `web/server/schema.sql`.
3. Imposta `FANTAHUB_DATABASE_URL`.
4. Avvia `node web/server/index.js`.
5. Apri la porta HTTP configurata (default 3100).

Variabili opzionali: `PORT`, `FANTAHUB_PORT`, `FANTAHUB_APP_ORIGIN`, `NODE_ENV=production`, `PGSSL=require`.

## Verifiche

Il workflow GitHub Actions `FantaHub Web Check` controlla la sintassi del backend e del frontend e avvia test d'integrazione con PostgreSQL 16: registrazione, protezione CSRF, isolamento tra account, recupero email non configurato, cambio password, cancellazione account e trasferimento proprietà, import batch con rollback, plusvalenza, accesso Premium, report, simulatore scambi, audit e missioni Legends idempotenti.

## Funzioni e limiti prima della pubblicazione

- La personalizzazione salva simbolo, colori e motivo della maglia con anteprima casa/trasferta; non è ancora disponibile l'upload di stemmi o immagini kit personalizzate.
- Le tre missioni base Legends restano gratuite; le missioni avanzate (imbattibilità, vittorie, trasferta, podio, attacco, difesa e scambi) e i report giornata su richiesta richiedono Premium Lega. Rivalità, eventi speciali e report automatici programmati non sono ancora attivi.
- Checkout e incassi restano disattivati finché non vengono configurati Stripe, webhook, mittente email e dati legali del venditore. I prezzi nel codice sono proposte da confermare, non un listino già attivo. Le funzioni gratuite principali restano utilizzabili.
- L'importazione delle rose valida tutte le righe prima della sostituzione, rifiuta duplicati e registra le righe rimosse/aggiunte nello storico delle modifiche.

## Limiti da completare prima di una beta pubblica

- Test aggiuntivi su più leghe e su tutti i ruoli (la suite attuale verifica già l'isolamento tra un membro e un account esterno).
- Configurazione e test reali di Resend per verifica email e recupero password.
- Backup automatici PostgreSQL e prova documentata di ripristino.
- Informativa privacy, termini, contatti del titolare e procedure GDPR con dati reali.
- Revisione finale di tutte le autorizzazioni, soprattutto sui flussi amministrativi e sulla gestione dei dati personali.
- Configurazione del provider AI, budget API, test di costo e di isolamento prima di attivare il Coach.
- Configurazione dell'account Stripe e del portale clienti; validazione dei prezzi, rinnovi, cancellazione, IVA e rimborsi da parte del titolare.
- Revisione di sicurezza e test di carico prima dell'apertura pubblica.
Non inserire credenziali Leghe.it o chiavi segrete nel repository o nelle chat.


### Codici regalo Premium
Impostare `FANTAHUB_ADMIN_EMAILS` con l'indirizzo email dell'account amministratore FantaHub (più indirizzi separati da virgola, se necessario). Nella pagina Premium l'amministratore può creare codici regalo da 1 a 24 mesi, con limite di utilizzi e scadenza del codice configurabili. Il codice sblocca tutte le funzioni Premium per l'account che lo riscatta; è utilizzabile una sola volta per account. Il token completo viene mostrato solo al momento della creazione, nel database viene conservato esclusivamente il suo hash. I codici possono essere disattivati dall'amministratore. Il riscatto non crea pagamenti né abbonamenti Stripe.
