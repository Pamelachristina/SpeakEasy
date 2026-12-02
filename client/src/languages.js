// code: what Google Translate expects. speech: the voice to read it aloud with.
// stt / tts: the Google Speech-to-Text / Text-to-Speech language, when it differs from speech.
export const LANGUAGES = [
  { code: 'en', speech: 'en-US', name: 'English', native: 'English' },
  { code: 'es', speech: 'es-ES', name: 'Spanish', native: 'Español' },
  { code: 'fr', speech: 'fr-FR', name: 'French', native: 'Français' },
  { code: 'de', speech: 'de-DE', name: 'German', native: 'Deutsch' },
  { code: 'it', speech: 'it-IT', name: 'Italian', native: 'Italiano' },
  { code: 'pt', speech: 'pt-BR', name: 'Portuguese', native: 'Português' },
  { code: 'nl', speech: 'nl-NL', name: 'Dutch', native: 'Nederlands' },
  { code: 'sv', speech: 'sv-SE', name: 'Swedish', native: 'Svenska' },
  { code: 'pl', speech: 'pl-PL', name: 'Polish', native: 'Polski' },
  { code: 'el', speech: 'el-GR', name: 'Greek', native: 'Ελληνικά' },
  { code: 'tr', speech: 'tr-TR', name: 'Turkish', native: 'Türkçe' },
  { code: 'ru', speech: 'ru-RU', name: 'Russian', native: 'Русский' },
  { code: 'uk', speech: 'uk-UA', name: 'Ukrainian', native: 'Українська' },
  { code: 'ar', speech: 'ar-SA', tts: 'ar-XA', name: 'Arabic', native: 'العربية', rtl: true },
  { code: 'he', speech: 'he-IL', name: 'Hebrew', native: 'עברית', rtl: true },
  { code: 'hi', speech: 'hi-IN', name: 'Hindi', native: 'हिन्दी' },
  { code: 'zh-CN', speech: 'zh-CN', stt: 'cmn-Hans-CN', tts: 'cmn-CN', name: 'Chinese (Simplified)', native: '简体中文' },
  { code: 'zh-TW', speech: 'zh-TW', stt: 'cmn-Hant-TW', tts: 'cmn-TW', name: 'Chinese (Traditional)', native: '繁體中文' },
  { code: 'ja', speech: 'ja-JP', name: 'Japanese', native: '日本語' },
  { code: 'ko', speech: 'ko-KR', name: 'Korean', native: '한국어' },
  { code: 'vi', speech: 'vi-VN', name: 'Vietnamese', native: 'Tiếng Việt' },
  { code: 'th', speech: 'th-TH', name: 'Thai', native: 'ไทย' },
  { code: 'id', speech: 'id-ID', name: 'Indonesian', native: 'Bahasa Indonesia' },
  { code: 'tl', speech: 'fil-PH', name: 'Filipino', native: 'Filipino' },
];

export function findLanguage(code) {
  return LANGUAGES.find((l) => l.code === code) || LANGUAGES[0];
}
