# Fantafulcho Bot & FantaHub

Questo repository contiene due prodotti distinti:

## Bot WhatsApp Fantafulcho
Il bot WhatsApp per la lega Fantafulcho. Il codice e i deploy del bot restano separati dal nuovo sito FantaHub.

## FantaHub Web 2.0
Applicazione web multi-lega per analisi, gestione e strategia del fantacalcio, con Legends Manager come gioco manageriale multiplayer indipendente.

- Documentazione prodotto: [web/README.md](./web/README.md)
- Specifica completa e blocchi di rilascio: [web/PRODUCT-SPEC-2.0.md](./web/PRODUCT-SPEC-2.0.md)
- Checklist deploy: [web/DEPLOYMENT_CHECKLIST.md](./web/DEPLOYMENT_CHECKLIST.md)
- Hosting database: [web/DATABASE-HOSTING.md](./web/DATABASE-HOSTING.md)
- Backend: `web/server/index.js`
- Frontend: `web/index.html`

Lo sviluppo FantaHub 2.0 e la rifinitura visuale avvengono sul branch isolato `rebuild/fantahub-visual-finish` (base funzionale: `rebuild/fantahub-2-real-product`). Non modifica il bot WhatsApp, il sito esistente o il database in produzione. Il deploy definitivo non è stato eseguito: seguire i blocchi di rilascio prima di pubblicare.

Per la preview isolata e lo scheduler Legends, consultare [web/PREVIEW-SETUP.md](./web/PREVIEW-SETUP.md). I segreti e il database di produzione non vanno riutilizzati nella preview.
