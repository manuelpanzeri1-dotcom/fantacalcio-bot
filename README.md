# FantaHub

Piattaforma web per gestire e analizzare le leghe di fantacalcio già esistenti, con **Legends Manager** come esperienza manageriale indipendente.

## Prodotto

- Frontend: `web/index.html`
- Backend API: `web/server/index.js`
- Schema PostgreSQL: `web/server/schema.sql`
- Specifica prodotto: [web/PRODUCT-SPEC-2.0.md](./web/PRODUCT-SPEC-2.0.md)
- Guida web: [web/README.md](./web/README.md)
- Configurazione preview: [web/PREVIEW-SETUP.md](./web/PREVIEW-SETUP.md)
- Checklist rilascio: [web/DEPLOYMENT_CHECKLIST.md](./web/DEPLOYMENT_CHECKLIST.md)

## Sviluppo

Il branch attivo di rifinitura è `rebuild/fantahub-visual-finish`. Il backend usa Node.js e PostgreSQL; per avvio locale:

```bash
npm ci
npm start
```

Per verificare sintassi e collegamenti frontend:

```bash
npm run check
```

## Sicurezza e rilascio

- Le credenziali e le stringhe di connessione si configurano nell'ambiente Render, mai nei file Git.
- La preview usa un database Neon separato e non deve condividere il database di produzione.
- Registrazioni pubbliche e pagamenti restano disattivati finché identità e documenti legali non sono verificati.
- Nessun deploy su produzione o merge su `main` viene eseguito prima del collaudo della preview.

Il vecchio codice del bot WhatsApp non fa parte del branch FantaHub.
