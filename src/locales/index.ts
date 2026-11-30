import type { Locale } from '../app/settings';
import es from './es.json';
import en from './en.json';
import pt from './pt.json';
import fr from './fr.json';
import de from './de.json';
import it from './it.json';
import ru from './ru.json';
import ja from './ja.json';
import ko from './ko.json';
import zhCn from './zh-cn.json';

const dictionaries = { es, en, pt, fr, de, it, ru, ja, ko, 'zh-CN': zhCn } as const;
export type TranslationKey = keyof typeof es.strings;
export type Translate = (key: TranslationKey) => string;
export interface TranslationInfo { language: string; translators: Array<{ name: string; url: string }>; }

/** Every selectable language, in the order the language pickers list them. */
export const supportedLocales = Object.keys(dictionaries) as Locale[];

export function isSupportedLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (supportedLocales as string[]).includes(value);
}

/** `<option>` list for a language picker; each language is named in its own language. */
export function localeOptions(): string {
  return supportedLocales.map((locale) => `<option value="${locale}" data-flag="${locale}">${dictionaries[locale].meta.language}</option>`).join('');
}

/** Best match for the system languages (e.g. `pt-BR` → `pt`, `zh-Hans-CN` → `zh-CN`), or undefined. */
export function detectLocale(languages: readonly string[]): Locale | undefined {
  for (const language of languages) {
    const tag = language.toLowerCase();
    if (tag.startsWith('zh')) {
      // Only Simplified Chinese is translated; Traditional variants keep the fallback.
      if (/^zh(-hans)?(-(cn|sg|my))?$/.test(tag) || tag.startsWith('zh-hans')) return 'zh-CN';
      continue;
    }
    const base = tag.split('-')[0];
    if (isSupportedLocale(base)) return base;
  }
  return undefined;
}

export function translator(locale: Locale): Translate {
  return (key) => (dictionaries[locale]?.strings as Partial<Record<TranslationKey, string>>)[key] ?? en.strings[key] ?? es.strings[key];
}

export function translationInfo(locale: Locale): TranslationInfo {
  return dictionaries[locale]?.meta ?? es.meta;
}
