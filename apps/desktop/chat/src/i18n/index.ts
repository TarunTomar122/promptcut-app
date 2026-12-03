import { enUS } from './locales/en-US';
import { lookup } from './lookup';

export const useUiLocale = (): string => 'en';

export function useT(): (path: string) => string {
  return translate;
}

export function translate(path: string): string {
  return lookup(enUS, path);
}
