import { en } from './en.ts';

/** Language tags accepted in project and community metadata. Studio itself uses English. */
export type Language = 'en' | 'zh-CN' | 'ja' | 'ko' | 'es';
export const LANGUAGES: readonly { code: Language; name: string }[] = [{ code: 'en', name: 'English' }];

function node(table: unknown, path: string): unknown {
  let cur = table;
  for (const part of path.split('.')) {
    if (cur && typeof cur === 'object' && part in (cur as Record<string, unknown>)) cur = (cur as Record<string, unknown>)[part];
    else return null;
  }
  return cur;
}

const brought = { plugin: {} as Record<string, unknown> };

/** The English phrases in a section, for Settings search. */
export function phrasesUnder(path: string, _language?: Language): string[] {
  const out: string[] = [];
  const collect = (value: unknown) => {
    if (typeof value === 'string') out.push(value);
    else if (value && typeof value === 'object') for (const v of Object.values(value)) collect(v);
  };
  collect(node(en, path));
  collect(node(brought, path));
  return out;
}

/** Register a plugin's English words under its own namespace. */
export function addPluginWords(id: string, files: Record<string, unknown>): void {
  const words = Object.entries(files).find(([path]) => path.endsWith('/en.json'))?.[1];
  if (words && typeof words === 'object') brought.plugin[id] = words;
}

export const currentLanguage = (): Language => 'en';
export const useLanguage = currentLanguage;

export function lookup(path: string, _language?: Language): string {
  const words = node(en, path) ?? node(brought, path);
  return typeof words === 'string' ? words : path;
}

export function useT(): (path: string) => string {
  return lookup;
}
