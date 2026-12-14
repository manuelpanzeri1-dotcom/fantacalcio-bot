# Formati di importazione FantaHub

Questa guida descrive i tracciati riconosciuti dall'importatore. Il wizard mostra sempre un'anteprima e gli errori prima della conferma; la scrittura avviene in transazione e non deve lasciare importazioni parziali.

## File supportati

- Excel: `.xlsx` e `.xls`.
- CSV: UTF-8 o Windows-1252; il separatore viene riconosciuto tra punto e virgola, tabulazione, virgola e pipe.
- Un file può contenere più fogli. Se l'autodetect sceglie una categoria diversa da quella desiderata, selezionare il tipo corretto nel wizard.

## Rose

Colonne richieste:
- `Squadra` / `Nome squadra` / `team_name`
- `Giocatore` / `Nome giocatore` / `player`
- `Ruolo` / `role`

Colonna prezzo facoltativa: `Costo`, `Prezzo`, `Crediti` o `Price`.

Ruoli riconosciuti: `P` / Portiere, `D` / Difensore, `C` / Centrocampista, `A` / Attaccante. I prestiti possono indicare separatamente squadra proprietaria e squadra ricevente; se il file non chiarisce la direzione, l'importatore segnala il problema invece di inventarla.

## Listone

Colonne richieste:
- `Ruolo` / `R`
- `Nome` / `Giocatore`
- `Squadra` / `Club`

Quotazione facoltativa: `Qt.A`, `Quotazione`, `Prezzo`, `Costo` o `Qta`. È facoltativo anche `FVM`.

Ogni nuovo listone sostituisce il catalogo della stagione corrente. Per i giocatori già presenti nelle rose sincronizza il ruolo, ma non cambia squadra proprietaria, prezzo d'acquisto o movimenti di mercato.

## Classifica

Colonne richieste:
- posizione: `Posizione`, `Position`, `Rank`
- squadra: `Squadra`, `Nome squadra`, `Team`, `team_name`
- punti classifica: `Punti`, `Points`, `Punti lega`, `league_points`

Fantapunti e statistiche aggiuntive sono facoltativi. Sono riconosciuti anche `total_fantapoints`, `played`, `wins`, `draws`, `losses`, `goals_for`, `goals_against` e `goal_difference`.

## Calendario e risultati

Sono riconosciuti sia i fogli Leghe con intestazioni per giornata, sia i tracciati tabellari. Per questi ultimi sono supportati:
- giornata: `Giornata`, `Matchday`, `league_matchday`
- casa: `Squadra casa`, `Home`, `team_a`
- trasferta: `Squadra ospite`, `Away`, `team_b`
- reti: `Gol casa` / `goals_a` e `Gol trasferta` / `goals_b`

Il tipo **Calendario** conserva anche le partite senza risultato. Il tipo **Risultati** importa soltanto le partite che hanno entrambi i punteggi.

## Prima della conferma

1. Controllare che la stagione selezionata sia corretta.
2. Verificare che squadre, ruoli e prezzi siano allineati al file sorgente.
3. Controllare gli avvisi su nomi ripetuti, prestiti e righe incomplete.
4. Confermare solo dopo aver verificato l'anteprima.

FantaHub non accede automaticamente all'account Leghe.it e non chiede la password Leghe.it. L'importazione avviene solo tramite file forniti da un amministratore della lega. La compatibilità con un workbook preparato non certifica ogni variante di esportazione ufficiale: per il rilascio resta necessario il collaudo con un export autentico della lega.
