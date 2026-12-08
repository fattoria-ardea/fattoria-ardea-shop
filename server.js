import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(express.static(__dirname));

let ultimoAnnaffiamento = 0;
let ultimoCibo = 0;

function verificaCodice(codiceInserito) {
  const listaRaw = process.env.CODICI_VIP || 'ARDEA2026,GALLINA01,ORTO01';
  const codiciValidi = listaRaw.split(',').map(c => c.trim().toUpperCase()).filter(Boolean);
  return codiciValidi.includes(String(codiceInserito || '').trim().toUpperCase());
}

app.post('/api/annaffia-orto', async (req, res) => {
  const { ortoId, codice } = req.body || {};
  if (!verificaCodice(codice)) {
    return res.status(403).json({
      ok: false,
      message: '🔒 Codice non valido. Riservato agli abbonati o a chi acquista il Pass Live!'
    });
  }

  const ora = Date.now();
  const cooldownMs = 60 * 1000;
  if (ora - ultimoAnnaffiamento < cooldownMs) {
    const secRimasti = Math.ceil((cooldownMs - (ora - ultimoAnnaffiamento)) / 1000);
    return res.status(429).json({
      ok: false,
      message: `Irrigazione appena avviata! Attendi ${secRimasti} secondi per sicurezza.`
    });
  }

  ultimoAnnaffiamento = ora;
  const shellyWebhookUrl = process.env.SHELLY_WEBHOOK_URL;

  try {
    if (shellyWebhookUrl) {
      await fetch(shellyWebhookUrl, { method: 'POST' });
    }
    res.json({
      ok: true,
      message: `💧 Comando inviato all'elettrovalvola Shelly per ${ortoId || 'Orto #01'}! Durata: 30 sec (+10 pt).`
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: 'Errore connessione relè Shelly: ' + err.message });
  }
});

app.post('/api/dai-cibo', async (req, res) => {
  const { codice } = req.body || {};
  if (!verificaCodice(codice)) {
    return res.status(403).json({
      ok: false,
      message: '🔒 Codice non valido. Riservato agli abbonati o a chi acquista il Pass Live!'
    });
  }

  const ora = Date.now();
  const cooldownMs = 60 * 1000;
  if (ora - ultimoCibo < cooldownMs) {
    const secRimasti = Math.ceil((cooldownMs - (ora - ultimoCibo)) / 1000);
    return res.status(429).json({
      ok: false,
      message: `Razione appena erogata! Attendi ${secRimasti} secondi per non sovralimentare le galline.`
    });
  }

  ultimoCibo = ora;
  const shellyCiboUrl = process.env.SHELLY_CIBO_URL;

  try {
    if (shellyCiboUrl) {
      await fetch(shellyCiboUrl, { method: 'POST' });
    }
    res.json({
      ok: true,
      message: '🌾 Comando inviato! Razione di granaglie bio erogata nel pollaio (+10 Punti Fattoria)!'
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: 'Errore connessione distributore: ' + err.message });
  }
});

app.get('/adotta-e-gioca', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/cippato-e-verde', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`La Fattoria di Ardea attiva sulla porta ${PORT}`));
