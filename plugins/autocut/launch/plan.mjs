/**
 * The Launch film's plan: for every sentence of the cut, what the picture is while the creator's voice says it.
 *
 *  - montage: archive footage cut fast in rhyme, an anchor held still in the frame (a horizon at one height, or the
 *    product's name in the middle) while the shots under it change, at a pace (fast: three or four cuts a second;
 *    calm: about one); a few key lines set on it a word or short phrase at a time, each appearing on the spoken word.
 *  - screen: a part of one of the creator's screen recordings, where the line is about the product it shows.
 *  - face: the creator speaking (the talking head's own picture), on the two or three most important sentences.
 *
 * The person's own AI agent reads the cut's sentences (film time) and looks at a strip of frames of each screen
 * recording, and answers as JSON; the answer is checked strictly (`parsePlan`) and anything it gets wrong repaired or
 * left out. When no agent answers, simple rules make the plan (`fallbackPlan`).
 */
import { wordKey } from '../planner.mjs';

export const SHOWS = Object.freeze(['montage', 'screen', 'face']);
export const PLAN_ANCHORS = Object.freeze(['horizon', 'logo']);
export const PACES = Object.freeze(['fast', 'calm']);
const MOST_FACES = 3;
const MOST_CHUNKS = 3;
export const DEFAULT_TERMS = Object.freeze({
  horizon: ['earth views', 'ocean', 'desert', 'prairie', 'clouds', 'scenics'],
  logo: ['clouds', 'ocean', 'snow', 'forests', 'agriculture', 'textiles'],
});

const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

/** The prompt: the sentences, the recordings' strips, and the form of the answer. */
export function planPrompt(sentences, screens, { name } = {}) {
  return [
    'You are editing a creator\'s talking-head video into a LAUNCH FILM in the style of current AI-lab launch films',
    '(Anthropic\'s "Introducing Claude" films, Qwen\'s launch film). The creator\'s own voice runs from start to end. The',
    'picture is mostly a MONTAGE of old archive footage cut fast in rhyme: one thing stays fixed in the frame (a horizon',
    'at the same height in every shot, or the product\'s name held in the middle) while the footage under it changes',
    'three or four times a second. A few key lines are set on it in a quiet serif, one word or short phrase at a time,',
    'each held across several shots. The creator\'s face is shown only on the two or three most important sentences;',
    'their screen recordings where a line is about the product they show. It ends on the product\'s name on black.',
    '',
    'TRANSCRIPT, one numbered line per sentence, with its time in the film:',
    ...sentences.map((s, i) => `[${i}] ${clock(s.start)} ${s.text}`),
    '',
    screens.length ? 'SCREEN RECORDINGS (look at each picture with the Read tool: a strip of frames, left to right):' : 'There are no screen recordings.',
    ...screens.map((s) => s.line),
    '',
    name ? `The product or creator name to end on: ${name}.` : 'End on the name of the creator\'s own product as the transcript says it; when it names none, a short title for the film in the speaker\'s words (two or three words). A name seen only in a screen recording is not the film\'s.',
    '',
    'For EVERY sentence say what is shown:',
    '- "face": the creator speaking. Two or three sentences in all, never more: the most important ones (the thesis, the',
    '  turn, the payoff), not two side by side, and not the first sentence.',
    '- "screen": a screen recording, only where the sentence is about the product the recording shows: "clip" (S1…),',
    '  "from" (the second of the recording to start at) and "length" (2 to 8 seconds), the part that shows what is said.',
    '- "montage": every other sentence. "anchor": "horizon" (the default) or "logo" (the name held in the middle over calm',
    '  textures: near the end, or where the sentence names the product). "pace": "fast" (energy, build-ups, lists) or',
    '  "calm" (a reflective line, a pause).',
    '- "words", on the KEY montage sentences only (about one in three): the line to set on screen, in the speaker\'s own',
    '  words, shortened to its heart, in one to three chunks of one to three words ("Everything is" · "already" · "open',
    '  source"). Each chunk has "on": the spoken word of that sentence it appears on (a word of the sentence, as said).',
    '',
    'Also "name" (what to end on) and "terms": a few archive search words for each anchor, chosen to echo the film:',
    'for "horizon", concrete things that have a horizon (earth views, ocean, desert, prairie, clouds, salt flats…);',
    'for "logo", calm textures (grass, water, snow, clouds, fabric, sand…).',
    '',
    'Answer with JSON only, no other text:',
    '{"name":"Trace","terms":{"horizon":["ocean","desert"],"logo":["clouds","snow"]},"lines":[',
    '{"line":0,"show":"montage","anchor":"horizon","pace":"fast","words":[{"text":"I open-sourced","on":"open-sourced"},{"text":"my apps","on":"apps"}]},',
    '{"line":1,"show":"face"},{"line":2,"show":"screen","clip":"S1","from":3,"length":5},{"line":3,"show":"montage","anchor":"horizon","pace":"calm"}]}',
  ].join('\n');
}

function objectIn(text) {
  const s = String(text ?? '');
  const at = s.indexOf('{'), end = s.lastIndexOf('}');
  if (at < 0 || end <= at) return null;
  try {
    const value = JSON.parse(s.slice(at, end + 1));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
}

const cleanText = (value, most) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, most);

/** Search terms: a few short words each, known anchors only, the defaults where there are none. */
export function cleanTerms(terms) {
  const out = {};
  for (const anchor of PLAN_ANCHORS) {
    const list = Array.isArray(terms?.[anchor]) ? terms[anchor] : [];
    const kept = [...new Set(list.map((t) => cleanText(t, 40).toLowerCase()).filter((t) => t && t.split(' ').length <= 4))].slice(0, 6);
    out[anchor] = kept.length ? kept : [...DEFAULT_TERMS[anchor]];
  }
  return out;
}

/** The word of a sentence a chunk appears on: its index there, or -1 when the sentence has no such word. */
export function wordIndex(sentence, on, after = -1) {
  const key = wordKey(String(on ?? '').split(/\s+/)[0] ?? '');
  if (!key) return -1;
  const keys = sentence.words.map((w) => wordKey(w.text));
  const exact = keys.findIndex((k, i) => i > after && k === key);
  if (exact >= 0) return exact;
  return keys.findIndex((k, i) => i > after && k.length >= 3 && (k.startsWith(key) || key.startsWith(k)));
}

/**
 * The agent's answer as a plan, checked: every sentence once (one left out is montage), two or three faces at most,
 * screen parts inside known recordings, chunks on words the sentence has, in spoken order. Null when it is no plan
 * (not JSON, or it says nothing of most sentences).
 */
export function parsePlan(text, sentences, screens, { name } = {}) {
  const value = objectIn(text);
  if (!value || !Array.isArray(value.lines)) return null;
  const given = new Map();
  for (const entry of value.lines) {
    const i = entry?.line;
    if (Number.isInteger(i) && i >= 0 && i < sentences.length && !given.has(i)) given.set(i, entry);
  }
  if (given.size < Math.ceil(sentences.length / 2)) return null;
  const byClip = new Map(screens.map((s) => [s.id, s]));
  let faces = 0;
  const lines = sentences.map((sentence, i) => {
    const entry = given.get(i) ?? {};
    const show = SHOWS.includes(entry.show) ? entry.show : 'montage';
    if (show === 'face' && faces < MOST_FACES && i > 0) {
      faces++;
      return { line: i, show: 'face' };
    }
    if (show === 'screen') {
      const clip = byClip.get(String(entry.clip ?? '').toUpperCase());
      const from = Number(entry.from), length = Number(entry.length);
      if (clip && Number.isFinite(from) && from >= 0 && from < clip.duration - 1) {
        const part = Math.max(1.5, Math.min(10, Number.isFinite(length) ? length : 5, clip.duration - from));
        return { line: i, show: 'screen', clip: clip.id, from: Math.round(from * 100) / 100, length: Math.round(part * 100) / 100 };
      }
    }
    const anchor = PLAN_ANCHORS.includes(entry.anchor) ? entry.anchor : 'horizon';
    const pace = PACES.includes(entry.pace) ? entry.pace : 'fast';
    const words = [];
    let after = -1;
    for (const chunk of Array.isArray(entry.words) ? entry.words : []) {
      const said = cleanText(chunk?.text, 28);
      if (!said || said.split(' ').length > 4 || words.length >= MOST_CHUNKS) continue;
      const at = wordIndex(sentence, chunk?.on ?? said, after);
      if (at < 0) continue;
      words.push({ text: said, word: at });
      after = at;
    }
    return { line: i, show: 'montage', anchor, pace, ...(words.length ? { words } : {}) };
  });
  /* no face at all: the plan still holds, the creator is shown on the fallback's pick */
  if (!faces) for (const i of fallbackFaces(sentences)) lines[i] = { line: i, show: 'face' };
  return { name: cleanText(name || value.name, 40) || null, terms: cleanTerms(value.terms), lines };
}

/** The sentences the fallback shows the creator on: the longest of the middle and the last, never the first. */
function fallbackFaces(sentences) {
  if (sentences.length < 3) return sentences.length === 2 ? [1] : [];
  const middle = sentences.slice(1, -1).map((s, i) => ({ i: i + 1, n: s.words.length })).sort((a, b) => b.n - a.n)[0];
  return [...new Set([middle.i, sentences.length - 1])];
}

const PRODUCT = /\b(app|apps|product|tool|screen|dashboard|feature|click|button|here|this|website|site|demo|users?|customers?)\b/i;

/** A plan by rules, when no agent answers: faces on the fallback's sentences, a recording on a line about the product. */
export function fallbackPlan(sentences, screens, { name } = {}) {
  const faces = new Set(fallbackFaces(sentences));
  const unused = [...screens];
  const lines = sentences.map((s, i) => {
    if (faces.has(i)) return { line: i, show: 'face' };
    if (unused.length && i > 0 && PRODUCT.test(s.text)) {
      const clip = /** @type {any} */ (unused.shift());
      const from = Math.round(Math.min(clip.duration * 0.1, Math.max(0, clip.duration - 4)) * 100) / 100;
      return { line: i, show: 'screen', clip: clip.id, from, length: Math.round(Math.min(6, clip.duration - from) * 100) / 100 };
    }
    const late = i >= sentences.length - 2;
    const key = i === 0 || i % 3 === 0;
    const words = [];
    if (key) {
      const content = s.words.map((w, at) => ({ at, text: w.text.replace(/[^\p{L}\p{N}'’-]+/gu, '') })).filter((w) => w.text.length > 3).slice(0, 2);
      for (const w of content) words.push({ text: w.text, word: w.at });
    }
    return { line: i, show: 'montage', anchor: late ? 'logo' : 'horizon', pace: s.words.length > 14 ? 'fast' : 'calm', ...(words.length ? { words } : {}) };
  });
  return { name: cleanText(name, 40) || null, terms: cleanTerms({}), lines };
}
