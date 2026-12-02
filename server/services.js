// Real clients for the outside APIs. Everything here runs on the server only,
// so API keys never reach the phone.
const fs = require('fs');
const path = require('path');
const OpenAI = require('openai');
const { toFile } = require('openai');
const { Translate } = require('@google-cloud/translate').v2;

const LOCAL_KEY_FILE = path.join(__dirname, '..', 'credentials', 'google-cloud-key.json');

// Google Translate accepts three kinds of credentials. Pick whichever is set:
//  1. GOOGLE_TRANSLATE_API_KEY: a plain API key (easiest for hosting)
//  2. GOOGLE_CREDENTIALS_JSON: the whole service-account JSON pasted into one env var
//  3. GOOGLE_APPLICATION_CREDENTIALS or credentials/google-cloud-key.json: a key file on disk
function googleTranslateOptions(env = process.env) {
  if (env.GOOGLE_TRANSLATE_API_KEY) return { key: env.GOOGLE_TRANSLATE_API_KEY };
  if (env.GOOGLE_CREDENTIALS_JSON) {
    const credentials = JSON.parse(env.GOOGLE_CREDENTIALS_JSON);
    return { credentials, projectId: credentials.project_id };
  }
  if (env.GOOGLE_APPLICATION_CREDENTIALS) return {};
  if (fs.existsSync(LOCAL_KEY_FILE)) return { keyFilename: LOCAL_KEY_FILE };
  return null;
}

function createServices(env = process.env) {
  const googleOptions = googleTranslateOptions(env);
  const translator = googleOptions ? new Translate(googleOptions) : null;
  const openai = env.OPENAI_API_KEY ? new OpenAI({ apiKey: env.OPENAI_API_KEY }) : null;

  const suggestModel = env.OPENAI_SUGGEST_MODEL || 'gpt-4o-mini';
  const transcribeModel = env.OPENAI_TRANSCRIBE_MODEL || 'gpt-4o-mini-transcribe';

  return {
    status: {
      translate: Boolean(translator),
      transcribe: Boolean(openai),
      suggest: Boolean(openai),
    },

    async translate(text, from, to) {
      if (!translator) throw new ServiceUnavailable('Translation is not configured on the server.');
      const [translation] = await translator.translate(text, { from, to });
      return translation;
    },

    async transcribe(buffer, mimeType, language) {
      if (!openai) throw new ServiceUnavailable('Voice transcription is not configured on the server.');
      const file = await toFile(buffer, `speech.${extensionFor(mimeType)}`, { type: mimeType });
      const result = await openai.audio.transcriptions.create({
        file,
        model: transcribeModel,
        ...(language ? { language } : {}),
      });
      return (result.text || '').trim();
    },

    async suggest({ heard, myLanguageName, theirLanguageName }) {
      if (!openai) throw new ServiceUnavailable('Reply suggestions are not configured on the server.');
      const completion = await openai.chat.completions.create({
        model: suggestModel,
        temperature: 0.7,
        max_tokens: 200,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              'You help a traveler hold a spoken conversation through a translator app. ' +
              'Reply only with JSON of the form {"suggestions": ["...", "...", "..."]}. ' +
              'Give exactly three short, natural replies (under 15 words each) the traveler could say next, ' +
              `written in ${myLanguageName}. No numbering, no quotes, no explanations.`,
          },
          {
            role: 'user',
            content: `The other person (speaking ${theirLanguageName}) just said, translated: "${heard}"`,
          },
        ],
      });
      return parseSuggestions(completion.choices[0]?.message?.content);
    },
  };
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

function extensionFor(mimeType = '') {
  if (mimeType.includes('webm')) return 'webm';
  if (mimeType.includes('mp4') || mimeType.includes('m4a') || mimeType.includes('aac')) return 'mp4';
  if (mimeType.includes('ogg')) return 'ogg';
  if (mimeType.includes('wav')) return 'wav';
  if (mimeType.includes('mpeg') || mimeType.includes('mp3')) return 'mp3';
  return 'webm';
}

class ServiceUnavailable extends Error {
  constructor(message) {
    super(message);
    this.status = 503;
    this.expose = true;
  }
}

module.exports = { createServices, parseSuggestions, extensionFor, googleTranslateOptions };
