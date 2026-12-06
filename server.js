import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import Stripe from 'stripe';
import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 3000);
const stripeKey = process.env.STRIPE_SECRET_KEY;
const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
const baseUrl = process.env.PUBLIC_BASE_URL;
const shippingRateId = process.env.STRIPE_SHIPPING_RATE_ID;
const stripe = stripeKey ? new Stripe(stripeKey) : null;
const db = new Database(process.env.DB_FILE || path.join(__dirname, 'data.sqlite'));
db.pragma('journal_mode = WAL');
db.exec(`CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT UNIQUE NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  postal_code TEXT NOT NULL,
  items_json TEXT NOT NULL,
  amount_total INTEGER,
  currency TEXT DEFAULT 'eur',
  payment_status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  paid_at TEXT
)`);

// Prezzi autorevoli lato server (centesimi). Aggiornare qui e nel catalogo prima della vendita.
const CATALOG = {
  'zafferano': { name: 'Zafferano Purissimo di Ardea in Stimmi (1g)', amount: 2800, category: 'shipping' },
  'miele-corbezzolo': { name: 'Miele Amaro di Corbezzolo (250g)', amount: 1150, category: 'shipping' },
  'miele-bosco': { name: 'Miele Millefiori di Bosco e Lavanda (500g)', amount: 950, category: 'shipping' },
  'olio-evo': { name: 'Olio Extravergine d’Oliva di Ardea (0,75 L)', amount: 1400, category: 'shipping' },
  'confettura': { name: 'Confettura Extra di Corbezzolo e Fichi (220g)', amount: 750, category: 'shipping' },
  'lavanda-box': { name: 'Sacchetto Profumabiancheria & Tisana Lavanda', amount: 800, category: 'shipping' },
  'uova-fresche': { name: 'Confezione 6 Uova Fresche all’Aperto', amount: 350, category: 'local' },
  'coniglio-intero': { name: 'Coniglio Ruspante Pulito (~1,5 kg)', amount: 1850, category: 'local' },
  'orto-mensile': { name: 'Adozione Orto - quota mensile (prima mensilità)', amount: 8500, category: 'local' },
  'orto-trimestrale': { name: 'Adozione Orto - quota trimestrale', amount: 23000, category: 'local' }
};

app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: false }));
app.post('/api/stripe-webhook', express.raw({ type: 'application/json' }), (req, res) => {
  if (!stripe || !webhookSecret) return res.status(503).send('Webhook non configurato');
  let event;
  try { event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], webhookSecret); }
  catch (err) { return res.status(400).send(`Firma webhook non valida: ${err.message}`); }
  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    const session = event.data.object;
    if (session.payment_status === 'paid') {
      db.prepare(`UPDATE orders SET payment_status='paid', amount_total=?, currency=?, paid_at=CURRENT_TIMESTAMP WHERE session_id=?`)
        .run(session.amount_total ?? null, session.currency ?? 'eur', session.id);
    }
  }
  if (event.type === 'checkout.session.async_payment_failed') {
    db.prepare(`UPDATE orders SET payment_status='failed' WHERE session_id=?`).run(event.data.object.id);
  }
  res.json({ received: true });
});
app.use(express.json({ limit: '20kb' }));
app.use('/api/', rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false }));

app.get('/api/health', (_req, res) => res.json({ ok: true, paymentsConfigured: Boolean(stripe && webhookSecret && baseUrl && shippingRateId), mode: process.env.NODE_ENV || 'development' }));

app.post('/api/checkout', async (req, res) => {
  try {
    if (!stripe || !webhookSecret || !baseUrl || !shippingRateId) return res.status(503).json({ error: 'Checkout non ancora attivato: configurazione pagamenti e tariffa di spedizione in completamento.' });
    const { customer, items } = req.body || {};
    if (!customer || typeof customer.name !== 'string' || customer.name.trim().length < 2 || customer.name.length > 120 ||
        typeof customer.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email) ||
        typeof customer.cap !== 'string' || !/^\d{5}$/.test(customer.cap)) {
      return res.status(400).json({ error: 'Dati cliente non validi.' });
    }
    if (!Array.isArray(items) || items.length < 1 || items.length > 30) return res.status(400).json({ error: 'Carrello non valido.' });

    const normalized = [];
    for (const item of items) {
      const sku = typeof item.sku === 'string' ? item.sku : '';
      const product = CATALOG[sku];
      if (!product) return res.status(400).json({ error: `Prodotto non riconosciuto: ${sku}` });
      normalized.push({ sku, name: product.name, amount: product.amount, category: product.category, detail: String(item.detail || '').slice(0, 300) });
    }
    const localItems = normalized.some(i => i.category === 'local');
    const localCaps = (process.env.LOCAL_DELIVERY_CAPS || '').split(',').map(s => s.trim()).filter(Boolean);
    if (localItems && (!localCaps.length || !localCaps.includes(customer.cap))) {
      return res.status(400).json({ error: 'Nel carrello ci sono prodotti disponibili solo per consegna locale. Il CAP inserito non risulta abilitato: contatta la fattoria o modifica il carrello.' });
    }

    const countries = (process.env.STRIPE_SHIPPING_COUNTRIES || 'IT').split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
    const lineItems = normalized.map(item => ({
      quantity: 1,
      price_data: { currency: 'eur', unit_amount: item.amount, product_data: { name: item.name, description: item.detail || undefined } }
    }));
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      payment_method_types: ['card'],
      line_items: lineItems,
      shipping_options: [{ shipping_rate: shippingRateId }],
      customer_email: customer.email,
      billing_address_collection: 'required',
      shipping_address_collection: { allowed_countries: countries },
      metadata: { customer_name: customer.name.trim(), postal_code_entered: customer.cap, items: JSON.stringify(normalized.map(i => ({ sku: i.sku, detail: i.detail }))).slice(0, 500) },
      success_url: `${baseUrl}/?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${baseUrl}/?checkout=cancel`
    });
    db.prepare(`INSERT INTO orders (session_id, customer_name, customer_email, postal_code, items_json) VALUES (?, ?, ?, ?, ?)`)
      .run(session.id, customer.name.trim(), customer.email, customer.cap, JSON.stringify(normalized));
    res.json({ url: session.url });
  } catch (error) {
    console.error('Checkout error:', error);
    res.status(500).json({ error: 'Non è stato possibile avviare il pagamento. Riprova tra poco.' });
  }
});

app.use(express.static(__dirname, { extensions: ['html'], maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0 }));
app.listen(PORT, () => console.log(`La Fattoria di Ardea disponibile sulla porta ${PORT}`));
