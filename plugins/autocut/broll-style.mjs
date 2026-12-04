/**
 * The project's B-roll style: one of five looks for the B-roll Promptcut makes (the stickers, the framed shots, the
 * arrows, the numbers), picked once in the Auto panel and kept for the whole project: Punchy (the default), Notebook,
 * Swiss, Desktop and Terminal. The looks live in the B-roll kit's stylesheet (library/broll/kit/kit.css), each under
 * `--broll-style` on a shot's page; a shot gets the project's style as an override of its page's :root, so switching
 * restyles every shot already made at once, nothing made again. The pick is kept in the film itself (a meta tag, as the
 * Sound setting is), so an undo takes the pick back with the shots.
 */
import { createHash } from 'node:crypto';
import { access, copyFile, readFile, readdir } from 'node:fs/promises';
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
const VAR = '--broll-style';
const META = /^<meta name="promptcut-broll-style" content="([a-z]+)">$/m;
/** The B-roll templates built on the kit (the styles reach them); the library's others keep their own look. */
export const STYLED_TEMPLATES = Object.freeze(['app-icon-pop', 'gif-reaction', 'list', 'meme-cut', 'screenshot-zoom', 'stat', 'sticker-title', 'tweet-highlight', 'versus']);
const STYLED = new RegExp(`^saved/promptcut/broll-(${STYLED_TEMPLATES.join('|')})/`);
/* the kit's stylesheet as Promptcut shipped it before the styles came (sha-256): only these are replaced */
const STOCK_KITS = new Set(['9b3c870d01471df13895f01f568ca93151a95ad1152fc0e0b3a2fd5eea400b95', 'c2bc9489f7baeeafe21577dbeb9c32a320644aac946d88ea47bb394f2b8ab3b1']);
const FONTS = ['Caveat.ttf', 'ArchivoBlack-Regular.ttf', 'OFL-Caveat.txt', 'OFL-ArchivoBlack.txt'];

export const isBrollStyle = (id) => BROLL_STYLES.some((s) => s.id === id);
/** A clip made from a template the styles reach. */
export const styledClip = (clip) => STYLED.test(String(clip?.src ?? ''));

/** The B-roll style a film's text keeps (Punchy when none was picked). */
export function brollStyleOf(text) {
  const id = META.exec(String(text ?? ''))?.[1];
  return isBrollStyle(id) ? id : DEFAULT_BROLL_STYLE;
}

/** The project's B-roll style, from its film. */
export async function readBrollStyle(root) {
  return brollStyleOf(await readFile(join(root, 'film.html'), 'utf8').catch(() => ''));
}

/** A film's text with its B-roll style kept in it (beside the Sound setting, in its head). */
export function withBrollStyleMeta(film, text, style) {
  const tag = `<meta name="promptcut-broll-style" content="${style}">`;
  if (META.test(text)) return text.replace(META, tag);
  const { layout } = film.readFilmFile(text);
  const head = text.slice(0, layout.bodyStart);
  const body = /<body\b[^>]*>$/i.exec(head);
  const at = layout.headEnd >= 0 ? layout.headEnd : body?.index ?? layout.bodyStart;
  return `${text.slice(0, at)}\n${tag}\n${text.slice(at)}`;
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
 * The B-roll templates a project took before the styles came: their stylesheet, when it is still exactly as
 * Promptcut shipped it, given the one with the styles, and the styles' fonts added. A stylesheet the person changed is
 * never written over: its folder is answered in `kept`, its shots keep their own look.
 * @returns {Promise<{ kept: string[] }>}
 */
export async function refreshKits(root) {
  const base = join(root, 'saved', 'promptcut');
  const folders = await readdir(base, { withFileTypes: true }).catch(() => []);
  const kit = kitDir();
  const kept = [];
  for (const folder of folders) {
    if (!folder.isDirectory() || !STYLED_TEMPLATES.some((t) => folder.name === `broll-${t}`)) continue;
    const dir = join(base, folder.name);
    const css = await readFile(join(dir, 'kit.css'), 'utf8').catch(() => null);
    if (css == null || css.includes(VAR)) continue;
    if (!STOCK_KITS.has(createHash('sha256').update(css).digest('hex'))) { kept.push(folder.name); continue; }
    for (const font of FONTS) {
      if (await access(join(dir, font)).then(() => true, () => false)) continue;
      await copyFile(join(kit, font), join(dir, font));
    }
    await copyFile(join(kit, 'kit.css'), join(dir, 'kit.css'));
  }
  return { kept };
}
