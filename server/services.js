// Real clients for the outside APIs. Everything here runs on the server only,
// so API keys never reach the phone.
const fs = require('fs');
const path = require('path');
const Anthropic = require('@anthropic-ai/sdk');
const { Translate } = require('@google-cloud/translate').v2;
const { GoogleAuth } = require('google-auth-library');

const LOCAL_KEY_FILE = path.join(__dirname, '..', 'credentials', 'google-cloud-key.json');
const SPEECH_REST_URL = 'https://speech.googleapis.com/v1/speech:recognize';
const TTS_REST_URL = 'https://texttospeech.googleapis.com/v1/text:synthesize';

// Natural-sounding Google voices. "Chirp 3 HD" voices are Google's most
// human-like; where a language doesn't have one, Google picks its best default.
const VOICE_NAMES = { female: 'Aoede', male: 'Charon' };

// Google (Translate, Speech-to-Text and Text-to-Speech) accepts three kinds of credentials.
// Pick whichever is set:
//  1. GOOGLE_API_KEY: a plain API key (easiest for hosting)
//  2. GOOGLE_CREDENTIALS_JSON: the whole service-account JSON pasted into one env var
//  3. GOOGLE_APPLICATION_CREDENTIALS or credentials/google-cloud-key.json: a key file on disk
function googleAuth(env = process.env) {
  const key = env.GOOGLE_API_KEY || env.GOOGLE_TRANSLATE_API_KEY;
  if (key) return { apiKey: key };
  if (env.GOOGLE_CREDENTIALS_JSON) {
    const credentials = JSON.parse(env.GOOGLE_CREDENTIALS_JSON);
    return { clientOptions: { credentials, projectId: credentials.project_id } };
  }
  if (env.GOOGLE_APPLICATION_CREDENTIALS) return { clientOptions: {} };
  if (fs.existsSync(LOCAL_KEY_FILE)) return { clientOptions: { keyFilename: LOCAL_KEY_FILE } };
  return null;
}

const SUGGESTION_SCHEMA = {
  type: 'object',
  properties: {
    suggestions: { type: 'array', items: { type: 'string' } },
  },
  required: ['suggestions'],
  additionalProperties: false,
};

function createServices(env = process.env, { fetchImpl = globalThis.fetch } = {}) {
  const google = googleAuth(env);
  const translator = google ? new Translate(google.apiKey ? { key: google.apiKey } : google.clientOptions) : null;
  const googleAuthClient = google?.clientOptions
    ? new GoogleAuth({ ...google.clientOptions, scopes: ['https://www.googleapis.com/auth/cloud-platform'] })
    : null;

  // Calls a Google REST API with either the API key or the service account.
  async function googleRest(url, body, label) {
    const headers = { 'content-type': 'application/json' };
    let target = url;
    if (google.apiKey) target = `${url}?key=${encodeURIComponent(google.apiKey)}`;
    else Object.assign(headers, await googleAuthClient.getRequestHeaders());
    const res = await fetchImpl(target, { method: 'POST', headers, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(`${label} ${res.status}: ${data.error?.message || 'request failed'}`);
      err.upstreamStatus = res.status;
      throw err;
    }
    return data;
  }
  const claude = env.ANTHROPIC_API_KEY ? new Anthropic({ apiKey: env.ANTHROPIC_API_KEY }) : null;
  const suggestModel = env.CLAUDE_MODEL || 'claude-opus-5-5';

  return {
    status: {
      translate: Boolean(translator),
      transcribe: Boolean(google),
      speak: Boolean(google),
      suggest: Boolean(claude),
    },

    async translate(text, from, to) {
      if (!translator) throw new ServiceUnavailable('Translation is not configured on the server.');
      const [translation] = await translator.translate(text, { from, to });
      return translation;
    },

    // The phone sends 16 kHz mono WAV (it converts its recording first), which
    // Google Speech-to-Text accepts as LINEAR16 on every account.
    async transcribe(buffer, mimeType, language) {
      if (!google) throw new ServiceUnavailable('Voice transcription is not configured on the server.');
      const request = {
        config: {
          encoding: 'LINEAR16',
          sampleRateHertz: wavSampleRate(buffer) || 16000,
          languageCode: language || 'en-US',
          enableAutomaticPunctuation: true,
        },
        audio: { content: buffer.toString('base64') },
      };
      const { results } = await googleRest(SPEECH_REST_URL, request, 'Speech-to-Text');
      return (results || [])
        .map((r) => r.alternatives?.[0]?.transcript || '')
        .join(' ')
        .trim();
    },

    // Returns MP3 bytes of the text read aloud by a natural Google voice.
    async synthesize(text, languageCode, voice = 'female') {
      if (!google) throw new ServiceUnavailable('Natural voices are not configured on the server.');
      const audioConfig = { audioEncoding: 'MP3' };
      const name = VOICE_NAMES[voice] && `${languageCode}-Chirp3-HD-${VOICE_NAMES[voice]}`;
      const gender = voice === 'male' ? 'MALE' : 'FEMALE';
      let data;
      try {
        data = await googleRest(TTS_REST_URL, { input: { text }, voice: { languageCode, name }, audioConfig }, 'Text-to-Speech');
      } catch (err) {
        if (err.upstreamStatus !== 400 || !name) throw err;
        // This language has no Chirp 3 HD voice: let Google choose its best one.
        data = await googleRest(TTS_REST_URL, { input: { text }, voice: { languageCode, ssmlGender: gender }, audioConfig }, 'Text-to-Speech');
      }
      return Buffer.from(data.audioContent || '', 'base64');
    },

    async suggest({ heard, myLanguageName, theirLanguageName }) {
      if (!claude) throw new ServiceUnavailable('Reply suggestions are not configured on the server.');
      const response = await claude.beta.messages.create({
        model: suggestModel,
        max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: {
          effort: 'low',
          format: { type: 'json_schema', schema: SUGGESTION_SCHEMA },
        },
        system:
          'You help a traveler hold a spoken conversation through a translator app. ' +
          'Give exactly three short, natural replies (under 15 words each) the traveler could say next, ' +
          `written in ${myLanguageName}. Vary them: for example a direct answer, a follow-up question, and a polite closing.`,
        messages: [
          {
            role: 'user',
            content: `The other person (speaking ${theirLanguageName}) just said, translated: "${heard}"`,
          },
        ],
      });
      if (response.stop_reason === 'refusal') return [];
      const text = response.content.find((b) => b.type === 'text')?.text;
      return parseSuggestions(text);
    },
  };
}

// Reads the sample rate from a WAV header, so the server doesn't have to trust the client.
function wavSampleRate(buffer) {
  if (buffer.length < 28 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') return null;
  return buffer.readUInt32LE(24);
}

function parseSuggestions(content) {
  try {
    const parsed = JSON.parse(content || '{}');
    const list = Array.isArray(parsed) ? parsed : parsed.suggestions;
    if (!Array.isArray(list)) return [];
    return list
      .filter((s) => typeof s === 'string')
      .map((s) => s.replace(/^\s*\d+[.)]\s*/, '').replace(/^["“]|["”]$/g, '').trim())
      .filter(Boolean)
      .slice(0, 3);
  } catch {
    return [];
  }
}

class ServiceUnavailable extends Error {
  constructor(message) {
    super(message);
    this.status = 503;
    this.expose = true;
  }
}

module.exports = { createServices, parseSuggestions, googleAuth, wavSampleRate };
