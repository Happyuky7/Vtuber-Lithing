import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { repoJson } from './helpers';
import { detectLocale, isSupportedLocale, supportedLocales } from '../src/locales';

interface LocaleFile { meta: { language: string }; strings: Record<string, string> }

const files = readdirSync(new URL('../src/locales/', import.meta.url)).filter((name) => name.endsWith('.json')).sort();
const load = (file: string) => repoJson<LocaleFile>(`src/locales/${file}`);
const en = load('en.json');
const enKeys = Object.keys(en.strings).sort();
const placeholders = (text: string) => (text.match(/\{[A-Za-z]\w*\}/g) ?? []).sort();

describe('locales', () => {
  it('there are the 10 languages the app offers', () => {
    expect(files).toHaveLength(10);
    expect(supportedLocales).toHaveLength(10);
    for (const locale of supportedLocales) expect(files).toContain(`${locale.toLowerCase()}.json`);
  });

  describe.each(files)('%s', (file) => {
    const locale = load(file);

    it('parses and names its language', () => {
      expect(typeof locale.meta?.language).toBe('string');
      expect(locale.meta.language.trim()).not.toBe('');
    });

    it('has exactly the keys of en.json', () => {
      const keys = Object.keys(locale.strings).sort();
      expect(keys.filter((key) => !(key in en.strings)), 'keys en.json does not have').toEqual([]);
      expect(enKeys.filter((key) => !(key in locale.strings)), 'keys missing').toEqual([]);
    });

    it('has no empty or non-string value', () => {
      const bad = Object.entries(locale.strings).filter(([, value]) => typeof value !== 'string' || value.trim() === '').map(([key]) => key);
      expect(bad).toEqual([]);
    });

    it('keeps every placeholder of the English text, and adds none', () => {
      const wrong = enKeys.filter((key) => typeof locale.strings[key] === 'string' && placeholders(locale.strings[key]).join() !== placeholders(en.strings[key]).join());
      expect(wrong.map((key) => `${key}: en ${placeholders(en.strings[key]).join(' ')} / ${placeholders(locale.strings[key]).join(' ')}`)).toEqual([]);
    });
  });

  it('system languages map to a supported locale', () => {
    expect(detectLocale(['pt-BR'])).toBe('pt');
    expect(detectLocale(['zh-Hans-CN'])).toBe('zh-CN');
    expect(detectLocale(['zh-TW'])).toBeUndefined();
    expect(detectLocale(['xx', 'ja-JP'])).toBe('ja');
    expect(isSupportedLocale('zh-CN')).toBe(true);
    expect(isSupportedLocale('zh-cn')).toBe(false);
  });
});
