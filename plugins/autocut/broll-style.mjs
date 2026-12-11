/**
 * The project's B-roll style: one of five looks for the B-roll Promptcut makes (the stickers, the framed shots, the
 * arrows, the numbers), picked once in the Auto panel and kept for the whole project: Notebook (the default), Swiss,
 * Desktop, Terminal and Explainer. The looks live in the B-roll kit's stylesheet (library/broll/kit/kit.css), each under
 * `--broll-style` on a shot's page; a shot gets the project's style as an override of its page's :root, so switching
 * restyles every shot already made at once, nothing made again. The pick is kept in the film itself (a meta tag, as the
 * Sound setting is), so an undo takes the pick back with the shots.
 */
import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BROLL_STYLES = Object.freeze([
  { id: 'notebook', name: 'Notebook', about: 'Grid paper, handwriting, marker' },
  { id: 'swiss', name: 'Swiss', about: 'Big clean type, one accent' },
  { id: 'desktop', name: 'Desktop', about: 'Bold windows, hard shadows' },
  { id: 'terminal', name: 'Terminal', about: 'Amber screen, typed lines' },
  { id: 'explainer', name: 'Explainer', about: 'Photo prints, torn paper, highlighter' },
]);
export const DEFAULT_BROLL_STYLE = 'notebook';
const VAR = '--broll-style';
const META = /^<meta name="promptcut-broll-style" content="([a-z]+)">$/m;
/** The B-roll templates built on the kit (the styles reach them); the library's others keep their own look. */
export const STYLED_TEMPLATES = Object.freeze(['app-icon-pop', 'gif-reaction', 'list', 'meme-cut', 'screenshot-zoom', 'stat', 'sticker-title', 'tweet-highlight', 'versus']);
const STYLED = new RegExp(`^saved/promptcut/broll-(${STYLED_TEMPLATES.join('|')})/`);
/* every kit stylesheet Promptcut shipped before this one (sha-256 of its text, its end trimmed and a custom style
   taken out): only these are replaced */
const STOCK_KITS = new Set([
  'cf4b5179c31f8d0488d1dcbfb18b16862c11054ab1111ae02eea4ba893c8e099',
  'e3d0cd007a65ded6dc1288043f4abb383c536fd811f74a6e9a1a62ff367971c7',
  '1c4c9f79255a37409040cb41dd2b1b0d5f5dab82d6b7fc9d8836e425c4567d84',
  '3fe5b1b016bd2edb88903ab43a3c2f7f5837ca06e061a1c1d976adc130dfa670',
]);
/* every kit script Promptcut shipped before this one (each template's frames.js): only these are replaced */
const STOCK_FRAMES = new Set(['7dfc1a2eaae091bbd85534bc3c5af98e26e65aaad6d3b78273acf894d07a9daa']);
const FONTS = ['Caveat.ttf', 'ArchivoBlack-Regular.ttf', 'OFL-Caveat.txt', 'OFL-ArchivoBlack.txt'];
const sha = (text) => createHash('sha256').update(text.trimEnd()).digest('hex');

export const isBrollStyle = (id) => id === 'custom' || BROLL_STYLES.some((s) => s.id === id);
/** A clip made from a template the styles reach. */
export const styledClip = (clip) => STYLED.test(String(clip?.src ?? ''));

/** The B-roll style a film's text keeps (Notebook when none was picked, or one no longer offered). */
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
 * The B-roll templates a project took from an older Promptcut: their stylesheet, when it is still exactly as
 * Promptcut shipped it (a style of the person's own in it aside), given today's, and the styles' fonts added. A
 * stylesheet the person changed is never written over: its folder is answered in `kept`, its shots keep their own look.
 * @returns {Promise<{ kept: string[] }>}
 */
export async function refreshKits(root) {
  const base = join(root, 'saved', 'promptcut');
  const folders = await readdir(base, { withFileTypes: true }).catch(() => []);
  const kit = kitDir();
  const current = sha(await readFile(join(kit, 'kit.css'), 'utf8'));
  const kept = [];
  for (const folder of folders) {
    if (!folder.isDirectory() || !STYLED_TEMPLATES.some((t) => folder.name === `broll-${t}`)) continue;
    const dir = join(base, folder.name);
    const frames = await readFile(join(dir, 'frames.js'), 'utf8').catch(() => null);
    if (frames != null && STOCK_FRAMES.has(sha(frames))) await copyFile(join(kit, 'kit.js'), join(dir, 'frames.js'));
    const css = await readFile(join(dir, 'kit.css'), 'utf8').catch(() => null);
    if (css == null) continue;
    const shipped = sha(withCustomCss(css, null));
    if (shipped === current) continue;
    if (!STOCK_KITS.has(shipped)) { kept.push(folder.name); continue; }
    for (const font of FONTS) {
      if (await access(join(dir, font)).then(() => true, () => false)) continue;
      await copyFile(join(kit, font), join(dir, font));
    }
    await copyFile(join(kit, 'kit.css'), join(dir, 'kit.css'));
  }
  /* the project's own style, when it made one, written into every stylesheet that has the styles */
  const custom = await readCustomStyle(root);
  if (custom) await writeCustomKits(root, custom);
  return { kept };
}

/* ── Your own: a style made from the person's words, an example video or a picture ── */

const CUSTOM_FILE = join('.promptcut', 'broll-custom-style.json');
const CUSTOM_START = '/* custom style: made from the person\'s example (broll-style.mjs) */';
const CUSTOM_END = '/* end of the custom style */';
const COLOR = /^(#[0-9a-f]{3,8}|transparent)$/i;
/* a background: a colour, or a gradient of colours only (nothing that could close the rule) */
const PAINT = /^(#[0-9a-f]{3,8}|(linear|radial)-gradient\([#0-9a-z ,.%-]{1,240}\))$/i;
const FONTS_OF = {
  lilita: 'Lilita, system-ui, sans-serif', caveat: 'Caveat, cursive', archivo: '"Archivo Black", system-ui, sans-serif',
  sans: 'system-ui, -apple-system, "Helvetica Neue", sans-serif', mono: '"IBM Plex Mono", ui-monospace, Menlo, monospace', serif: 'Georgia, "Times New Roman", serif',
};
const pick = (value, list, otherwise) => (list.includes(value) ? value : otherwise);
const color = (value, otherwise) => (typeof value === 'string' && COLOR.test(value.trim()) ? value.trim() : otherwise);
const num = (value, lo, hi, otherwise) => (Number.isFinite(Number(value)) ? Math.min(hi, Math.max(lo, Number(value))) : otherwise);

/** The agent's answer as a style the kit can draw: every value checked against what it may be, else a plain default. */
export function customSpec(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const words = (s, n) => String(s ?? '').replace(/[^\p{L}\p{N} '&,.-]/gu, '').trim().slice(0, n);
  const page = raw.page ?? {}, sticker = raw.sticker ?? {}, frame = raw.frame ?? {};
  return {
    name: words(raw.name, 24) || 'Your own',
    about: words(raw.about, 60),
    background: typeof page.background === 'string' && PAINT.test(page.background.trim()) ? page.background.trim() : '#111111',
    ink: color(page.ink, '#ffffff'),
    font: pick(raw.font, Object.keys(FONTS_OF), 'sans'),
    accent: color(raw.accent, '#ffd23f'),
    accent2: color(raw.accent2, '#e8312a'),
    sticker: {
      fill: color(sticker.fill, '#ffd23f'), ink: color(sticker.ink, '#111111'), upper: sticker.case === 'upper',
      tilt: num(sticker.tilt, -8, 8, 0), radius: num(sticker.radius, 0, 1, 0.12),
      shadow: pick(sticker.shadow, ['none', 'drop', 'hard'], 'drop'), border: pick(sticker.border, ['none', 'thin', 'thick'], 'none'),
      underline: sticker.underline === 'accent',
    },
    frame: {
      border: color(frame.border, 'transparent'), radius: num(frame.radius, 0, 3, 0.65), tilt: num(frame.tilt, -4, 4, 0),
      shadow: pick(frame.shadow, ['none', 'soft', 'hard'], 'soft'),
    },
    arrow: color(raw.arrow, '#ffffff'),
    highlight: color(raw.highlight, '#ff8a00bf'),
  };
}

/** The kit's rules for a custom style (`--broll-style: custom`), drawn from its checked spec. */
export function customCss(spec) {
  const s = spec.sticker, f = spec.frame, font = FONTS_OF[spec.font];
  const stickerShadow = s.shadow === 'hard' ? `calc(.7 * var(--unit)) calc(.7 * var(--unit)) 0 ${s.ink}` : s.shadow === 'drop' ? '0 .10em 0 #0008' : 'none';
  const frameShadow = f.shadow === 'hard' ? `calc(.9 * var(--unit)) calc(.9 * var(--unit)) 0 ${spec.ink}` : f.shadow === 'soft' ? '0 calc(1.2 * var(--unit)) calc(3 * var(--unit)) #0006' : 'none';
  const border = s.border === 'thick' ? `calc(.4 * var(--unit)) solid ${s.ink}` : s.border === 'thin' ? `2px solid ${s.ink}` : '0';
  return `${CUSTOM_START}
@container style(--broll-style: custom) {
  body { background: ${spec.background}; color: ${spec.ink}; }
  .sticker, .stat-value, .versus-mark { font-family: ${font}; text-transform: ${s.upper ? 'uppercase' : 'none'}; }
  .sticker { --tilt: ${s.tilt}deg; --sticker: ${s.fill}; --ink: ${s.ink}; border-radius: ${s.radius}em; box-shadow: ${stickerShadow}; border: ${border};${s.underline ? ` border-bottom: calc(.45 * var(--unit)) solid ${spec.accent};` : ''} }
  .red { --sticker: ${s.fill === 'transparent' ? 'transparent' : spec.accent2}; --ink: ${s.fill === 'transparent' ? spec.accent2 : s.ink}; }
  .green { --sticker: ${s.fill === 'transparent' ? 'transparent' : spec.accent}; --ink: ${s.fill === 'transparent' ? spec.accent : s.ink}; }
  .shot { border: ${f.border === 'transparent' ? '0' : `calc(.35 * var(--unit)) solid ${f.border}`}; border-radius: calc(${f.radius} * var(--unit)); box-shadow: ${frameShadow}; transform: rotate(${f.tilt}deg) !important; }
  .screenshot-zoom .shot, .gif-reaction .shot { border: ${f.border === 'transparent' ? '0' : `calc(.35 * var(--unit)) solid ${f.border}`}; }
  .arrow path[stroke="white"] { stroke: transparent; }
  .arrow path[stroke="#161616"] { stroke: ${spec.arrow}; }
  .highlight { background: ${spec.highlight}; }
  .screenshot-zoom .focus { border-color: ${spec.accent}; }
  .stat-value { color: ${spec.accent}; }
  .source { color: ${spec.ink}; opacity: .75; }
  .versus-mark { color: ${spec.accent2}; }
}
${CUSTOM_END}`;
}

/** A stylesheet with the custom style's rules in it (put in, or put in again in place of the ones before). */
export function withCustomCss(css, spec) {
  const at = css.indexOf(CUSTOM_START), end = css.indexOf(CUSTOM_END);
  const bare = at >= 0 && end > at ? css.slice(0, at).trimEnd() + css.slice(end + CUSTOM_END.length) : css;
  return spec ? `${bare.trimEnd()}\n\n${customCss(spec)}\n` : bare;
}

/** A style as kept (checked already) put back in the agent's shape, to be checked again as it is read. */
const asAsked = (kept) => ({ ...kept, page: { background: kept.background, ink: kept.ink },
  sticker: { ...kept.sticker, case: kept.sticker?.upper ? 'upper' : 'none' } });

export async function readCustomStyle(root) {
  try { return customSpec(asAsked(JSON.parse(await readFile(join(root, CUSTOM_FILE), 'utf8')))); } catch { return null; }
}

export async function writeCustomStyle(root, spec) {
  await mkdir(join(root, '.promptcut'), { recursive: true });
  await writeFile(join(root, CUSTOM_FILE), JSON.stringify(spec, null, 1));
}

/** The styles to pick from in this project: the five, and its own when it made one. */
export async function stylesOf(root) {
  const custom = await readCustomStyle(root);
  return custom ? [...BROLL_STYLES, { id: 'custom', name: custom.name, about: custom.about || 'Your own style', custom }] : [...BROLL_STYLES];
}

/** The project's custom style written into each of its B-roll templates' stylesheets (those with the styles). */
export async function writeCustomKits(root, spec) {
  const base = join(root, 'saved', 'promptcut');
  const folders = await readdir(base, { withFileTypes: true }).catch(() => []);
  for (const folder of folders) {
    if (!folder.isDirectory() || !STYLED_TEMPLATES.some((t) => folder.name === `broll-${t}`)) continue;
    const file = join(base, folder.name, 'kit.css');
    const css = await readFile(file, 'utf8').catch(() => null);
    if (css == null || !css.includes(VAR)) continue;
    const next = withCustomCss(css, spec);
    if (next !== css) await writeFile(file, next);
  }
}

/** The prompt for a style made from the person's words and pictures (frames of their example, or their image). */
export function customPrompt(words, pictures) {
  return [
    'Design a B-roll graphics style for a creator\'s videos: the look of on-screen stickers (short words over the video),',
    'framed screenshots, hand-drawn arrows, highlights and big numbers.',
    words ? `What the creator asked for: "${String(words).slice(0, 600)}"` : '',
    pictures.length ? `Match the look of these pictures (use the Read tool on each): ${pictures.join(', ')}. Copy their colours, type and feel.` : '',
    '',
    'Answer with one JSON object only, no other text:',
    '{"name":"2-3 words","about":"a few words","page":{"background":"#hex or linear-gradient(...) of hex colours","ink":"#hex"},',
    ' "font":"lilita|caveat|archivo|sans|mono|serif","accent":"#hex","accent2":"#hex",',
    ' "sticker":{"fill":"#hex or transparent","ink":"#hex","case":"upper|none","tilt":-8..8,"radius":0..1,"shadow":"none|drop|hard","border":"none|thin|thick","underline":true|false},',
    ' "frame":{"border":"#hex or transparent","radius":0..3,"tilt":-4..4,"shadow":"none|soft|hard"},"arrow":"#hex","highlight":"#hex with alpha"}',
    'Keep text readable: the sticker ink must contrast with its fill (or with the page when the fill is transparent).',
  ].filter((line, i, all) => line !== '' || all[i - 1] !== '').join('\n');
}
