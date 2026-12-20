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

// CORS per chiamate dal frontend agroflix.html / agroflix-en.html
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
  next();
});

// --- 1. ROTTE PAGINE PRINCIPALI ---
app.get('/adotta-e-gioca', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/cippato-e-verde', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

// --- 2. GESTIONE PASS AGROFLIX ---
const validTokens = new Map();
validTokens.set('ARDEA2027', { expiresAt: Date.now() + 365 * 24 * 60 * 60 * 1000 });

app.post('/api/genera-pass', (req, res) => {
  const oreValidita = (req.body && req.body.ore) || 24;
  const codice = 'AGRO-' + Math.random().toString(36).substring(2, 8).toUpperCase();
  validTokens.set(codice, { expiresAt: Date.now() + oreValidita * 60 * 60 * 1000 });
  res.json({ codice, scadenzaOre: oreValidita });
});

app.post('/api/verifica-stream', (req, res) => {
  const { query, action } = req.body || {};
  if (action === 'publish') return res.status(200).send('OK');
  const params = new URLSearchParams(query || '');
  const token = params.get('token');
  const datiToken = validTokens.get(token);
  if (datiToken && Date.now() < datiToken.expiresAt) return res.status(200).send('Autorizzato');
  return res.status(401).send('Codice non valido o scaduto');
});

// --- 3. DISPENSER AUTOMATICO SHELLY 1 GEN3 ---
let ultimoCibo = 0;
app.post('/api/eroga-cibo', async (req, res) => {
  const { animale } = req.body || {};
  const ora = Date.now();
  if (ora - ultimoCibo < 60000) {
    return res.status(429).json({ ok: false, errore: 'Attendi 60 secondi tra una razione e l\'altra.' });
  }
  ultimoCibo = ora;

  try {
    const r = await fetch(`${process.env.SHELLY_SERVER_URL}/device/relay/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        id: process.env.SHELLY_DEVICE_ID,
        auth_key: process.env.SHELLY_AUTH_KEY,
        channel: '0',
        turn: 'on'
      })
    });
    const dati = await r.json();
    if (dati.isok) res.json({ ok: true, messaggio: `Coclea attivata per ${animale || 'gli animali'}!` });
    else res.status(500).json({ ok: false, errore: 'Shelly offline' });
  } catch (e) {
    res.status(500).json({ ok: false, errore: e.message });
  }
});

// --- 4. SISTEMA MULTI-CAM AI (AUDIO + VIDEO 12s + ALLERTA TELEGRAM) ---
const genAI = process.env.GEMINI_API_KEY
  ? new GoogleGenerativeAI(process.env.GEMINI_API_KEY)
  : null;

let diarioLive = [];
let indiceCam = 0;

// Supporta fino a 4 telecamere (accetta sia RTSP_CAM1 che RTSP_POLLAIO)
const TELECAMERE = [
  { nome: 'Cam 01 - Pollaio & Papere', url: process.env.RTSP_CAM1 || process.env.RTSP_POLLAIO },
  { nome: 'Cam 02 - Recinto Conigli', url: process.env.RTSP_CAM2 },
  { nome: 'Cam 03 - Cavalla & Ulivi', url: process.env.RTSP_CAM3 },
  { nome: 'Cam 04 - Cancello & Orti', url: process.env.RTSP_CAM4 }
].filter(c => Boolean(c.url));

function caricaFile(percorso, mimeType) {
  if (!fs.existsSync(percorso)) return null;
  return {
    inlineData: {
      data: Buffer.from(fs.readFileSync(percorso)).toString('base64'),
      mimeType
    }
  };
}

async function inviaAllertaTelegram(fotoPath, messaggio) {
  const token = process.env.TELEGRAM_BOT_TOKEN || process.env.TELEGRAM_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId || !fs.existsSync(fotoPath)) return;
  try {
    const form = new FormData();
    form.append('chat_id', chatId);
    form.append('caption', messaggio);
    form.append('photo', new Blob([fs.readFileSync(fotoPath)], { type: 'image/jpeg' }), 'allerta.jpg');
    await fetch(`https://telegram.org{token}/sendPhoto`, { method: 'POST', body: form });
  } catch (e) {
    console.error('Errore Telegram:', e.message);
  }
}

async function analizzaTelecamera(camSpecifica = null) {
  if (TELECAMERE.length === 0 || !genAI) return;
  const cam = camSpecifica || TELECAMERE[indiceCam % TELECAMERE.length];
  if (!camSpecifica) indiceCam++;

  const clipPath = '/tmp/clip_vigi.mp4';
  const fotoPath = '/tmp/foto_vigi.jpg';

  execFile(ffmpegPath, [
    '-rtsp_transport', 'tcp', '-i', cam.url,
    '-t', '12', '-vf', 'scale=640:-2', '-r', '5',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '30',
    '-c:a', 'aac', '-b:a', '64k', '-y', clipPath
  ], async (err) => {
    if (err) return console.error(`Errore RTSP (${cam.nome}):`, err.message);

    execFile(ffmpegPath, ['-i', clipPath, '-frames:v', '1', '-q:v', '4', '-y', fotoPath], async () => {
      try {
        const model = genAI.getGenerativeModel({ model: 'gemini-3.5-flash-lite'});
        const parti = [];
        const imgFabio = caricaFile(path.join(__dirname, 'fabio.jpg'), 'image/jpeg');
        const imgValerio = caricaFile(path.join(__dirname, 'valerio.jpg'), 'image/jpeg');
        const videoLive = caricaFile(clipPath, 'video/mp4');
        if (!videoLive) return;

        let volti = '';
        if (imgFabio) { parti.push(imgFabio); volti += 'Prima foto: Fabio. '; }
        if (imgValerio) { parti.push(imgValerio); volti += 'Seconda foto: Valerio. '; }
        parti.push(videoLive);

        const oraRoma = new Date().toLocaleTimeString('it-IT', {
          timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit'
        });

        const prompt = `Sei la telecronista vivace de "La Fattoria di Ardea" (campagna romana). ${volti}
Analizza video e audio di 12s da "${cam.nome}" (ore ${oraRoma}).
1. SICUREZZA: Se e' notte o vedi una PERSONA SCONOSCIUTA (diversa da Fabio e Valerio), rispondi SOLO:
ALLERTA_INTRUSO: [descrizione].
2. VOCE: Se Fabio o Valerio parlano al microfono, trascrivi e traduci cio' che dicono con entusiasmo.
3. ANIMALI: Altrimenti commenta galline, papere, conigli, la cavalla Luna, il cane Balto, il pappagallino, la tartaruga o animali selvatici.
Formato esatto (no hashtag):
IT: [Frase in italiano]
EN: [English translation]`;

        const result = await model.generateContent([prompt, ...parti]);
        const testo = result.response.text().trim();

        if (testo.startsWith('ALLERTA_INTRUSO')) {
          await inviaAllertaTelegram(fotoPath, `ALLERTA SICUREZZA (${cam.nome} - ${oraRoma}): ${testo}`);
          return;
        }

        diarioLive.unshift({ ora: oraRoma, canale: cam.nome, testo });
        if (diarioLive.length > 20) diarioLive.pop();
        console.log(`[${oraRoma}] [${cam.nome}] Telecronaca Audio/Video AI:\n${testo}`);
      } catch (e) {
        console.error('Errore Gemini:', e.message);
      }
    });
  });
}

// Endpoint per il sito (agroflix.html / agroflix-en.html)
app.get('/api/telecronaca', (req, res) => res.json(diarioLive));

// Pulsante rapido dal telefono per parlare in diretta davanti alla cam
app.get('/api/ascolta-ora', (req, res) => {
  if (TELECAMERE.length > 0) analizzaTelecamera(TELECAMERE[0]);
  res.json({ ok: true, messaggio: 'Registrazione di 12 secondi avviata! Parla ora verso la telecamera.' });
});

setTimeout(analizzaTelecamera, 10000);

// Giorno (07-21): ogni 2 minuti | Notte (21-07): ogni 15 minuti
setInterval(() => {
  const ora = parseInt(new Date().toLocaleTimeString('en-GB', {
    timeZone: 'Europe/Rome', hour: '2-digit', hour12: false
  }), 10);
  if (ora >= 7 && ora < 21) analizzaTelecamera();
}, 2 * 60 * 1000);

setInterval(() => {
  const ora = parseInt(new Date().toLocaleTimeString('en-GB', {
    timeZone: 'Europe/Rome', hour: '2-digit', hour12: false
  }), 10);
  if (ora >= 21 || ora < 7) analizzaTelecamera();
}, 15 * 60 * 1000);

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server Multi-Cam Audio/Video AI attivo sulla porta ${PORT}`));
