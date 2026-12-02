// The SpeakEasy web server. One process serves both the phone app (the built
// files in client/dist) and the /api routes, so they share one HTTPS address.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const { rateLimit } = require('express-rate-limit');

const MAX_TEXT_LENGTH = 2000;
const MAX_AUDIO_BYTES = 10 * 1024 * 1024; // about a minute of speech, with lots of room
const LANGUAGE_CODE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

function createApp({ services, passcode = process.env.APP_PASSCODE, staticDir, rateLimitPerMinute = 60 } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // hosting platforms sit behind one proxy; needed for per-device rate limits

  const api = express.Router();
  api.use(express.json({ limit: '32kb' }));
  api.use(
    rateLimit({
      windowMs: 60 * 1000,
      limit: rateLimitPerMinute,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      message: { error: 'Too many requests. Wait a minute and try again.' },
    })
  );

  // Health check for the hosting platform, and a way for the app to know
  // whether a passcode is needed and which features are switched on.
  api.get('/status', (req, res) => {
    res.json({ ok: true, passcodeRequired: Boolean(passcode), features: services.status });
  });

  api.use(requirePasscode(passcode));

  api.post('/check-passcode', (req, res) => res.json({ ok: true }));

  api.post('/translate', async (req, res, next) => {
    try {
      const text = cleanText(req.body?.text);
      const from = cleanLanguage(req.body?.from);
      const to = cleanLanguage(req.body?.to);
      if (!text || !to) return res.status(400).json({ error: 'Send text and a target language.' });
      const translation = await services.translate(text, from, to);
      res.json({ translation });
    } catch (err) {
      next(err);
    }
  });

  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_AUDIO_BYTES, files: 1 } });
  api.post('/transcribe', upload.single('audio'), async (req, res, next) => {
    try {
      if (!req.file?.buffer?.length) return res.status(400).json({ error: 'No audio was received.' });
      const language = cleanLanguage(req.body?.language);
      const text = await services.transcribe(req.file.buffer, req.file.mimetype, language);
      res.json({ text });
    } catch (err) {
      next(err);
    }
  });

  // Read a translation aloud with a natural Google voice (used for replays
  // and for suggestions you tap). Returns MP3.
  api.post('/speak', async (req, res, next) => {
    try {
      const text = cleanText(req.body?.text);
      const language = cleanLanguage(req.body?.language);
      if (!text || !language) return res.status(400).json({ error: 'Send text and a language.' });
      const audio = await services.synthesize(text, language, cleanVoice(req.body?.voice));
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.type('audio/mpeg').send(audio);
    } catch (err) {
      next(err);
    }
  });

  // One whole conversation turn in a single round trip:
  //   (audio → text) → translation → spoken audio
  // Results stream back as JSON lines the moment each step finishes, so the
  // phone can show the words before the voice is ready.
  api.post('/turn', upload.single('audio'), async (req, res, next) => {
    const from = cleanLanguage(req.body?.from);
    const to = cleanLanguage(req.body?.to);
    const listenAs = cleanLanguage(req.body?.listenAs);
    const speakAs = cleanLanguage(req.body?.speakAs);
    const voice = cleanVoice(req.body?.voice);
    let text = cleanText(req.body?.text);
    if (!to || (!text && !req.file?.buffer?.length)) {
      return res.status(400).json({ error: 'Send audio or text, and a target language.' });
    }

    res.status(200).type('application/x-ndjson');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Accel-Buffering', 'no');
    const send = (event) => res.write(`${JSON.stringify(event)}\n`);
    const timings = {};
    const timed = async (name, fn) => {
      const t0 = Date.now();
      try {
        return await fn();
      } finally {
        timings[name] = Date.now() - t0;
      }
    };

    try {
      if (!text) {
        text = await timed('transcribe', () => services.transcribe(req.file.buffer, req.file.mimetype, listenAs));
        send({ type: 'heard', text });
        if (!text) return send({ type: 'done', timings });
      }
      const translation = await timed('translate', () => services.translate(text, from, to));
      send({ type: 'translation', text, translation });

      if (speakAs && voice !== 'phone' && services.status.speak) {
        try {
          const audio = await timed('speak', () => services.synthesize(translation, speakAs, voice));
          send({ type: 'audio', mime: 'audio/mpeg', audio: audio.toString('base64') });
        } catch (err) {
          // The words already arrived; the phone falls back to its own voice.
          console.error('[api] /turn voice failed:', err.message);
          send({ type: 'audio-failed' });
        }
      }
      send({ type: 'done', timings });
    } catch (err) {
      console.error('[api] /turn failed:', err.message);
      send({ type: 'error', error: err.expose ? err.message : 'Something went wrong. Please try again.' });
    } finally {
      console.log(`[turn] ${Object.entries(timings).map(([k, v]) => `${k} ${v}ms`).join(', ') || 'no work'}`);
      res.end();
    }
  });

  api.post('/suggest', async (req, res, next) => {
    try {
      const heard = cleanText(req.body?.heard);
      if (!heard) return res.status(400).json({ error: 'Send the text to reply to.' });
      const suggestions = await services.suggest({
        heard,
        myLanguageName: cleanName(req.body?.myLanguageName) || 'English',
        theirLanguageName: cleanName(req.body?.theirLanguageName) || 'another language',
      });
      res.json({ suggestions });
    } catch (err) {
      next(err);
    }
  });

  api.use((req, res) => res.status(404).json({ error: 'Not found.' }));

  // Errors: log the details on the server, send the phone a short message only.
  api.use((err, req, res, _next) => {
    if (err instanceof multer.MulterError) {
      return res.status(413).json({ error: 'That recording is too long. Try a shorter phrase.' });
    }
    const status = err.status && err.status < 600 ? err.status : 500;
    if (status >= 500) console.error(`[api] ${req.method} ${req.path} failed:`, err.message);
    res.status(status).json({ error: err.expose ? err.message : 'Something went wrong. Please try again.' });
  });

  app.use('/api', api);

  if (staticDir && fs.existsSync(staticDir)) {
    app.use(
      express.static(staticDir, {
        setHeaders(res, filePath) {
          // The service worker and page must always be fresh so updates reach the phone.
          if (/(sw\.js|index\.html|manifest\.webmanifest)$/.test(filePath)) {
            res.setHeader('Cache-Control', 'no-cache');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.use((req, res, next) => {
      if (req.method !== 'GET') return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  return app;
}

function requirePasscode(passcode) {
  if (!passcode) return (req, res, next) => next();
  const expected = crypto.createHash('sha256').update(passcode).digest();
  return (req, res, next) => {
    const given = crypto.createHash('sha256').update(String(req.get('x-passcode') || '')).digest();
    if (crypto.timingSafeEqual(given, expected)) return next();
    res.status(401).json({ error: 'Wrong passcode.' });
  };
}

function cleanText(value) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, MAX_TEXT_LENGTH);
}

function cleanLanguage(value) {
  return typeof value === 'string' && LANGUAGE_CODE.test(value) ? value : undefined;
}

function cleanVoice(value) {
  return ['female', 'male', 'phone'].includes(value) ? value : 'female';
}

function cleanName(value) {
  return typeof value === 'string' ? value.replace(/[^\p{L}\p{M} ()-]/gu, '').slice(0, 40).trim() : '';
}

module.exports = { createApp };
