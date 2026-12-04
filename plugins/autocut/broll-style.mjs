/**
 * The project's B-roll style: one of five looks for the B-roll Promptcut makes (the stickers, the framed shots, the
 * arrows, the numbers), picked once in the Auto panel and kept for the whole project: Punchy (the default), Notebook,
 * Swiss, Desktop and Terminal. The looks live in the B-roll kit's stylesheet (library/broll/kit/kit.css), each under
 * `--broll-style` on a shot's page; a shot gets the project's style as an override of its page's :root, so switching
 * restyles every shot already made at once, nothing made again.
 */
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BROLL_STYLES = Object.freeze([
  { id: 'punchy', name: 'Punchy', about: 'Bold stickers, arrows, slams' },
  { id: 'notebook', name: 'Notebook', about: 'Grid paper, handwriting, marker' },
  { id: 'swiss', name: 'Swiss', about: 'Big clean type, one accent' },
  { id: 'desktop', name: 'Desktop', about: 'Bold windows, hard shadows' },
  { id: 'terminal', name: 'Terminal', about: 'Amber screen, typed lines' },
]);
export const DEFAULT_BROLL_STYLE = 'punchy';
const FILE = join('.promptcut', 'broll-style.json');
const VAR = '--broll-style';
/* the kit's files a shot's folder needs for every style */
const KIT_FILES = ['kit.css', 'LilitaOne-Regular.ttf', 'Caveat.ttf', 'ArchivoBlack-Regular.ttf', 'OFL.txt', 'OFL-Caveat.txt', 'OFL-ArchivoBlack.txt'];

export const isBrollStyle = (id) => BROLL_STYLES.some((s) => s.id === id);

/** The project's B-roll style (Punchy until one is picked). */
export async function readBrollStyle(root) {
  try {
    const { style } = JSON.parse(await readFile(join(root, FILE), 'utf8'));
    return isBrollStyle(style) ? style : DEFAULT_BROLL_STYLE;
  } catch { return DEFAULT_BROLL_STYLE; }
}

export async function writeBrollStyle(root, style) {
  await mkdir(join(root, '.promptcut'), { recursive: true });
  await writeFile(join(root, FILE), JSON.stringify({ style }));
}

/** A shot's overrides with the style on its page's :root (any style before taken off it). */
export function withBrollStyle(overrides, style) {
  const list = (overrides ?? []).map((o) => {
    if (o?.at !== ':root' || !o.style || !(VAR in o.style)) return o;
    const { [VAR]: _, ...rest } = o.style;
    return Object.keys(rest).length ? { ...o, style: rest } : null;
  }).filter(Boolean);
  return style && style !== DEFAULT_BROLL_STYLE ? [...list, { at: ':root', style: { [VAR]: style } }] : list;
}

/** The kit as Promptcut ships it (beside the B-roll templates of its library). */
function kitDir() {
  const saved = fileURLToPath(import.meta.resolve('promptcut/kernel/server/saved'));
  return join(dirname(saved), '..', '..', 'library', 'broll', 'kit');
}

/**
 * The B-roll templates a project took before the styles came (their kit has no `--broll-style`): given the kit as it
 * is now, so a style shows on them too. A kit the person changed (it has the styles) is left as it is.
 */
export async function refreshKits(root) {
  const base = join(root, 'saved', 'promptcut');
  const folders = await readdir(base, { withFileTypes: true }).catch(() => []);
  const kit = kitDir();
  for (const folder of folders) {
    if (!folder.isDirectory() || !folder.name.startsWith('broll-')) continue;
    const dir = join(base, folder.name);
    const css = await readFile(join(dir, 'kit.css'), 'utf8').catch(() => null);
    if (css == null || css.includes(VAR)) continue;
    for (const file of KIT_FILES) await copyFile(join(kit, file), join(dir, file)).catch(() => {});
  }
}
