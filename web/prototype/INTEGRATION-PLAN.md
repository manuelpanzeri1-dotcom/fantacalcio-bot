# FantaHub 2.0 + Legends Manager — piano di integrazione

Stato: analisi del codice esistente completata, nessuna modifica al sito pubblicato e nessuna modifica al bot WhatsApp.

## Rami e perimetro

- Base applicativa letta: `feature/fantafulcho-web-v1`.
- Prototipo grafico isolato: `prototype/fantahub-premium`.
- Il ramo WhatsApp `feature/fantafulcho-v2-prep` è fuori perimetro e non va modificato.
- Il prototipo statico non è collegato a database, login, API o Leghe.it. Tutti i dati che mostra sono dimostrativi.

## Cosa esiste già nel codice applicativo

L'interfaccia attuale è una SPA concentrata in `web/index.html`, con logica aggiuntiva in `web/command-center.js` e stile in `web/command-center.css`. Il backend è in `web/server/index.js` e usa PostgreSQL.

Nel frontend sono presenti funzioni/pagine per:
- accesso, registrazione, sessione e gestione account;
- creazione/selezione lega e caricamento dati;
- dashboard;
- rose, listone e modifica giocatori;
- classifica e calendario/match center;
- mercato e importazioni;
- FantaRadar e studio avversario;
- formazione consigliata;
- Premium, Legends Manager e impostazioni lega;
- personalizzazione identità della squadra.

Nel backend sono presenti percorsi per health check, autenticazione, sessioni, verifica email, recupero password, account, leghe, player-photo e billing. Nel codice sono inoltre presenti riferimenti al simulatore scambi e a funzionalità AI/report. La presenza del codice non equivale a una verifica end-to-end: ogni funzione dovrà superare test reali prima di essere dichiarata pronta.

## Mappa del nuovo prodotto

| Nuova area | Base da recuperare | Intervento |
|---|---|---|
| FantaHub Home | dashboard e dati lega | nuovo layout, widget e stati vuoti/errore |
| Rosa | roster, listone, editor giocatore | schede giocatore, filtri, ruoli ufficiali, storico |
| Formazione | generatore formazione | campo interattivo, panchina, alternative e motivazioni |
| Avversari | opponent study e FantaRadar | scouting con provenienza e campione dati |
| Match center | calendario, risultati e statistiche | separare dati ufficiali, provvisori e proiezioni |
| Data Lab | analisi e statistiche | grafici e confronti con filtri |
| Leghe e account | login, leghe, inviti, import | onboarding e connessione/import assistito |
| Legends Manager | area Legends attuale | prodotto separato, dati e progressione indipendenti |

## Regole dati non negoziabili

1. Il listone ufficiale importato è la fonte canonica per identità, ruolo, squadra e quotazione quando previsto.
2. Non dedurre o correggere automaticamente il ruolo di un calciatore da una fonte secondaria.
3. Dati mancanti o in conflitto devono essere mostrati come tali, con fonte e ultimo aggiornamento.
4. Distinguere sempre dato ufficiale, dato importato, stima e simulazione.
5. Le azioni non supportate da un'integrazione autorizzata non devono mostrare un falso esito positivo.
6. Il prototipo non deve mai essere scambiato per dati live.

## Sequenza di lavoro

### Fase 1 — fondamenta visuali e navigazione
- Estrarre il design system dal prototipo in CSS modulare.
- Stabilire componenti condivisi: sidebar desktop, bottom navigation mobile, header, cards, tabelle, filtri, stati di caricamento/errore/vuoto.
- Rendere coerenti tutte le pagine e i breakpoint.
- Testare navigazione e accessibilità da mobile e desktop.

### Fase 2 — collegamento dati FantaHub
- Riutilizzare le API e i servizi già presenti invece di riscriverli alla cieca.
- Collegare prima account, lega attiva, dashboard e rose.
- Poi classifica, calendario, formazione, avversari e statistiche.
- Mantenere import preview, validazione, conferma e possibilità di recupero.

### Fase 3 — Legends Manager separato
- Definire un'area prodotto distinta con navigazione e identità proprie.
- Separare progressione, valuta, trasferimenti e giocatori virtuali dai dati ufficiali della lega.
- Realizzare prima un ciclo di gioco piccolo ma completo e testabile; solo dopo estendere simulazione live, mondo persistente e multiplayer.

### Fase 4 — test e rilascio
- Test automatici API e integrazione.
- Test manuali su Android, iOS e desktop.
- Verifica permessi, dati vuoti, import errati, conflitti, sessioni scadute e indisponibilità del backend.
- Deploy solo dopo approvazione esplicita e checklist superata.

## Criteri di accettazione minimi

- Nessun pulsante decorativo presentato come azione funzionante.
- Nessun dato dimostrativo mescolato con dati della lega.
- Nessun ruolo giocatore inventato o sovrascritto senza conferma.
- Ogni pagina deve avere stati caricamento, errore, vuoto e contenuto.
- Layout e azioni essenziali utilizzabili da smartphone senza scroll orizzontale globale.
- Legends Manager non deve modificare automaticamente rose o operazioni della lega reale.

## Prossimo incremento tecnico

Il primo collegamento da realizzare è il flusso autenticato **login → selezione lega → dashboard reale → rosa reale**. È il nucleo che permette di trasformare il prototipo in prodotto senza costruire una seconda applicazione scollegata.
