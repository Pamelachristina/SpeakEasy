import { describe, expect, it } from 'vitest';
import { encodeWav, pickMimeType } from '../audio';
import { LANGUAGES, findLanguage } from '../languages';

describe('pickMimeType', () => {
  it('prefers mp4, which is what iPhone records', () => {
    expect(pickMimeType(() => true)).toBe('audio/mp4');
  });
  it('falls back to webm on browsers without mp4 recording', () => {
    expect(pickMimeType((t) => t.startsWith('audio/webm'))).toBe('audio/webm;codecs=opus');
  });
  it('returns empty string when nothing matches, letting the browser choose', () => {
    expect(pickMimeType(() => false)).toBe('');
  });
});

describe('languages', () => {
  it('has unique codes that pass the server validation', () => {
    const codes = LANGUAGES.map((l) => l.code);
    expect(new Set(codes).size).toBe(codes.length);
    const valid = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
    for (const l of LANGUAGES) {
      expect(l.code).toMatch(valid);
      expect(l.stt || l.speech).toMatch(valid);
    }
  });
  it('falls back to English for unknown codes', () => {
    expect(findLanguage('xx').code).toBe('en');
  });
});

describe('encodeWav', () => {
  it('writes a 16-bit mono PCM WAV header Google can read', async () => {
    const blob = encodeWav(new Float32Array([0, 1, -1, 0.5]), 16000);
    const view = new DataView(await blob.arrayBuffer());
    const tag = (o) => String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(o + i)));
    expect(blob.type).toBe('audio/wav');
    expect(blob.size).toBe(44 + 8);
    expect(tag(0)).toBe('RIFF');
    expect(tag(8)).toBe('WAVE');
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getInt16(46, true)).toBe(32767);
    expect(view.getInt16(48, true)).toBe(-32768);
  });
});
