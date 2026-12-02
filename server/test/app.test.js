const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { createApp } = require('../app');
const { parseSuggestions, extensionFor, googleTranslateOptions } = require('../services');

const calls = [];
const fakeServices = {
  status: { translate: true, transcribe: true, suggest: true },
  async translate(text, from, to) {
    calls.push(['translate', text, from, to]);
    if (text === 'boom') throw new Error('secret upstream detail');
    return `[${to}] ${text}`;
  },
  async transcribe(buffer, mime, lang) {
    calls.push(['transcribe', buffer.length, mime, lang]);
    return 'hola';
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

test('transcribe accepts an iPhone-style mp4 upload', async () => {
  const form = new FormData();
  form.append('language', 'es');
  form.append('audio', new Blob([Buffer.alloc(2048)], { type: 'audio/mp4' }), 'speech.mp4');
  const r = await fetch(base + '/api/transcribe', { method: 'POST', headers: { 'x-passcode': 'letmein' }, body: form });
  assert.deepEqual(await r.json(), { text: 'hola' });
  assert.deepEqual(calls.at(-1), ['transcribe', 2048, 'audio/mp4', 'es']);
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

test('extensionFor maps recorder formats', () => {
  assert.equal(extensionFor('audio/mp4'), 'mp4');
  assert.equal(extensionFor('audio/webm;codecs=opus'), 'webm');
  assert.equal(extensionFor(''), 'webm');
});

test('google credentials prefer API key, then JSON env', () => {
  assert.deepEqual(googleTranslateOptions({ GOOGLE_TRANSLATE_API_KEY: 'k' }), { key: 'k' });
  const opts = googleTranslateOptions({ GOOGLE_CREDENTIALS_JSON: '{"project_id":"p","client_email":"x"}' });
  assert.equal(opts.projectId, 'p');
});
