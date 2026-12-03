/**
 * Promptcut's app: Studio in the desktop host (with its panels), where the editor is kept simple: a few library tabs,
 * no inspector until asked for, the timeline's everyday tools only. The full Studio (in a browser) keeps everything.
 * Set on <html data-promptcut="app"> by applyStudioHost (lib/host), so it is read the same by plugins and in tests.
 */
export const inPromptcutApp = (): boolean => globalThis.document?.documentElement?.dataset?.promptcut === 'app';

/** The library's categories Promptcut's app starts with off (the person can turn them on in Settings › Advanced). */
export const APP_CATEGORIES_OFF: readonly string[] = ['voice', 'template', 'sound', 'sticker', 'filter', 'effect', 'transition', 'broll'];

/** Never a tab in Promptcut's app, however the library is arranged: B-roll's kit templates are the agent's to use (spots, Make it). */
export const APP_CATEGORIES_HIDDEN: readonly string[] = ['broll'];
