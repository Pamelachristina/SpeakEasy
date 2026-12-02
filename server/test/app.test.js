const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { createApp } = require('../app');
const { createServices, parseSuggestions, googleAuth, wavSampleRate } = require('../services');

const calls = [];
const fakeServices = {
  status: { translate: true, transcribe: true, suggest: true, speak: true },
  async translate(text, from, to) {
    calls.push(['translate', text, from, to]);
    if (text === 'boom') throw new Error('secret upstream detail');
    return `[${to}] ${text}`;
  },
  async transcribe(buffer, mime, lang) {
    calls.push(['transcribe', buffer.length, mime, lang]);
    return 'hola';
  },
  async synthesize(text, lang, voice) {
    calls.push(['synthesize', text, lang, voice]);
    if (text.includes('novoice')) throw new Error('tts down');
    return Buffer.from('ID3fake-mp3');
  },
  async suggest(args) {
    calls.push(['suggest', args]);
    return ['Yes', 'No', 'Maybe'];
  },
};

let server, base, staticDir;
async function start(opts) {
  const app = createApp({ services: fakeServices, ...opts });
  const s = app.listen(0);
  await new Promise((r) => s.once('listening', r));
  return { s, base: `http://127.0.0.1:${s.address().port}` };
}

before(async () => {
  staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'se-'));
  fs.writeFileSync(path.join(staticDir, 'index.html'), '<html>app</html>');
  ({ s: server, base } = await start({ passcode: 'letmein', staticDir }));
});
after(() => server.close());

const post = (p, body, passcode = 'letmein') =>
  fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-passcode': passcode }, body: JSON.stringify(body) });

test('status is public and reports passcode + features', async () => {
  const r = await fetch(base + '/api/status');
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, passcodeRequired: true, features: fakeServices.status });
});

test('API rejects a missing or wrong passcode', async () => {
  assert.equal((await post('/api/translate', { text: 'hi', to: 'es' }, '')).status, 401);
  assert.equal((await post('/api/translate', { text: 'hi', to: 'es' }, 'nope')).status, 401);
  assert.equal((await post('/api/check-passcode', {}, 'letmein')).status, 200);
});

test('translate validates input and returns the translation', async () => {
  const r = await post('/api/translate', { text: ' Hello ', from: 'en', to: 'zh-CN' });
  assert.deepEqual(await r.json(), { translation: '[zh-CN] Hello' });
  assert.equal((await post('/api/translate', { text: '', to: 'es' })).status, 400);
  assert.equal((await post('/api/translate', { text: 'hi', to: 'es; DROP' })).status, 400);
});

test('errors do not leak upstream details or stack traces', async () => {
  const r = await post('/api/translate', { text: 'boom', to: 'es' });
  assert.equal(r.status, 500);
  const body = await r.json();
  assert.equal(body.stack, undefined);
  assert.doesNotMatch(body.error, /secret/);
});

function fakeWav(sampleRate = 16000, samples = 1600) {
  const b = Buffer.alloc(44 + samples * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples * 2, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sampleRate, 24); b.writeUInt32LE(sampleRate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(samples * 2, 40);
  return b;
}

test('transcribe accepts a WAV upload with a full language tag', async () => {
  const form = new FormData();
  form.append('language', 'es-ES');
  form.append('audio', new Blob([fakeWav()], { type: 'audio/wav' }), 'speech.wav');
  const r = await fetch(base + '/api/transcribe', { method: 'POST', headers: { 'x-passcode': 'letmein' }, body: form });
  assert.deepEqual(await r.json(), { text: 'hola' });
  assert.deepEqual(calls.at(-1), ['transcribe', 44 + 3200, 'audio/wav', 'es-ES']);
});

test('Google Speech-to-Text is called over REST with the API key and LINEAR16', async () => {
  let sent;
  const fetchImpl = async (url, init) => {
    sent = { url, body: JSON.parse(init.body) };
    return { ok: true, json: async () => ({ results: [{ alternatives: [{ transcript: 'Soy de Madrid' }] }, { alternatives: [{ transcript: '¿y tú?' }] }] }) };
  };
  const services = createServices({ GOOGLE_API_KEY: 'gkey' }, { fetchImpl });
  assert.deepEqual(services.status, { translate: true, transcribe: true, speak: true, suggest: false });
  const text = await services.transcribe(fakeWav(48000), 'audio/wav', 'es-ES');
  assert.equal(text, 'Soy de Madrid ¿y tú?');
  assert.match(sent.url, /speech:recognize\?key=gkey$/);
  assert.equal(sent.body.config.encoding, 'LINEAR16');
  assert.equal(sent.body.config.sampleRateHertz, 48000);
  assert.equal(sent.body.config.languageCode, 'es-ES');
});

test('Speech-to-Text errors surface as server errors', async () => {
  const fetchImpl = async () => ({ ok: false, status: 403, json: async () => ({ error: { message: 'API not enabled' } }) });
  const services = createServices({ GOOGLE_API_KEY: 'gkey' }, { fetchImpl });
  await assert.rejects(services.transcribe(fakeWav(), 'audio/wav', 'en-US'), /403: API not enabled/);
});

test('wavSampleRate reads the header and rejects non-WAV data', () => {
  assert.equal(wavSampleRate(fakeWav(44100)), 44100);
  assert.equal(wavSampleRate(Buffer.alloc(100)), null);
});

test('transcribe rejects an empty upload', async () => {
  const r = await fetch(base + '/api/transcribe', { method: 'POST', headers: { 'x-passcode': 'letmein' }, body: new FormData() });
  assert.equal(r.status, 400);
});

test('suggest passes cleaned language names', async () => {
  const r = await post('/api/suggest', { heard: 'Where are you from?', myLanguageName: 'English<script>', theirLanguageName: 'Español' });
  assert.deepEqual(await r.json(), { suggestions: ['Yes', 'No', 'Maybe'] });
  assert.equal(calls.at(-1)[1].myLanguageName, 'Englishscript');
  assert.equal(calls.at(-1)[1].theirLanguageName, 'Español');
});

test('serves the app for any page path, but unknown API paths 404', async () => {
  assert.match(await (await fetch(base + '/some/page')).text(), /app/);
  assert.equal((await fetch(base + '/api/nope', { headers: { 'x-passcode': 'letmein' } })).status, 404);
});

test('rate limit kicks in', async () => {
  const { s, base: b } = await start({ passcode: '', rateLimitPerMinute: 2 });
  try {
    await fetch(b + '/api/status');
    await fetch(b + '/api/status');
    assert.equal((await fetch(b + '/api/status')).status, 429);
  } finally {
    s.close();
  }
});

test('no passcode configured means open access (local dev)', async () => {
  const { s, base: b } = await start({ passcode: '' });
  try {
    const r = await fetch(b + '/api/translate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'hi', to: 'fr' }) });
    assert.equal(r.status, 200);
  } finally {
    s.close();
  }
});

test('parseSuggestions handles messy model output', () => {
  assert.deepEqual(parseSuggestions('{"suggestions":["1. \\"Hi there\\"","2) Thanks",""," Bye ","extra"]}'), ['Hi there', 'Thanks', 'Bye']);
  assert.deepEqual(parseSuggestions('not json'), []);
  assert.deepEqual(parseSuggestions('["a","b"]'), ['a', 'b']);
});

test('google credentials prefer API key, then JSON env', () => {
  assert.deepEqual(googleAuth({ GOOGLE_API_KEY: 'k' }), { apiKey: 'k' });
  assert.deepEqual(googleAuth({ GOOGLE_TRANSLATE_API_KEY: 'old' }), { apiKey: 'old' });
  const auth = googleAuth({ GOOGLE_CREDENTIALS_JSON: '{"project_id":"p","client_email":"x"}' });
  assert.equal(auth.clientOptions.projectId, 'p');
});

test('Claude suggestions are switched on by ANTHROPIC_API_KEY', () => {
  assert.equal(createServices({ ANTHROPIC_API_KEY: 'sk-ant-test' }).status.suggest, true);
  assert.equal(createServices({}).status.suggest, false);
});

async function turn(fields, audio) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  if (audio) form.append('audio', new Blob([audio], { type: 'audio/wav' }), 'speech.wav');
  const r = await fetch(base + '/api/turn', { method: 'POST', headers: { 'x-passcode': 'letmein' }, body: form });
  const lines = (await r.text()).trim().split('\n').map((l) => JSON.parse(l));
  return { status: r.status, type: r.headers.get('content-type'), events: lines };
}

test('turn: audio in, words then voice out, in one round trip', async () => {
  const { status, type, events } = await turn({ from: 'es', to: 'en', listenAs: 'es-ES', speakAs: 'en-US', voice: 'male' }, fakeWav());
  assert.equal(status, 200);
  assert.match(type, /ndjson/);
  assert.deepEqual(events.map((e) => e.type), ['heard', 'translation', 'audio', 'done']);
  assert.equal(events[0].text, 'hola');
  assert.equal(events[1].translation, '[en] hola');
  assert.equal(Buffer.from(events[2].audio, 'base64').toString(), 'ID3fake-mp3');
  assert.deepEqual(calls.at(-1), ['synthesize', '[en] hola', 'en-US', 'male']);
  assert.ok('transcribe' in events[3].timings);
});

test('turn: typed text skips transcription; phone voice skips Google voice', async () => {
  const { events } = await turn({ text: 'Hello', from: 'en', to: 'es', speakAs: 'es-ES', voice: 'phone' });
  assert.deepEqual(events.map((e) => e.type), ['translation', 'done']);
});

test('turn: a voice failure still delivers the words', async () => {
  const { events } = await turn({ text: 'novoice please', to: 'es', speakAs: 'es-ES' });
  assert.deepEqual(events.map((e) => e.type), ['translation', 'audio-failed', 'done']);
});

test('turn: translation failure is reported without details', async () => {
  const { events } = await turn({ text: 'boom', to: 'es' });
  assert.equal(events.at(-1).type, 'error');
  assert.doesNotMatch(events.at(-1).error, /secret/);
});

test('turn: needs audio or text', async () => {
  const r = await fetch(base + '/api/turn', { method: 'POST', headers: { 'x-passcode': 'letmein' }, body: new FormData() });
  assert.equal(r.status, 400);
});

test('speak returns MP3 audio', async () => {
  const r = await post('/api/speak', { text: 'Hola', language: 'es-ES', voice: 'weird' });
  assert.equal(r.headers.get('content-type'), 'audio/mpeg');
  assert.equal(Buffer.from(await r.arrayBuffer()).toString(), 'ID3fake-mp3');
  assert.deepEqual(calls.at(-1), ['synthesize', 'Hola', 'es-ES', 'female']);
});

test('Google Text-to-Speech uses a Chirp 3 HD voice and falls back when a language has none', async () => {
  const sent = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    sent.push({ url, body });
    if (body.voice.name) return { ok: false, status: 400, json: async () => ({ error: { message: 'voice not found' } }) };
    return { ok: true, json: async () => ({ audioContent: Buffer.from('mp3').toString('base64') }) };
  };
  const services = createServices({ GOOGLE_API_KEY: 'gkey' }, { fetchImpl });
  const audio = await services.synthesize('Kumusta', 'fil-PH', 'male');
  assert.equal(audio.toString(), 'mp3');
  assert.match(sent[0].url, /text:synthesize\?key=gkey$/);
  assert.equal(sent[0].body.voice.name, 'fil-PH-Chirp3-HD-Charon');
  assert.deepEqual(sent[1].body.voice, { languageCode: 'fil-PH', ssmlGender: 'MALE' });
  assert.equal(sent[1].body.audioConfig.audioEncoding, 'MP3');
});
