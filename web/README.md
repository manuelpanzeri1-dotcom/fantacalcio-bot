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
- Gestione squadre, rinomina, stemma emoji e colori principali/secondari salvati nel database, inviti e importazione di file XLSX/XLS/CSV.
- Legends Beta con missioni automatiche basate sui risultati e sul mercato, XP, livelli, trofei, classifica e soprannome personale. Missioni attive: prima vittoria, tre vittorie consecutive e prima plusvalenza positiva.
- Analisi comparativa delle rose con conteggio per ruolo, crediti investiti e calciatori a costo zero, usando esclusivamente i dati caricati.
- Interfaccia responsive, con navigazione ottimizzata per telefono.

## Dati e permessi

- I dati sono separati per lega e ogni lettura richiede un account membro della lega.
- Solo proprietario e amministratori possono importare dati o modificare rose, calendario, classifica e mercato.
- Modifiche manuali, importazioni e movimenti di mercato che cambiano le rose generano un registro di audit in `fantahub.roster_changes`, consultabile nell'area Mercato.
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

Il workflow GitHub Actions `FantaHub Web Check` controlla la sintassi del backend e del frontend e avvia test d'integrazione con PostgreSQL 16: registrazione, protezione CSRF, isolamento tra account, import batch con rollback, plusvalenza, audit e missioni Legends idempotenti.

## Funzioni e limiti prima della pubblicazione

- La personalizzazione delle squadre salva simbolo e due colori nel database; non è ancora un sistema di upload di stemmi o kit grafici.
- Legends Beta include le tre missioni indicate sopra. Report automatici avanzati, rivalità, eventi speciali e Coach AI non sono ancora attivi. Le missioni non usano infortuni, titolarità o statistiche esterne.
- Premium e pagamenti sono disattivati. Non esistono prezzi, prove gratuite o rinnovi attivi. Il piano individuale potrà essere proposto solo con Coach AI reale, analisi e simulazioni verificate; il piano lega solo con Legends automatica completa. Le funzioni gratuite principali resteranno utilizzabili.
- L'importazione delle rose valida tutte le righe prima della sostituzione, rifiuta duplicati e registra le righe rimosse/aggiunte nello storico delle modifiche.

## Limiti da completare prima di una beta pubblica

- Test aggiuntivi con più leghe, ruoli e permessi (la suite attuale verifica già l'isolamento tra un membro e un account esterno).
- Verifica del flusso di importazione rose su un database di prova, inclusi rollback, duplicati e storico modifiche.
- Verifica dei permessi con account membro e amministratore su tutte le API di scrittura.
- Configurazione e test di verifica email, recupero password e procedura di cancellazione account.
- Backup automatici PostgreSQL e prova documentata di ripristino.
- Informativa privacy, termini di servizio, contatti del titolare e procedure GDPR prima dell'apertura pubblica.
- Gestione ruoli amministratore da interfaccia e storico/audit completo di ogni modifica.
- Backup e ripristino, verifica email, recupero password, privacy policy e termini.
- Integrazione AI solo dopo aver configurato un provider, quote e isolamento dei dati. Non mostrare consigli AI fittizi o statistiche non presenti nelle fonti.
- Verifica completa di sicurezza e permessi prima di aprire il servizio a utenti esterni.
- Configurazione di un provider di pagamento solo dopo avere definito prezzo, valore effettivo, rinnovi, cancellazione e rimborsi. Fino ad allora nessun acquisto deve essere possibile.
- Pubblicazione di privacy policy e termini definitivi con i dati reali del titolare del servizio.

Non inserire credenziali Leghe.it o chiavi segrete nel repository o nelle chat.
