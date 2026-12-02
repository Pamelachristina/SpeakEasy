// Talks to our own server only. The server holds every API key.
const PASSCODE_KEY = 'speakeasy.passcode';

export function getPasscode() {
  try {
    return localStorage.getItem(PASSCODE_KEY) || '';
  } catch {
    return '';
  }
}

export function setPasscode(value) {
  try {
    if (value) localStorage.setItem(PASSCODE_KEY, value);
    else localStorage.removeItem(PASSCODE_KEY);
  } catch {
    /* private browsing: the passcode just won't be remembered */
  }
}

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function request(path, { body, timeoutMs = 25000, passcode = getPasscode() } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const headers = { 'x-passcode': passcode };
  let payload;
  if (body instanceof FormData) {
    payload = body;
  } else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  try {
    const res = await fetch(`/api/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: payload,
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(data.error || 'Something went wrong. Please try again.', res.status);
    return data;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err.name === 'AbortError') throw new ApiError('The server took too long. Check your connection and try again.', 0);
    throw new ApiError(navigator.onLine === false ? "You're offline. Translation needs an internet connection." : "Couldn't reach the server.", 0);
  } finally {
    clearTimeout(timer);
  }
}

export const api = {
  status: () => request('status'),
  checkPasscode: (passcode) => request('check-passcode', { body: {}, passcode }),
  translate: (text, from, to) => request('translate', { body: { text, from, to } }).then((d) => d.translation),
  suggest: (heard, myLanguageName, theirLanguageName) =>
    request('suggest', { body: { heard, myLanguageName, theirLanguageName } }).then((d) => d.suggestions || []),
  transcribe: (blob, language) => {
    const form = new FormData();
    form.append('language', language);
    form.append('audio', blob, `speech.${blob.type.includes('mp4') ? 'mp4' : 'webm'}`);
    return request('transcribe', { body: form, timeoutMs: 45000 }).then((d) => d.text || '');
  },
};
