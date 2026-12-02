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

// One conversation turn in a single request. The server streams JSON lines:
// heard → translation → audio → done. onEvent is called for each as it lands.
async function turn({ audio, ...fields }, onEvent) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v) form.append(k, v);
  if (audio) form.append('audio', audio, 'speech.wav');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  let res;
  try {
    res = await fetch('/api/turn', { method: 'POST', headers: { 'x-passcode': getPasscode() }, body: form, signal: controller.signal });
  } catch (err) {
    clearTimeout(timer);
    if (err.name === 'AbortError') throw new ApiError('The server took too long. Check your connection and try again.', 0);
    throw new ApiError(navigator.onLine === false ? "You're offline. Translation needs an internet connection." : "Couldn't reach the server.", 0);
  }
  if (!res.ok) {
    clearTimeout(timer);
    const data = await res.json().catch(() => ({}));
    throw new ApiError(data.error || 'Something went wrong. Please try again.', res.status);
  }

  let buffered = '';
  const handle = (line) => {
    if (!line.trim()) return;
    const event = JSON.parse(line);
    if (event.type === 'error') throw new ApiError(event.error, 500);
    onEvent(event);
  };
  try {
    if (res.body?.getReader) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffered += decoder.decode(value, { stream: true });
        const lines = buffered.split('\n');
        buffered = lines.pop();
        lines.forEach(handle);
      }
      handle(buffered);
    } else {
      (await res.text()).split('\n').forEach(handle);
    }
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError('The connection dropped. Please try again.', 0);
  } finally {
    clearTimeout(timer);
  }
}

async function speakAudio(text, language, voice) {
  const res = await fetch('/api/speak', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-passcode': getPasscode() },
    body: JSON.stringify({ text, language, voice }),
  });
  if (!res.ok) throw new ApiError('Voice unavailable.', res.status);
  return res.blob();
}

export const api = {
  turn,
  speakAudio,
  status: () => request('status'),
  checkPasscode: (passcode) => request('check-passcode', { body: {}, passcode }),
  translate: (text, from, to) => request('translate', { body: { text, from, to } }).then((d) => d.translation),
  suggest: (heard, myLanguageName, theirLanguageName) =>
    request('suggest', { body: { heard, myLanguageName, theirLanguageName } }).then((d) => d.suggestions || []),
  transcribe: (blob, language) => {
    const form = new FormData();
    form.append('language', language);
    form.append('audio', blob, 'speech.wav');
    return request('transcribe', { body: form, timeoutMs: 45000 }).then((d) => d.text || '');
  },
};
