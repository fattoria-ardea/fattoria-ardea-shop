const express = require('express');
const path = require('path');

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(express.static(__dirname));

let ultimoAnnaffiamento = 0;

// Endpoint per comandare il relè Wi-Fi Shelly dell'irrigazione Orto N. 01
app.post('/api/annaffia-orto', async (req, res) => {
  const { ortoId, nomeTarghetta } = req.body || {};
  const ora = Date.now();
  const cooldownMs = 60 * 1000; // Sicurezza: massimo 1 attivazione al minuto

  if (ora - ultimoAnnaffiamento < cooldownMs) {
    const secRimasti = Math.ceil((cooldownMs - (ora - ultimoAnnaffiamento)) / 1000);
    return res.status(429).json({
      ok: false,
      message: `Irrigazione appena avviata! Attendi ${secRimasti} secondi per sicurezza.`
    });
  }

  ultimoAnnaffiamento = ora;
  const shellyWebhookUrl = process.env.SHELLY_WEBHOOK_URL; // Impostabile su Render

  try {
    if (shellyWebhookUrl) {
      await fetch(shellyWebhookUrl, { method: 'POST' });
    }
    res.json({
      ok: true,
      message: `Comando inviato all'elettrovalvola Shelly per ${ortoId || 'Orto N. 01'} (${nomeTarghetta || 'Ospite'})! Durata: 30 sec.`
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: 'Errore connessione relè Shelly: ' + err.message });
  }
});

// Supporto navigazione diretta /adotta-e-gioca e /cippato-e-verde
app.get(['/adotta-e-gioca', '/cippato-e-verde'], (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`La Fattoria di Ardea attiva sulla porta ${PORT}`));
