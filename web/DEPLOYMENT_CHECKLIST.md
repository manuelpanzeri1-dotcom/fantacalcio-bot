# FantaHub: checklist prima del deploy unico

Questa checklist è il passaggio finale di configurazione. Il codice non contiene segreti e non deve contenerli.

## Backup e restore
- La CI esegue `pg_dump` e `pg_restore` su PostgreSQL 16 e confronta i conteggi delle tabelle principali dopo il ripristino.
- Questo prova il formato e la procedura su un database di test, non crea backup del database reale. Prima del deploy definitivo serve comunque un backup del database collegato e una prova di ripristino su un target separato.

## Pubblicazione legale
- Il blueprint imposta `FANTAHUB_LEGAL_PUBLISHED=false`: le registrazioni pubbliche restano bloccate finché titolare, indirizzo, contatto privacy, termini e informativa non sono completati e verificati.
- L'email amministratore configurata può creare l'account di setup; gli altri nuovi account ricevono un messaggio di registrazioni non ancora aperte.
- Solo dopo la revisione dei testi pubblicati impostare `FANTAHUB_LEGAL_PUBLISHED=true`. I pagamenti restano comunque bloccati finché non sono completati Stripe e tutti i requisiti commerciali.

## Database persistente
- Non collegare i dati reali a Render Free Postgres: scade dopo 30 giorni e non offre backup. Seguire [DATABASE-HOSTING.md](./DATABASE-HOSTING.md) e usare un PostgreSQL persistente esterno, per esempio Neon Free nella fase iniziale.
- Verificare il provider e il piano effettivi dietro `FANTAHUB_DATABASE_URL`. La stringa non va condivisa in chat o committata.
- Preview e produzione devono usare database/branch separati; eseguire backup e prova di restore prima di migrazioni importanti.

## Prezzi e checkout
- Non esistono prezzi predefiniti: l'interfaccia deve mostrare `Prezzo da definire` finché gli importi non sono approvati.
- Dopo l'approvazione, configurare `FANTAHUB_INDIVIDUAL_PRICE_CENTS`, `FANTAHUB_LEAGUE_PRICE_PER_PARTICIPANT_CENTS` e `FANTAHUB_COMPLETE_PRICE_PER_PARTICIPANT_CENTS` in centesimi di euro.
- Premium Lega e Pro sono tariffati per partecipante e richiedono almeno €1 per partecipante. Il checkout usa la quantità dei partecipanti rilevata al momento dell'attivazione.
- Non attivare checkout finché titolare, privacy, termini, webhook Stripe, prezzi e condizioni di rinnovo non sono stati completati e verificati.

## Promozione di lancio
- Impostare `FANTAHUB_FREE_LAUNCH=true` su Render per aprire la promozione.
- Impostare `FANTAHUB_ADMIN_EMAILS` con l'email esatta dell'account che gestirà i codici regalo Premium. Separare più indirizzi con virgole.
- Solo gli account creati mentre la variabile è `true` ricevono accesso completo gratuito per 12 mesi dalla registrazione. Gli account già esistenti non vengono inclusi retroattivamente.
- Ogni account ha una scadenza personale salvata in `fantahub.users.launch_access_until`; alla scadenza non viene creato alcun abbonamento e non parte alcun addebito.
- Quando si decide di chiudere le iscrizioni promozionali, impostare `FANTAHUB_FREE_LAUNCH=false`. Gli account già ammessi mantengono l'accesso fino alla propria scadenza.
- Durante la promozione il checkout Stripe è bloccato dal backend. I limiti AI (20 richieste/account/giorno e limite globale configurabile) restano attivi.

## Servizi esterni da configurare
1. PostgreSQL di produzione: database dedicato e backup automatici con prova di ripristino.
2. Email transazionali: Mailjet configurato con `MAILJET_API_KEY`, `MAILJET_SECRET_KEY` e `MAILJET_FROM_EMAIL` corrispondente a un mittente verificato nel pannello Mailjet (`FANTAHUB_EMAIL_FROM` resta un fallback per il mittente). Resend resta un fallback opzionale e richiede `FANTAHUB_EMAIL_FROM`.
3. OpenAI API: API key con budget/limite di spesa configurato. Il Coach usa solo i dati della lega selezionata.
4. Stripe: account del titolare, modalità test prima di live, prezzi mensili, customer portal abilitato, termini/URL informativa e webhook su `/api/webhooks/stripe`. Se il titolare ha meno di 18 anni, Stripe richiede un genitore/tutore legale come titolare dell'account prima di accettare pagamenti; in Italia richiede inoltre codice fiscale, indirizzo fisico, documento valido e coordinate bancarie ([età](https://support.stripe.com/questions/age-requirement-to-create-a-stripe-account?locale=it-IT), [requisiti Italia](https://support.stripe.com/questions/stripe-in-italy?locale=it-IT)).
5. Render: variabili da `.env.example`, `NODE_ENV=production`, `PGSSL=require` e `FANTAHUB_APP_ORIGIN` corretto. Il blueprint usa `/api/health/ready`, che verifica anche PostgreSQL e lo schema richiesto.

## Webhook Stripe
Configurare gli eventi:
- `customer.subscription.created`
- `customer.subscription.updated`
- `customer.subscription.deleted`
- `invoice.payment_failed`
- `invoice.paid`

## Controlli prima di attivare gli incassi
- Completare e pubblicare privacy policy e termini, con titolare e contatti reali.
- Validare prezzi, rinnovi, cancellazione, IVA e rimborsi.
- Eseguire un acquisto e una cancellazione in modalità test.
- Verificare email di registrazione, verifica indirizzo e recupero password.
- Verificare che un account registrato durante il lancio acceda a Coach, simulatore, Legends avanzata e report fino alla propria scadenza.
- Verificare che un account preesistente non riceva la promozione e che il checkout Stripe resti bloccato mentre `FANTAHUB_FREE_LAUNCH=true`.
- Verificare webhook duplicati, pagamenti falliti e cancellazione.
- Configurare backup e testare un ripristino reale.
- Eseguire revisione di sicurezza e test di carico prima dell'apertura pubblica.

## Prezzi proposti
- Pro resta disattivato finché `FANTAHUB_PRO_ENABLED=true`; attivarlo solo nella fase successiva al lancio Premium.
I valori di esempio in `.env.example` sono €2,99/mese Individuale, €5,99 per partecipante/mese Lega e €1,49 per partecipante/mese Pro. Non sono default applicati dal backend e non vengono caricati automaticamente su Render: il backend usa zero finché i valori non vengono configurati esplicitamente. Pro combina i due piani: tutti i membri ricevono Individual Premium anche nelle altre leghe, mentre gli strumenti condivisi restano attivi nella lega pagante. La quantità Stripe viene aggiornata al variare dei membri. Sono proposte iniziali da approvare, non un listino definitivo.

- Testare creazione, riscatto, limite utilizzi, doppio riscatto e revoca dei codici regalo Premium.
