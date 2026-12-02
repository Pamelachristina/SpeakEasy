import { describe, expect, it } from 'vitest';
import { pickMimeType } from '../audio';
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
    for (const c of codes) expect(c).toMatch(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/);
  });
  it('falls back to English for unknown codes', () => {
    expect(findLanguage('xx').code).toBe('en');
  });
});
