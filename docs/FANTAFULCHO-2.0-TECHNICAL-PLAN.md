# Fantafulcho 2.0 — Piano tecnico aggiornato

## Decisioni confermate

- Nessuna Coppa o competizione parallela: rimossa dal progetto.
- Gazzetta del Fulcho automatica dopo la conclusione di una giornata, con comando manuale.
- Quota AI: massimo 20 richieste per persona al giorno, conteggio persistente su PostgreSQL e reset a mezzanotte Europe/Rome.
- Bot gratuito: nessun servizio a pagamento obbligatorio e nessuna carta richiesta.
- Conservazione integrale delle funzioni e dei dati esistenti.

## Stato del codice

Branch di lavoro: `feature/fantafulcho-v2-prep`.

Il progetto conserva Baileys, PostgreSQL, sessione WhatsApp persistente, allowlist `bot_authorized_group`, `OWNER_JID`, rose, risultati, profili Legends, XP, missioni, trofei e report privati. Il monolite `index.js` resta entry point e le nuove funzioni sono raccolte in `src/fantafulcho-v2.js`, senza riscrivere il sistema esistente.

## Funzioni aggiunte nel branch

### Gazzetta del Fulcho
- `!giornale`: edizione completa dell'ultima giornata conclusa.
- `!pagelle`: voti editoriali automatici per squadra, dichiarati non ufficiali.
- `!mvp` e `!flop`: migliore e peggiore prestazione secondo criteri deterministici basati sul risultato.
- Invio automatico nel solo gruppo autorizzato dopo l'elaborazione di una giornata definitiva.
- Invii automatici registrati in `gazzetta_matchday_sends` per evitare duplicati dopo riavvii.
- Al primo avvio viene registrato uno storico di base delle giornate già concluse, evitando di pubblicare vecchie edizioni. Da quel momento ogni nuova giornata definitiva viene inviata una sola volta, anche se più giornate si concludono tra due controlli.

### Statistiche aggiuntive
- `!record`: record di gol segnati/subiti in una partita e statistiche complessive.
- `!casa`: classifica delle partite in casa.
- `!trasferta`: classifica delle trasferte.
- `!andamento Nome Squadra`: ultime 10 partite con risultato V/N/P.
- `!scontri Squadra 1 vs Squadra 2`: risultati diretti disponibili.

### Assistente AI opzionale
- `!domanda testo`: domanda libera in gruppo autorizzato o in chat privata, con priorità a calcio/fantacalcio ma utilizzabile anche per domande generali.
- `!analisirosa [squadra]`: analisi dei giocatori presenti nell'ultimo snapshot importato.
- Quota atomica persistente di 20 richieste per JID al giorno.
- Provider OpenAI-compatible configurabile tramite `AI_API_KEY` o `GROQ_API_KEY`, con `AI_API_URL` e `AI_MODEL` opzionali.
- Se non è configurata una chiave, il bot comunica chiaramente che l'AI è disattivata e tutte le altre funzioni continuano a funzionare.
- La disponibilità gratuita e le condizioni del provider dipendono dal servizio esterno scelto. Nessuna chiave viene generata o salvata dal codice.

## Compatibilità e sicurezza

1. Non cancellare o ricreare il database.
2. Non modificare `DATABASE_URL`, `OWNER_JID` o le credenziali WhatsApp.
3. Non alterare `whatsapp_auth`, `bot_authorized_group`, profili Legends o identificativi squadra.
4. Le nuove tabelle sono additive: `gazzetta_matchday_sends` e `ai_usage_daily`.
5. I messaggi di gruppo passano dal controllo del gruppo autorizzato.
6. In privato sono accettati soltanto `!help`, `!domanda` e `!analisirosa`; gli altri messaggi privati restano ignorati.
7. L'attivazione del gruppo è consentita soltanto al proprietario e da una chat di gruppo.
8. Le automazioni non devono inviare messaggi a gruppi diversi da quello autorizzato.
9. I dati non disponibili non vengono inventati. Le pagelle sono etichettate come valutazioni editoriali.
10. Nessun deploy viene avviato durante le modifiche.

## Workflow di pubblicazione

Il workflow `.github/workflows/fantafulcho-deploy.yml` è manuale e usa il branch selezionato in GitHub Actions (`github.ref`). Prima del deploy installa le dipendenze, lancia `npm run check` e verifica la presenza del secret `EZHST_TOKEN`. Solo se i controlli terminano correttamente avvia il deploy ReverHost. Dopo il deploy esegue un controllo HTTP sull'endpoint pubblico e fallisce se il servizio non torna disponibile entro circa due minuti.

Il workflow usa il secret già previsto `EZHST_TOKEN` e i riferimenti ReverHost esistenti. Non stampa né modifica credenziali.

## Limiti noti da non nascondere

- L'assistente AI non può rispondere finché non viene configurata una chiave valida di un provider compatibile. Il codice non crea account o chiavi per conto dell'utente.
- La quota di 20 è applicata dal database per JID e giorno italiano, ma i limiti gratuiti del provider sono separati.
- La classifica mostrata nella Gazzetta è calcolata sui risultati importati con 3 punti vittoria, 1 pareggio, differenza reti e gol fatti. Se la lega applica criteri ufficiali di spareggio differenti, la classifica ufficiale importata resta la fonte autorevole.
- Non è stata autorizzata alcuna integrazione non consentita con Leghe.it.

## Verifiche richieste prima di considerare concluso il rilascio

- Il workflow deve superare `npm ci` e `npm run check`.
- Dopo il deploy, verificare nel gruppo autorizzato `!help`, `!bot`, `!classifica`, `!giornale`, `!record`, `!missioni` e `!statistiche`.
- Verificare che un gruppo non autorizzato non riceva risposte o invii automatici.
- Verificare i report Legends in privato e l'invio della Gazzetta solo dopo una giornata completa.
- Verificare `!domanda` solo dopo aver configurato una chiave AI valida.
