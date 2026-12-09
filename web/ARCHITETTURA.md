# FantaHub Web - architettura multi-lega

## Obiettivo prodotto
Piattaforma pubblica per fantallenatori. Ogni account può creare o partecipare a più leghe e seguire una o più squadre in ciascuna lega. Il bot WhatsApp resta un canale separato e, per ora, non viene modificato.

## Regola fondamentale: isolamento dei dati
Nessun dato di una lega deve essere visibile a un utente che non ne è membro. Ogni query applicativa deve essere vincolata all'identità autenticata e all'appartenenza alla lega. Non basta nascondere le pagine nel frontend.

## Modello dati proposto
- users: account, email normalizzata, password hash (mai password in chiaro), stato e date.
- leagues: nome, piattaforma di origine, stagione, impostazioni di gioco, proprietario, stato.
- league_members: utente, lega, ruolo (owner/admin/member), stato invito; unique (league_id,user_id).
- teams: squadre fantasy appartenenti a una lega e stagione.
- team_memberships: collega un utente a una o più squadre, consente più allenatori per squadra e un utente su più squadre.
- seasons: stagione e date, con vincolo di appartenenza alla lega.
- players: anagrafica normalizzata del calciatore, distinta dai dati di rosa.
- roster_entries: calciatore, squadra fantasy, ruolo, prezzo, stagione, validità temporale.
- matchdays e matches: calendario e risultati della lega.
- standings_snapshots e standings_rows: classifica importata con timestamp e storico.
- imports: file/importazione, tipo, checksum, stato, errori di validazione, autore e data. Conservare solo i dati normalizzati necessari, non il file originale per impostazione predefinita.
- transactions: scambi, svincoli, acquisti, crediti e storico con stato di conferma.
- ai_usage: conteggio e costi per utente/lega per applicare limiti trasparenti.

## Importazione
1. L'utente seleziona la lega e carica uno o più XLSX/CSV.
2. Il backend riconosce i fogli e mostra un'anteprima.
3. Controlla intestazioni, squadre duplicate, giocatori, ruoli, giornate, risultati e crediti.
4. L'utente conferma l'import.
5. Il backend salva tutto in una transazione; in caso di errore non lascia dati parziali.
6. Ogni import genera uno snapshot e un audit log. Reimportare lo stesso file non deve duplicare partite o rose.

## Account e sicurezza
- Autenticazione con provider affidabile oppure password hash Argon2id e sessioni server-side sicure.
- Cookie HttpOnly, Secure, SameSite; protezione CSRF dove necessaria.
- Rate limit su login, upload e AI.
- Validazione file e limiti di dimensione; niente esecuzione di macro o contenuti caricati.
- Autorizzazione server-side su ogni lettura/scrittura per league_id.
- Export e cancellazione dei dati dell'utente; privacy policy e termini prima del lancio pubblico.
- Nessuna richiesta o memorizzazione delle password Leghe.it. Integrazioni solo tramite API ufficiali/autorizzate.

## Piani
### Free
- Più leghe con limiti ragionevoli di squadre/importazioni.
- Dashboard, rose, classifica, calendario, risultati.
- Strumenti manuali di scambio e statistiche di base.
### Premium (da definire dopo misurazione dei costi)
- Maggiori limiti AI e analisi avanzate.
- Report e simulazioni aggiuntive.
- Storico esteso e strumenti evoluti.
Non attivare pagamenti finché non sono chiari costi AI/hosting, fiscalità, privacy, età minima e requisiti del provider. Non promettere funzioni premium prima che esistano.

## Fasi tecniche
1. UI e flusso di import con anteprima (prototipo iniziale presente).
2. Definizione schema PostgreSQL multi-tenant e migrazioni.
3. Backend API, autenticazione e autorizzazione.
4. Parser import robusto e test con esportazioni reali differenti.
5. Dashboard collegata a dati reali.
6. Riutilizzo sicuro delle funzioni AI del bot dietro API, con quote per utente.
7. Deploy su hosting gratuito e test privati.
8. Beta pubblica, osservabilità, backup, privacy e poi eventuale Premium.

## Stato
Solo prototipo frontend e lettura locale dimostrativa dei file. Non ci sono ancora account, database web, upload server-side, AI multi-tenant, pagamenti o sito pubblico. Nessun deploy del bot è stato eseguito da questo ramo.
