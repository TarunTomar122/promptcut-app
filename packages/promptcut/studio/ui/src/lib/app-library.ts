/**
 * What the Library page of Promptcut's app shows (components/library/AppLibrary): the music (Promptcut's own and the
 * person's music packs in Saved, `Promptcut Packs/<mood>/`) and the archive footage the Launch film kept in Saved
 * (`Archive footage/<film>/<shot>.mp4`, plugins/autocut/launch/archive.mjs keepFootage), each read with the record of
 * where it came from beside it (`<file>.source.json`).
 */

/** The folder of Saved the Launch film keeps its archive shots in (one folder a film). */
export const ARCHIVE_FOOTAGE = 'Archive footage';

/** How lively a piece of music is: 1 calm, 2 steady, 3 upbeat. */
export type Energy = 1 | 2 | 3;

/** What a file's `.source.json` says that the page shows (the rest is the credits'). */
export interface SourceRecord {
  title?: string;
  author?: string | null;
  durationMs?: number;
  mood?: string;
  energy?: string | number;
  license?: string;
  page_url?: string;
  year?: number | null;
  publisher?: string | null;
}

/**
 * Energy as a pack's record says it (`low`, `medium`, `high`) or as Promptcut's library numbers it (1 to 5): one of
 * three, or null when it says nothing.
 */
export function energyOf(value: unknown): Energy | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value <= 2 ? 1 : value <= 3 ? 2 : 3;
  const word = String(value ?? '').toLowerCase();
  return word === 'low' ? 1 : word === 'medium' ? 2 : word === 'high' ? 3 : null;
}

/** A music file's name read as the packs name them, `Artist - Title.mp3`: its title and its artist. */
export function trackName(file: string): { title: string; artist: string | null } {
  const bare = file.replace(/\.[^./]+$/, '').trim();
  const cut = bare.indexOf(' - ');
  return cut > 0 ? { title: bare.slice(cut + 3).trim() || bare, artist: bare.slice(0, cut).trim() } : { title: bare, artist: null };
}

/** What kind of music a piece of Promptcut's own is, from its line about it ("Lo-fi hip-hop by HoliznaCC0."). */
export const styleOf = (about: unknown): string | null => {
  const text = String(about ?? '').trim().replace(/\.$/, '');
  const style = text.replace(/\s+by\s+.+$/i, '').trim();
  return style ? style.charAt(0).toUpperCase() + style.slice(1) : null;
};

/** A film's folder of archive footage (`<title> (<year>)`): its title and its year. */
export function filmOfFolder(folder: string): { title: string; year: number | null } {
  const at = /^(.*?)\s*\((\d{4})\)$/.exec(folder.trim());
  return at ? { title: at[1]!.trim() || folder, year: Number(at[2]) } : { title: folder.trim(), year: null };
}

/**
 * A film's title as its record gives it, "Adventures of Junior Raindrop, The (1948)": the year left to its own line,
 * a leading article put back in front, a title in capitals ("WRIGHT BROTHERS ON HUFFMAN PRAIRIE") in title case.
 */
export function filmTitle(title: string): string {
  let bare = title.replace(/\s*\(\d{4}\)$/, '').trim();
  if (!/\p{Ll}/u.test(bare)) bare = bare.toLowerCase().replace(/(^|[\s(-])(\p{L})/gu, (_, before: string, first: string) => before + first.toUpperCase());
  const moved = /^(.*),\s*(The|A|An)$/i.exec(bare);
  return moved ? `${moved[2]} ${moved[1]}` : bare;
}

/** A length as a clock (2:05), or seconds under ten seconds (2.0 s). */
export function clockOf(ms: number): string {
  const sec = ms / 1000;
  if (sec < 10) return `${(Math.round(sec * 10) / 10).toFixed(1)} s`;
  return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
}

/** Whether `words` are in any of `texts`, ignoring case and accents. */
export function matches(words: string, ...texts: (string | null | undefined)[]): boolean {
  const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const asked = fold(words.trim()).split(/\s+/).filter(Boolean);
  if (!asked.length) return true;
  const hay = fold(texts.filter(Boolean).join(' '));
  return asked.every((word) => hay.includes(word));
}

/** The mood a cover is drawn in (lib/library coverLook), from the words of a pack's name or a piece's style. */
export function moodOf(words: string): string {
  const w = words.toLowerCase();
  return /lo-?fi|chill|study/.test(w) ? 'lofi' : /electr|tech|synth/.test(w) ? 'electronic' : /hip|boom|funk|drum/.test(w) ? 'upbeat'
    : /jazz|quirk|comedy|playful/.test(w) ? 'playful' : /sting|transition|whoosh|tense/.test(w) ? 'tense'
    : /ambient|space|calm|acoustic|guitar/.test(w) ? 'calm' : /piano|cinematic|waltz|emotional/.test(w) ? 'emotional' : 'corporate';
}
