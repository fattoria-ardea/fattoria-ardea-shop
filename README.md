# La Fattoria di Ardea — base e-commerce

Questa cartella trasforma la demo HTML in una prima applicazione web con backend, checkout Stripe ospitato e registrazione ordini SQLite.

## Avvio in locale

Requisiti: Node.js 20 o superiore.

```bash
cp .env.example .env
npm install
npm run dev
```

Apri http://localhost:3000. Senza chiavi Stripe il sito si avvia, ma il pagamento rimane disabilitato intenzionalmente.

## Configurazione pagamenti

1. Crea/attiva un account Stripe intestato all'attività e completa la verifica richiesta da Stripe.
2. Inserisci `STRIPE_SECRET_KEY` e `STRIPE_WEBHOOK_SECRET` nel pannello variabili ambiente del provider di hosting (non inserire mai le chiavi nel file HTML o nel repository).
3. Configura l'endpoint webhook `https://DOMINIO/api/stripe-webhook` in Stripe e abilita almeno `checkout.session.completed`, `checkout.session.async_payment_succeeded` e `checkout.session.async_payment_failed`.
4. Imposta `PUBLIC_BASE_URL`, `LOCAL_DELIVERY_CAPS` e `STRIPE_SHIPPING_COUNTRIES=IT`. Per non applicare una spedizione gratuita non voluta, crea prima in Stripe una tariffa di spedizione con importo e regole concordati, quindi inserisci il relativo ID in `STRIPE_SHIPPING_RATE_ID`. Il checkout resta disabilitato finché la tariffa non è configurata.
5. Esegui un ordine di prova in modalità test Stripe prima di passare alle chiavi live.

## Cosa fa questa versione

- Catalogo e prezzi verificati nuovamente lato server: il browser non può decidere il prezzo pagato.
- Carrello conservato nel browser tramite localStorage.
- Checkout Stripe ospitato, raccolta email, dati di fatturazione e indirizzo di spedizione.
- Controllo CAP per gli articoli marcati come consegna locale.
- Registrazione degli ordini e aggiornamento dello stato pagamento tramite webhook firmato.
- Rate limiting sulle API e header di sicurezza HTTP.

## Prima della pubblicazione: attività obbligatorie

- **Prezzi e disponibilità:** verificare ogni prezzo, descrizione, peso, aliquota IVA, disponibilità e categoria; modificare il catalogo in `server.js` e la vetrina in `index.html` in modo coerente.
- **Consegne:** spedizione nazionale Italia predisposta. Definire e creare in Stripe la tariffa effettiva (costo, eventuale soglia gratuita e tempi), poi valorizzare `STRIPE_SHIPPING_RATE_ID`. Definire corriere, resi per prodotti deperibili e procedura per ordini misti. I CAP per i prodotti locali restano volutamente non configurati finché l'azienda non conferma le zone; il CAP inserito dal cliente è un controllo preliminare, da verificare sempre sull'indirizzo raccolto da Stripe prima di evadere.
- **Abbonamenti orto:** in questa base il piano mensile incassa la prima quota come pagamento singolo; non crea rinnovi automatici. Per rinnovi ricorrenti serve Stripe Billing e una gestione di cancellazioni, rinnovi e comunicazioni.
- **Area webcam:** il vecchio codice demo permissivo è stato disattivato. Non pubblicare un flusso video privato senza autenticazione server-side e autorizzazione degli abbonati.
- **Richieste didattiche:** il form originario mostra ancora una conferma dimostrativa e non salva/invia richieste. Collegarlo a un endpoint e-mail/CRM prima di pubblicare.
- **Pagine legali:** completare e pubblicare dati identificativi dell'impresa, condizioni generali di vendita, privacy e cookie policy, diritto di recesso/eccezioni applicabili, garanzia legale, modalità di reclamo e informazioni precontrattuali. Farle verificare da un professionista; non sono incluse perché mancano i dati societari e le condizioni effettive.
- **Adempimenti fiscali/alimentari:** verificare con commercialista/consulente gli aspetti IVA, corrispettivi/fatturazione, etichettatura, tracciabilità e requisiti specifici dei prodotti alimentari e della vendita a distanza.
- **Operatività:** configurare dominio e HTTPS, backup del database, monitoraggio, email transazionali, procedura di rimborso e accesso amministrativo protetto. Il database SQLite è adatto a un'installazione semplice; per hosting multiistanza usare PostgreSQL.

## Nota sullo stato

È una base tecnica funzionante per il flusso di checkout, non una certificazione di conformità né un negozio già pronto a incassare: finché non vengono inserite le chiavi Stripe, verificati prezzi/consegne e completati gli obblighi informativi, il checkout resta correttamente bloccato o non pronto per il pubblico.

## Hosting consigliato: Railway (da confermare)

Per questa applicazione Node.js con database SQLite, Railway è una scelta semplice perché supporta servizi Node, volumi persistenti e una regione europea (EU West / Amsterdam). Procedura proposta:

1. Crea un progetto Railway e collega un repository GitHub contenente questa cartella (oppure carica il progetto tramite CLI).
2. Crea un servizio Node.js con comando di avvio `npm start`.
3. Seleziona la regione `EU West (Amsterdam)`.
4. Aggiungi un Volume al servizio e montalo in `/data`.
5. Imposta `DB_FILE=/data/data.sqlite` nelle variabili ambiente, così il database ordini resta sul volume anche dopo i deploy.
6. Inserisci le altre variabili da `.env.example` nel pannello Variables. Non caricare mai un `.env` con segreti su GitHub.
7. Configura il dominio e HTTPS, quindi imposta `PUBLIC_BASE_URL` con l'URL definitivo.
8. Verifica `/api/health`, configura il webhook Stripe su `/api/stripe-webhook` e fai un ordine di prova in modalità test.

Il piano Railway Hobby ha un minimo mensile di 5 USD e fattura le risorse/lo storage in base all'utilizzo; verifica il costo aggiornato prima dell'attivazione. La regione e i volumi dipendono dalle opzioni disponibili nel progetto al momento della creazione.

Alternativa: Render, con un web service a pagamento e un persistent disk. Il filesystem standard dei servizi Render è effimero: il database SQLite deve risiedere nel percorso montato sul disco persistente.
