# FantaHub Web

Piattaforma web multi-lega per gestire un campionato di fantacalcio. Il bot WhatsApp resta separato e non viene modificato da questo progetto.

## Funzioni presenti

- Dashboard con posizione, punti, fantapunti, prossima giornata, risultati e riepiloghi.
- Gestione rose per squadra, con ruoli P/D/C/A e prezzi in crediti interi.
- Modifica manuale delle rose: aggiunta, modifica e rimozione dei calciatori.
- Classifica con posizione, punti, fantapunti, partite giocate, vittorie, pareggi, sconfitte, gol fatti/subiti, differenza reti e forma recente.
- Modifica manuale di posizione, punti e fantapunti con creazione di uno snapshot storico.
- Calendario diviso per giornata, filtro giornata, inserimento partite, modifica risultati e cancellazione.
- Mercato con acquisti, scambi, svincoli e plusvalenze; le operazioni che modificano la rosa aggiornano i dati condivisi.
- Centro analisi con strumenti equivalenti alle funzioni statistiche del bot: classifica, rose, calendario, ultimi risultati, attacco, difesa, forma, confronto, giornata e stato della lega.
- Gestione squadre, rinomina, stemma emoji e colori principali/secondari salvati nel database, inviti e importazione di file XLSX/XLS/CSV.
- Interfaccia responsive, con navigazione ottimizzata per telefono.

## Dati e permessi

- I dati sono separati per lega e ogni lettura richiede un account membro della lega.
- Solo proprietario e amministratori possono importare dati o modificare rose, calendario, classifica e mercato.
- Le modifiche manuali alle rose generano un registro di audit in `fantahub.roster_changes`.
- Le modifiche manuali alla classifica creano nuovi snapshot, senza sovrascrivere quelli precedenti.
- Prezzi di acquisto e crediti sono gestiti come numeri interi.
- Non è prevista alcuna integrazione automatizzata con Leghe Fantacalcio: il servizio ha negato l'autorizzazione. I dati vanno importati da file o aggiornati manualmente.

## Avvio

1. Configura un database PostgreSQL dedicato.
2. Applica `web/server/schema.sql`.
3. Imposta `FANTAHUB_DATABASE_URL`.
4. Avvia `node web/server/index.js`.
5. Apri la porta HTTP configurata (default 3100).

Variabili opzionali: `PORT`, `FANTAHUB_PORT`, `FANTAHUB_APP_ORIGIN`, `NODE_ENV=production`, `PGSSL=require`.

## Verifiche

Il workflow GitHub Actions `FantaHub Web Check` controlla la sintassi JavaScript del backend e del frontend e la presenza dello schema.

## Funzioni e limiti prima della pubblicazione

- La personalizzazione delle squadre salva simbolo e due colori nel database; non è ancora un sistema di upload di stemmi o kit grafici.
- La pagina Legends resta una presentazione: missioni, XP, trofei e Coach AI non sono ancora funzioni attive.
- I piani Premium e i pagamenti non sono attivi; non sono presenti prezzi ufficiali né addebiti.
- L'importazione delle rose valida tutte le righe prima della sostituzione, rifiuta duplicati e registra le righe rimosse/aggiunte nello storico delle modifiche.

## Limiti da completare prima di una beta pubblica

- Test end-to-end con database PostgreSQL reale e account di più leghe.
- Verifica del flusso di importazione rose su un database di prova, inclusi rollback, duplicati e storico modifiche.
- Verifica dei permessi con account membro e amministratore su tutte le API di scrittura.
- Configurazione e test di verifica email, recupero password e procedura di cancellazione account.
- Backup automatici PostgreSQL e prova documentata di ripristino.
- Informativa privacy, termini di servizio, contatti del titolare e procedure GDPR prima dell'apertura pubblica.
- Importazione batch realmente atomica per più file in un'unica operazione.
- Gestione ruoli amministratore da interfaccia e storico/audit completo di ogni modifica.
- Backup e ripristino, verifica email, recupero password, privacy policy e termini.
- Integrazione AI solo dopo aver configurato un provider, quote e isolamento dei dati.
- Verifica completa di sicurezza e permessi prima di aprire il servizio a utenti esterni.

Non inserire credenziali Leghe.it o chiavi segrete nel repository o nelle chat.
