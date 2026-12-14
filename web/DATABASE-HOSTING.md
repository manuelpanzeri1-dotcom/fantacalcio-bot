# Hosting database FantaHub senza costi iniziali

## Scelta importante

**Non usare Render Free Postgres per i dati reali di FantaHub.** Il database gratuito Render scade 30 giorni dopo la creazione, resta recuperabile per altri 14 giorni solo con upgrade e non supporta backup. Anche il servizio web gratuito va considerato una soluzione di lancio: si spegne dopo 15 minuti senza traffico e può richiedere circa un minuto per riattivarsi.

Fonti ufficiali:
- [Render: limiti dei servizi gratuiti](https://render.com/docs/free)
- [Neon: piano Free e limiti aggiornati](https://neon.com/blog/neon-free-plan-1-gb-per-project)
- [Neon FAQ: scale-to-zero e limiti Free](https://neon.com/faqs)

Il piano web gratuito Render non offre cron job o worker separati e può spegnersi tra una richiesta e l'altra. Un timer Node interno non garantisce quindi l'avanzamento delle giornate quando il servizio è addormentato. Per una vera simulazione automatica a orari prestabiliti servirà un scheduler esterno affidabile e autenticato; non è configurato in questa versione.

## Database consigliato per la fase iniziale

Neon Free è una scelta compatibile con il driver PostgreSQL già usato da FantaHub:
- 1 GB di storage per progetto.
- 100 CU-hours per progetto al mese.
- 5 GB di egress al mese.
- Compute che va in scale-to-zero dopo inattività e riparte alla prima query.
- Nessuna carta di credito richiesta per il piano Free.
- Finestra di ripristino istantaneo limitata: non sostituisce un backup esterno periodico.

Questi limiti sono adatti a una prima fase con traffico contenuto, non sono una promessa di capacità illimitata. Monitorare consumo, spazio e sospensioni. Se il traffico cresce, valutare un piano a consumo o un database con backup gestiti.

## Configurazione

1. Crea un progetto Neon separato per preview e produzione. Non riutilizzare il database del bot WhatsApp.
2. Crea un ruolo dedicato all'applicazione e copia la connection string PostgreSQL pooled di Neon.
3. Imposta in Render:
   - `FANTAHUB_DATABASE_URL`: connection string pooled del progetto/branch corretto.
   - `PGSSL=require`.
   - `FANTAHUB_APP_ORIGIN`: URL pubblico effettivo del servizio.
4. Non inserire mai connection string, password o token in GitHub, nei file del repository o nelle chat.
5. Avvia prima il servizio preview e controlla `/api/health/ready`. Solo dopo il collaudo si potrà collegare il database di produzione.
6. Prima di ogni migrazione importante, esporta un backup PostgreSQL e verifica che sia possibile ripristinarlo in un database separato.

Per l'applicazione Render si può usare la connection string pooled indicata da Neon. Per `pg_dump` e `pg_restore`, usare invece la connection string **direct** del database, perché gli strumenti di backup/ripristino richiedono una sessione PostgreSQL diretta. Non incollare mai le stringhe nei log o nel repository.

## Migrazione senza toccare il database sorgente

Eseguire questa procedura solo se il database attuale è un Render Free Postgres o non offre persistenza/backup adeguati. Creare prima un database Neon vuoto e conservare il sorgente intatto.

Da PowerShell, con PostgreSQL client tools installati:

```powershell
$env:SOURCE_DATABASE_URL = 'CONNECTION_STRING_SORGENTE'
$env:TARGET_DATABASE_URL = 'CONNECTION_STRING_NEON'
pg_dump $env:SOURCE_DATABASE_URL --format=custom --no-owner --no-acl --file=fantahub-backup.dump
pg_restore --dbname=$env:TARGET_DATABASE_URL --no-owner --no-acl --exit-on-error .\fantahub-backup.dump
```

- Non usare `--clean` e non sovrascrivere il database sorgente.
- Il target deve essere un database nuovo e vuoto.
- Dopo il restore, confrontare conteggi di utenti, leghe, rose, transazioni, profili Legends e stagioni.
- Provare `/api/health/ready` con il target in ambiente preview prima di aggiornare `FANTAHUB_DATABASE_URL` sul servizio definitivo.
- Conservare il file dump in un luogo privato e cancellarlo in modo sicuro quando backup e restore sono stati verificati. Non caricarlo nel repository.

## Stato

- Il codice usa PostgreSQL standard e resta provider-agnostico.
- Il blueprint Render non crea un database Render gratuito: richiede `FANTAHUB_DATABASE_URL` come secret esterno.
- Non è stata eseguita alcuna migrazione del database esistente e non è stata modificata alcuna connection string.
- La verifica del provider e del piano del database attualmente collegato resta un controllo obbligatorio prima del deploy definitivo.
