import dns from 'dns/promises';
import express from 'express';
import { execFile, spawn } from 'child_process';
import ffmpegPath from 'ffmpeg-static';
import { GoogleGenerativeAI } from '@google/generative-ai';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json());
app.use(express.static(__dirname));

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const FILE_STORICO = path.join(__dirname, 'storico_ai.json');

// Carica lo storico dei commenti salvati (così non si perdono al riavvio)
let diarioLive = [];
if (fs.existsSync(FILE_STORICO)) {
  try {
    diarioLive = JSON.parse(fs.readFileSync(FILE_STORICO, 'utf8'));
  } catch (e) {
    diarioLive = [];
  }
}

function salvaCommento(ora, canale, testo) {
  diarioLive.unshift({ ora, canale, testo });
  if (diarioLive.length > 30) diarioLive.pop();
  try {
    fs.writeFileSync(FILE_STORICO, JSON.stringify(diarioLive, null, 2));
  } catch (e) {}
}

function caricaFileBase64(percorso, mimeType) {
  if (!fs.existsSync(percorso)) return null;
  return {
    inlineData: {
      data: Buffer.from(fs.readFileSync(percorso)).toString('base64'),
      mimeType
    }
  };
}

// Configurazione Multi-Telecamera (fino a 4 telecamere)
const telecamere = [
  { nome: 'Cam 01 - Pollaio & Papere', url: process.env.RTSP_CAM1 || process.env.RTSP_POLLAIO },
  { nome: 'Cam 02 - Conigli & Recinto', url: process.env.RTSP_CAM2 },
  { nome: 'Cam 03 - Cavalla & Uliveto', url: process.env.RTSP_CAM3 },
  { nome: 'Cam 04 - Cancello & Orti', url: process.env.RTSP_CAM4 }
].filter(cam => cam.url);

let indiceCam = 0;

async function inviaAllertaTelegram(messaggio) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return;

  try {
    await fetch(`https://telegram.org{token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: messaggio })
    });
  } catch (e) {
    console.error('Errore invio Telegram:', e.message);
  }
}

async function analizzaTelecamera() {
  if (telecamere.length === 0) return;

  const cam = telecamere[indiceCam % telecamere.length];
  indiceCam++;

  const clipPath = '/tmp/clip_vigi.mp4';

  // Cattura 12 secondi di audio e video dal flusso RTSP
  execFile(ffmpegPath, [
    '-rtsp_transport', 'tcp',
    '-i', cam.url,
    '-t', '12',
    '-vf', 'scale=640:-2',
    '-r', '5',
    '-c:v', 'libx264',
    '-preset', 'ultrafast',
    '-crf', '30',
    '-c:a', 'aac',
    '-b:a', '64k',
    '-y', clipPath
  ], async (err) => {
    if (err) {
      console.error(`Errore RTSP (${cam.nome}):`, err.message);
      return;
    }

    try {
      const model = genAI.getGenerativeModel({ model: 'gemini-3.5-flash-lite' });
      const parti = [];

      const imgFabio = caricaFileBase64(path.join(__dirname, 'fabio.jpg'), 'image/jpeg');
      const imgValerio = caricaFileBase64(path.join(__dirname, 'valerio.jpg'), 'image/jpeg');
      const clipLive = caricaFileBase64(clipPath, 'video/mp4');

      if (!clipLive) return;

      let infoVolti = '';
      if (imgFabio) { parti.push(imgFabio); infoVolti += 'La prima foto mostra Fabio. '; }
      if (imgValerio) { parti.push(imgValerio); infoVolti += 'La seconda foto mostra Valerio. '; }
      parti.push(clipLive);

      const oraItalia = new Date().toLocaleTimeString('it-IT', {
        timeZone: 'Europe/Rome',
        hour: '2-digit',
        minute: '2-digit'
      });
      const oraNum = parseInt(oraItalia.split(':')[0], 10);
      const isNotte = (oraNum >= 21 || oraNum < 6);

      const prompt = `Sei la telecronista vivace de "La Fattoria di Ardea" (campagna romana, Ardea, Roma).
${infoVolti}
Guarda e ascolta questo clip in diretta da "${cam.nome}" (sono le ${oraItalia}).
- SICUREZZA NOTTURNA: Se è notte (${isNotte ? 'SÌ' : 'NO'}) e vedi una PERSONA SCONOSCIUTA (che NON è Fabio né Valerio), rispondi SOLO con la parola: ALLARME_INTRUSO
- Se riconosci Fabio o Valerio (o senti la loro voce), annuncialo con calore e riassumi ciò che dicono o fanno.
- Altrimenti, commenta in modo simpatico gli animali che vedi (galline, papere, conigli, la cavalla Luna, il cane Balto/Chicca, o eventuali animali selvatici di passaggio).
Rispondi OBBLIGATORIAMENTE su due righe (prima in italiano e subito sotto la traduzione in inglese, senza hashtag):
🇮🇹 IT: [Frase breve e vivace in italiano]
🇬🇧 EN: [Natural and lively English translation]`;

      const result = await model.generateContent({
        contents: [{ role: 'user', parts: [{ text: prompt }, ...parti] }],
        generationConfig: { maxOutputTokens: 250, temperature: 0.7 }
      });

      const rispostaAI = result.response.text().trim();

      if (rispostaAI.includes('ALLARME_INTRUSO')) {
        console.warn(`[${oraItalia}] ⚠️ ALLERTA INTRUSO rilevata su ${cam.nome}!`);
        await inviaAllertaTelegram(
          `⚠️ ALLERTA SICUREZZA – La Fattoria di Ardea\nRilevata persona sconosciuta su ${cam.nome} alle ${oraItalia}! Controlla subito l'app TP-Link VIGI.`
        );
        return;
      }

      salvaCommento(oraItalia, cam.nome, rispostaAI);
      console.log(`[${oraItalia}] [${cam.nome}] Nuova telecronaca AI:\n${rispostaAI}`);
    } catch (e) {
      console.error('Errore Gemini:', e.message);
    }
  });
}

// Trasmissione continua della VIGI verso YouTube Live
async function avviaStreamYouTube() {
  const rtspBase = process.env.RTSP_CAM1 || process.env.RTSP_POLLAIO;
  const rtmpOriginale = process.env.YOUTUBE_RTMP_URL;
  if (!rtspBase || !rtmpOriginale) return;

  const rtsp = rtspBase.replace(/\/stream1(\b|$)/, '/stream2$1');
  let rtmpTarget = rtmpOriginale;

  try {
    const parsed = new URL(rtmpOriginale);
    const { address } = await dns.lookup(parsed.hostname, { family: 4 });
    parsed.hostname = address;
    rtmpTarget = parsed.toString();
  } catch (e) {
    console.error('Errore DNS YouTube RTMP:', e.message);
  }

  console.log('Avvio stream VIGI (stream2) verso YouTube Live...');
    const proc = spawn(ffmpegPath, [
    '-loglevel', 'warning',
    '-threads', '1',
    '-rtsp_transport', 'tcp',
    '-i', rtsp,
    '-map', '0:v:0',
    '-map', '0:a:0?',
    '-vf', 'scale=640:360:in_range=pc:out_range=tv',
    '-r', '15',
    '-color_range', 'tv',
    '-c:v', 'libx264',
    '-preset', 'ultrafast',
    '-tune', 'zerolatency',
    '-threads', '1',
    '-pix_fmt', 'yuv420p',
    '-b:v', '600k',
    '-minrate', '600k',
    '-maxrate', '600k',
    '-bufsize', '1200k',
    '-nal-hrd', 'cbr',
    '-g', '30',
    '-keyint_min', '30',
    '-c:a', 'aac',
    '-ar', '44100',
    '-ac', '2',
    '-b:a', '64k',
    '-f', 'flv',
    rtmpTarget
  ]);


  proc.stderr.on('data', (chunk) => {
    console.error('[FFMPEG YT]', chunk.toString().trim());
  });

  proc.on('close', (code, signal) => {
    console.warn(`Stream YouTube chiuso (codice ${code}, segnale ${signal}), riavvio tra 15 secondi...`);
    setTimeout(avviaStreamYouTube, 15000);
  });
}

// API per leggere lo storico dei commenti dal sito
app.get('/api/telecronaca', (req, res) => {
  res.json(diarioLive);
});

// API per forzare subito l'ascolto/commento
app.get('/api/ascolta-ora', (req, res) => {
  if (process.env.FATTORIA_SECRET && req.query.secret !== process.env.FATTORIA_SECRET) {
    return res.status(403).json({ ok: false, errore: 'Password secret non valida' });
  }
  analizzaTelecamera();
  res.json({ ok: true, messaggio: 'Analisi audio/video avviata! Ricarica tra 15 secondi.' });
});

// API per comandare lo Shelly 1 Gen3 (Mangiatoia Automatica)
let ultimaErogazione = 0;
const DURATA_EROGAZIONE_SEC = Number(process.env.FEED_DURATION_SEC || 2);
const PAUSA_MS = Number(process.env.FEED_COOLDOWN_MS || 60000);

async function gestisciErogazioneCibo(req, res) {
  const body = req.body || {};
  const animale = body.animale || 'galline';
  const codiceInserito = String(body.passCode ?? body.codice ?? body.code ?? '')
    .trim()
    .toUpperCase();

  const listaCodici = process.env.LIVE_PASS_CODES || 'GALLINA1';
  const validi = listaCodici
    .split(',')
    .map(c => c.trim().toUpperCase())
    .filter(Boolean);

  if (!validi.includes(codiceInserito)) {
    return res.status(403).json({ ok: false, errore: 'Pass Live non valido.' });
  }

  const ora = Date.now();
  const mancantiMs = PAUSA_MS - (ora - ultimaErogazione);
  if (mancantiMs > 0) {
    const secondi = Math.ceil(mancantiMs / 1000);
    return res.status(429).json({
      ok: false,
      errore: `Attendi ${secondi} secondi prima della prossima razione.`
    });
  }

  const shellyConfigurato =
    process.env.SHELLY_SERVER_URL &&
    process.env.SHELLY_AUTH_KEY &&
    process.env.SHELLY_DEVICE_ID;

  if (!shellyConfigurato || process.env.DEMO_MODE === 'true') {
    ultimaErogazione = ora;
    return res.json({
      ok: true,
      demo: true,
      messaggio: `Prova riuscita: coclea simulata per ${DURATA_EROGAZIONE_SEC}s per ${animale} (+10 Punti Fattoria).`
    });
  }

  try {
    const serverUrl = process.env.SHELLY_SERVER_URL.replace(/\/+$/, '');
    const risposta = await fetch(`${serverUrl}/device/relay/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        id: process.env.SHELLY_DEVICE_ID,
        auth_key: process.env.SHELLY_AUTH_KEY,
        channel: '0',
        turn: 'on',
        timer: String(DURATA_EROGAZIONE_SEC)
      })
    });

    const dati = await risposta.json();
    if (dati.isok) {
      ultimaErogazione = ora;
      return res.json({
        ok: true,
        messaggio: `Coclea attivata per ${DURATA_EROGAZIONE_SEC} secondi per ${animale}!`
      });
    }
    return res.status(500).json({ ok: false, errore: 'Shelly offline o non raggiungibile', dati });
  } catch (err) {
    return res.status(500).json({ ok: false, errore: err.message });
  }
}

app.post('/api/dai-cibo', gestisciErogazioneCibo);
app.post('/api/eroga-cibo', gestisciErogazioneCibo);

// Primo avvio 10 secondi dopo il deploy, poi ogni 5 minuti esatti (300.000 ms)
setTimeout(analizzaTelecamera, 10000);
setInterval(analizzaTelecamera, 5 * 60 * 1000);
setTimeout(avviaStreamYouTube, 5000);

const PORT = process.env.PORT || 10000;
app.listen(PORT, () => {
  console.log(`Server Multi-Cam Audio/Video AI attivo sulla porta ${PORT}`);
});
