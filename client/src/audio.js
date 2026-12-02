// Recording and reading aloud. Voice input records audio with MediaRecorder and
// sends it to our server to transcribe. This works the same on iPhone Safari,
// iPhone home-screen apps and Android, unlike the browser's built-in speech
// recognition, which iOS doesn't support reliably.

const MIME_CANDIDATES = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
const MIC_IDLE_RELEASE_MS = 90 * 1000;
export const MAX_RECORDING_MS = 30 * 1000;

export function pickMimeType(isSupported) {
  return MIME_CANDIDATES.find((t) => isSupported(t)) || '';
}

export function canRecord() {
  return Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
}

let stream = null;
let releaseTimer = null;

// Keep the mic open for a little while between turns so iOS doesn't ask for
// permission again on every tap, then release it so the mic indicator goes away.
async function getStream() {
  clearTimeout(releaseTimer);
  if (stream && stream.getAudioTracks().some((t) => t.readyState === 'live')) return stream;
  stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  return stream;
}

function scheduleRelease() {
  clearTimeout(releaseTimer);
  releaseTimer = setTimeout(releaseMic, MIC_IDLE_RELEASE_MS);
}

export function releaseMic() {
  clearTimeout(releaseTimer);
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') releaseMic();
  });
}

// Starts recording. Returns { stop(): Promise<Blob|null>, cancel() }.
export async function startRecording({ onAutoStop } = {}) {
  const s = await getStream();
  const mimeType = pickMimeType((t) => MediaRecorder.isTypeSupported?.(t));
  const recorder = new MediaRecorder(s, mimeType ? { mimeType } : undefined);
  const chunks = [];
  const startedAt = Date.now();
  let cancelled = false;

  recorder.ondataavailable = (e) => e.data?.size && chunks.push(e.data);

  const finished = new Promise((resolve) => {
    recorder.onstop = () => {
      scheduleRelease();
      const tooShort = Date.now() - startedAt < 400;
      if (cancelled || tooShort || chunks.length === 0) return resolve(null);
      resolve(new Blob(chunks, { type: recorder.mimeType || mimeType || 'audio/mp4' }));
    };
  });

  recorder.start();
  const autoStop = setTimeout(() => {
    if (recorder.state !== 'inactive') {
      recorder.stop();
      onAutoStop?.();
    }
  }, MAX_RECORDING_MS);

  const stop = () => {
    clearTimeout(autoStop);
    if (recorder.state !== 'inactive') recorder.stop();
    return finished;
  };

  return {
    stop,
    cancel: () => {
      cancelled = true;
      return stop();
    },
  };
}

// ---- Reading aloud ----

let unlocked = false;

// iOS only lets a page speak after speech was started from a tap. Call this
// from any tap handler so later, automatic read-alouds work.
export function unlockSpeech() {
  if (unlocked || !window.speechSynthesis) return;
  const u = new SpeechSynthesisUtterance(' ');
  u.volume = 0;
  window.speechSynthesis.speak(u);
  unlocked = true;
}

function pickVoice(lang) {
  const voices = window.speechSynthesis.getVoices();
  const exact = voices.filter((v) => v.lang.replace('_', '-').toLowerCase() === lang.toLowerCase());
  const base = lang.split('-')[0].toLowerCase();
  const loose = voices.filter((v) => v.lang.toLowerCase().startsWith(base));
  const pool = exact.length ? exact : loose;
  return pool.find((v) => v.localService && /premium|enhanced/i.test(v.name)) || pool.find((v) => v.default) || pool[0];
}

export function canSpeak() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function speak(text, lang, { rate = 0.95 } = {}) {
  if (!canSpeak() || !text) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang;
  u.rate = rate;
  const voice = pickVoice(lang);
  if (voice) u.voice = voice;
  window.speechSynthesis.speak(u);
}

export function stopSpeaking() {
  if (canSpeak()) window.speechSynthesis.cancel();
}
