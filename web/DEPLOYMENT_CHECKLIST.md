# FantaHub: checklist prima del deploy unico

Questa checklist è il passaggio finale di configurazione. Il codice non contiene segreti e non deve contenerli.

## Servizi esterni da configurare
1. PostgreSQL di produzione: database dedicato e backup automatici con prova di ripristino.
2. Resend: dominio mittente verificato, API key e mittente FantaHub.
3. OpenAI API: API key con budget/limite di spesa configurato. Il Coach usa solo i dati della lega selezionata.
4. Stripe: account del titolare, modalità test prima di live, prezzi mensili, customer portal abilitato, termini/URL informativa e webhook su `/api/webhooks/stripe`.
5. Render: variabili da `.env.example`, `NODE_ENV=production`, `PGSSL=require` e `FANTAHUB_APP_ORIGIN` corretto.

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
- Verificare che un account gratuito riceva 403 su Coach, simulatore e report Premium.
- Verificare webhook duplicati, pagamenti falliti e cancellazione.
- Configurare backup e testare un ripristino reale.
- Eseguire revisione di sicurezza e test di carico prima dell'apertura pubblica.

## Prezzi proposti
I default nel codice sono €2,99/mese Individuale e €5,99/mese Lega. Sono proposte iniziali da approvare, non un listino definitivo.
