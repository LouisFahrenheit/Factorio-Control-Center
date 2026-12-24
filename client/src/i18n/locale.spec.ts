import { describe, it, expect } from 'vitest';
import { formatLanguageDisplayName } from './locale';

describe('formatLanguageDisplayName', () => {
  it('prefers explicit lang_name_<code> translation when present in dictionary', () => {
    const t = (key: string) => (key === 'lang_name_ru' ? 'Русский' : key);
    expect(formatLanguageDisplayName('ru', t)).toBe('Русский');
  });

  it('automatically resolves native language endonyms for newly added locale files without dictionary keys', () => {
    const t = (key: string) => key;
    expect(formatLanguageDisplayName('de', t)).toBe('Deutsch');
    expect(formatLanguageDisplayName('fr', t)).toBe('Français');
    expect(formatLanguageDisplayName('ja', t)).toBe('日本語');
  });
});
