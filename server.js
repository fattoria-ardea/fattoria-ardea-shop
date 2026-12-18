import express from 'express';
import path from 'path';
import fs from 'fs';
import { execFile } from 'child_process';
import { fileURLToPath } from 'url';
import ffmpegPath from 'ffmpeg-static';
import { GoogleGenerativeAI } from '@google/generative-ai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(express.static(__dirname));

// Abilita CORS per sicurezza nelle chiamate API dal frontend
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
  next();
});

// --- 1. COMANDI SHELLY (IRRIGAZIONE E CIBO) ---
let ultimoAnnaffiamento = 0;
let ultimoCibo = 0;

function verificaCodice(codiceInserito) {
  const listaRaw = process.env.CODICI_VIP || 'ARDEA2026,ARDEA2027,GALLINA01,ORTO01';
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

// --- 2. ROTTE PAGINE PRINCIPALI ---
app.get('/adotta-e-gioca', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/cippato-e-verde', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// --- 3. GESTIONE CODICI ACCESSO AGROFLIX / PASS LIVE ---
const validTokens = new Map();
validTokens.set('ARDEA2027', { expiresAt: Date.now() + 365 * 24 * 60 * 60 * 1000 });

app.post('/api/genera-pass', (req, res) => {
  const oreValidita = (req.body && req.body.ore) || 24;
  const codice = 'AGRO-' + Math.random().toString(36).substring(2, 8).toUpperCase();
  validTokens.set(codice, {
    expiresAt: Date.now() + oreValidita * 60 * 60 * 1000
  });
  res.json({ codice, scadenzaOre: oreValidita });
});

app.post('/api/verifica-stream', (req, res) => {
  const { query, action } = req.body || {};
  if (action === 'publish') return res.status(200).send('OK');

  const params = new URLSearchParams(query || '');
  const token = params.get('token');
  const datiToken = validTokens.get(token);

  if (datiToken && Date.now() < datiToken.expiresAt) {
    return res.status(200).send('Autorizzato');
  }
  return res.status(401).send('Codice non valido o scaduto');
});

// --- 4. TELECRONACA LIVE AI MULTI-SPECIE (GEMINI VISION + RTSP) ---
const genAI = process.env.GEMINI_API_KEY
  ? new GoogleGenerativeAI(process.env.GEMINI_API_KEY)
  : null;

let diarioLive = [];

function caricaImmagine(percorso, mimeType = 'image/jpeg') {
  if (!fs.existsSync(percorso)) return null;
  return {
    inlineData: {
      data: Buffer.from(fs.readFileSync(percorso)).toString('base64'),
      mimeType
    }
  };
}

async function analizzaTelecamera() {
  const rtspUrl = process.env.RTSP_POLLAIO;
  if (!rtspUrl || !genAI) {
    console.warn('Telecronaca AI in pausa: verifica RTSP_POLLAIO e GEMINI_API_KEY su Render.');
    return;
  }

  const oraRoma = new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Rome' }));
  const oraCorrente = oraRoma.getHours();
  const minutiCorrenti = oraRoma.getMinutes();
  const isNotte = (oraCorrente >= 21 || oraCorrente < 7);

  // Di notte scatta solo ogni 15 minuti per risparmiare risorse
  if (isNotte && (minutiCorrenti % 15 !== 0)) return;

  const tempImg = '/tmp/scatto_vigi.jpg';
  execFile(
    ffmpegPath,
    ['-rtsp_transport', 'tcp', '-i', rtspUrl, '-frames:v', '1', '-q:v', '4', '-y', tempImg],
    async (err) => {
      if (err) return console.error('Errore RTSP:', err.message);

      try {
        const model = genAI.getGenerativeModel({ model: 'gemini-2.5-flash' });
        const parti = [];
        const imgFabio = caricaImmagine(path.join(__dirname, 'fabio.jpg'));
        const imgValerio = caricaImmagine(path.join(__dirname, 'valerio.jpg'));
        const imgLive = caricaImmagine(tempImg);

        if (!imgLive) return;

        let ref = '';
        if (imgFabio) { parti.push(imgFabio); ref += 'Foto 1: Fabio. '; }
        if (imgValerio) { parti.push(imgValerio); ref += 'Foto 2: Valerio. '; }
        parti.push(imgLive);

        const prompt = `Sei la telecronista vivace de "La Fattoria di Ardea" (campagna romana). ${ref}
In fattoria vivono: la cagnolina Chicca, la cavalla baia, galline ovaiole (Isa Brown, Livornesi, Marans, Araucana), papere Corritrici e Mute, conigli, un pappagallino e una tartaruga.
Guarda l'ultima immagine in diretta:
- Se vedi Fabio o Valerio, annuncialo con calore.
- Se passa QUALSIASI animale (domestico o selvatico come ricci, gazze, gatti, volpi), descrivi specie, colore e cosa sta facendo in UNA frase vivace.
- Se non c'e' movimento (specie di notte), fai un breve commento dolce sulla quiete della fattoria.
Rispondi ESATTAMENTE su due righe (senza hashtag):
IT: [Frase in italiano]
EN: [English translation]`;

        const result = await model.generateContent([prompt, ...parti]);
        const testo = result.response.text().trim();
        const orario = oraRoma.toTimeString().slice(0, 5);

        diarioLive.unshift({ ora: orario, testo });
        if (diarioLive.length > 20) diarioLive.pop();
        console.log(`[${orario}] Telecronaca AI:\n${testo}`);
      } catch (e) {
        console.error('Errore Gemini:', e.message);
      }
    }
  );
}

app.get('/api/telecronaca', (req, res) => res.json(diarioLive));

setTimeout(analizzaTelecamera, 10000);
setInterval(analizzaTelecamera, 2 * 60 * 1000); // Controllo base ogni 2 minuti

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`La Fattoria di Ardea attiva sulla porta ${PORT}`));
