// Recording and reading aloud. Voice input records audio with MediaRecorder,
// converts it to 16 kHz mono WAV, and sends it to our server, which transcribes
// it with Google Speech-to-Text. This works the same on iPhone Safari, iPhone
// home-screen apps and Android, unlike the browser's built-in speech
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

// ---- Converting to WAV ----
// iPhone records AAC in an MP4 container, which Google Speech-to-Text doesn't
// accept. Every browser can decode its own recording, so we decode it here and
// re-encode it as plain 16-bit PCM WAV at 16 kHz, the format Google handles best.
export const TARGET_SAMPLE_RATE = 16000;

export async function toWav(blob, sampleRate = TARGET_SAMPLE_RATE) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    let decoded;
    try {
      decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
    } catch {
      throw new Error("Couldn't read that recording. Please try again.");
    }
    const length = Math.max(1, Math.ceil(decoded.duration * sampleRate));
    const offline = new OfflineAudioContext(1, length, sampleRate);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    const rendered = await offline.startRendering();
    return encodeWav(rendered.getChannelData(0), sampleRate);
  } finally {
    ctx.close?.();
  }
}

export function encodeWav(samples, sampleRate) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const write = (offset, text) => [...text].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  write(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  write(8, 'WAVE');
  write(12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  write(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

// ---- Playing natural voices (MP3 from the server) ----

// One shared <audio> element. iOS only lets a page play sound after a tap, but
// once an element has played from a tap it can play again later on its own.
// unlockSpeech() does that "first play" with a silent clip.
const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';
let player = null;
let currentUrl = null;

function getPlayer() {
  if (!player && typeof Audio !== 'undefined') {
    player = new Audio();
    player.preload = 'auto';
    player.setAttribute('playsinline', '');
  }
  return player;
}

export function base64ToBlob(base64, type = 'audio/mpeg') {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type });
}

// Plays an audio Blob. Resolves true if playback started.
export async function playAudio(blob) {
  const p = getPlayer();
  if (!p || !blob) return false;
  stopSpeaking();
  if (currentUrl) URL.revokeObjectURL(currentUrl);
  currentUrl = URL.createObjectURL(blob);
  p.src = currentUrl;
  try {
    await p.play();
    return true;
  } catch {
    return false;
  }
}

// ---- Phone voice (backup, and the "Phone voice" setting) ----

let unlocked = false;

// iOS only lets a page speak after speech was started from a tap. Call this
// from any tap handler so later, automatic read-alouds work.
export function unlockSpeech() {
  if (unlocked) return;
  unlocked = true;
  const p = getPlayer();
  if (p) {
    p.src = SILENT_WAV;
    p.play().catch(() => {});
  }
  if (window.speechSynthesis) {
    const u = new SpeechSynthesisUtterance(' ');
    u.volume = 0;
    window.speechSynthesis.speak(u);
  }
}

// Apple ships joke voices (Bad News, Bells, Zarvox...) in the same list; skip them.
const NOVELTY = /bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|albert|fred|junior|ralph|kathy|grandma|grandpa|eddy|flo|reed|rocko|sandy|shelley/i;

function pickVoice(lang) {
  const voices = window.speechSynthesis.getVoices().filter((v) => !NOVELTY.test(v.name));
  const exact = voices.filter((v) => v.lang.replace('_', '-').toLowerCase() === lang.toLowerCase());
  const base = lang.split('-')[0].toLowerCase();
  const loose = voices.filter((v) => v.lang.toLowerCase().startsWith(base));
  const pool = exact.length ? exact : loose;
  return (
    pool.find((v) => /premium/i.test(v.name)) ||
    pool.find((v) => /enhanced|neural|natural/i.test(v.name)) ||
    pool.find((v) => v.default) ||
    pool[0]
  );
}

export function canSpeak() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function speak(text, lang, { rate = 0.95 } = {}) {
  if (!canSpeak() || !text) return;
  stopSpeaking();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang;
  u.rate = rate;
  const voice = pickVoice(lang);
  if (voice) u.voice = voice;
  window.speechSynthesis.speak(u);
}

export function stopSpeaking() {
  if (canSpeak()) window.speechSynthesis.cancel();
  if (player && !player.paused) player.pause();
}
