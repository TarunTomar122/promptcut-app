import * as React from 'react';

import { studioHost } from './host';

interface PluginsWindowState {
  open: boolean;
  page: string | null;
  query?: string;
  sub?: string | null;
}

let state: PluginsWindowState = { open: false, page: null };
const listeners = new Set<() => void>();
const set = (next: PluginsWindowState) => { state = next; for (const l of listeners) l(); };

/**
 * Studio in a browser opens the desktop app information for plugin management.
 */
let desktopOffer: (() => void) | null = null;
export function setDesktopOffer(fn: (() => void) | null): void { desktopOffer = fn; }

/** Open the window: on a list, and on a page in it (none: the list); `query`: what its search starts with. */
export function openPlugins(how: { page?: string | null; query?: string; sub?: string | null } = {}): void {
  if (!studioHost) { desktopOffer?.(); return; }
  set({ open: true, page: how.page ?? null, ...(how.query ? { query: how.query } : {}), sub: how.sub ?? null });
}
export function closePlugins(): void { set({ ...state, open: false, page: null }); }
export function showPluginsPage(page: string | null): void { set({ ...state, page }); }

export function usePluginsWindow(): PluginsWindowState {
  return React.useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => state);
}
