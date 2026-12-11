/**
 * B-roll spots: the sections of a cut where a fast tech edit covers the speaker with B-roll (news, a product, numbers,
 * a comparison, an explanation), each with a short plan of beats (a post, a screenshot zoom, a stat, a sticker, a
 * meme…). They are marked on the timeline for the person to make or dismiss; nothing is made here.
 *
 * The cut's words (film seconds) are read as numbered sentences and handed to the person's own AI agent on this
 * computer: Claude Code's CLI, else Codex's (each run with no tools, only the transcript). Only when neither answers do
 * simple rules pick sections. Each spot is a film marker spanning its section (plugins/film/markers.mjs), with
 * `spot: { kind, note }`: the beat kind it leads with and its plan. Finding again replaces the spots found before and
 * keeps every other marker.
 */
import { HttpError, library } from 'promptcut/plugin-server';
import { access } from 'node:fs/promises';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { askAgent } from './agent.mjs';
import { readBrollStyle, stylesOf } from './broll-style.mjs';
import { pictureSpans, wordsForRange } from './broll-words.mjs';
import { round } from './planner.mjs';
import { sentencesOf } from './sentences.mjs';
export { sentencesOf } from './sentences.mjs';

/* the visual kinds first: a section should mostly show real things, the text kinds only where the words are numbers,
   a comparison or a list */
export const SPOT_KINDS = Object.freeze(['screenshot', 'tweet', 'app-icon', 'image', 'gif', 'animation', 'card', 'meme', 'stat', 'versus', 'list', 'sticker']);
const VISUAL = new Set(['screenshot', 'tweet', 'app-icon', 'image', 'gif', 'animation', 'meme']);
const MIN_SECTION = 6;
const MAX_SECTION = 45;

/** The cut's words over the whole film, in film seconds. */
export async function filmWords(root, signal) {
  const film = await library('film');
  const current = await film.readProjectFilm(root);
  if (!current.value) throw new HttpError(404, 'Open a film with a talking-head clip first.');
  const tracks = (current.doc ?? current.value).tracks;
  const spans = await pictureSpans(root, film, { tracks });
  const end = Math.max(0, ...spans.map((span) => span.end));
  if (!end) throw new HttpError(404, 'There is no footage on the timeline to read.');
  const words = [];
  for (let from = 0; from < end; from += 290) {
    signal?.throwIfAborted();
    const part = await wordsForRange(root, { from, to: Math.min(end, from + 290), transcribe: false }, current, signal);
    for (const word of part.words) if (!words.length || word.start >= words.at(-1).end - 0.001) words.push(word);
  }
  return { words, duration: end };
}

/** Sections that do not overlap, in time order (of two that do, the earlier one stays). */
export function spaced(sections) {
  const out = [];
  for (const section of [...sections].sort((a, b) => a.from - b.from)) {
    if (out.length && section.from < out.at(-1).to + 0.5) continue;
    out.push(section);
  }
  return out;
}

/** A section from sentence `a` to sentence `b`, as long as a section may be. */
function sectionOf(sentences, a, b) {
  const first = sentences[a], last = sentences[Math.max(a, Math.min(b, sentences.length - 1))];
  const from = Math.max(0, first.start - 0.1);
  return { from: round(from), to: round(Math.min(from + MAX_SECTION, Math.max(last.end + 0.2, from + MIN_SECTION))) };
}

const KEYWORDS = [
  ['tweet', /\b(tweet(ed)?|posted|announc\w*|launch\w*|released?|ship(ped|s)?|dropped|blog|paper|news|reddit|github)\b/i, 3],
  ['stat', /(\d|\b(percent|million|billion|thousand|hundred|twice|double|half)\b)/i, 3],
  ['versus', /\b(vs\.?|versus|compared?|better than|worse than|instead of)\b/i, 3],
  ['list', /\b(first(ly)?|second(ly)?|three things|two things|steps?)\b/i, 1],
  ['sticker', /\b(how (it|this) works|basically|essentially|the idea|imagine|means that|in other words)\b/i, 2],
];

/** Without an agent: runs of sentences that name things, give numbers, compare or explain, as sections. */
export function ruleSpots(sentences, max) {
  const scored = sentences.map((sentence) => {
    let score = 0, kind = null;
    for (const [k, pattern, weight] of KEYWORDS) if (pattern.test(sentence.text)) { score += weight; kind ??= k; }
    if (sentence.words.slice(1).some((w) => /^[A-Z][\w.+-]{2,}/.test(w.text) && !/^I('|$)/.test(w.text))) { score += 2; kind ??= 'app-icon'; }
    return { score, kind };
  });
  const sections = [];
  for (let i = 0; i < sentences.length; i++) {
    if (scored[i].score < 3) continue;
    let j = i;
    while (j + 1 < sentences.length && scored[j + 1].score >= 2 && sentences[j + 1].end - sentences[i].start < MAX_SECTION * 0.6) j++;
    const kinds = [...new Set(scored.slice(i, j + 1).map((s) => s.kind).filter(Boolean))];
    sections.push({ ...sectionOf(sentences, i, j), kind: kinds[0], title: sentences[i].text.slice(0, 70), beats: kinds.map((k) => ({ kind: k, show: '' })),
      score: scored.slice(i, j + 1).reduce((sum, s) => sum + s.score, 0) });
    i = j;
  }
  return spaced(sections.sort((a, b) => b.score - a.score).slice(0, max)).map(({ score: _score, ...section }) => section);
}

/**
 * What the agent is asked: the video's own words, and the project's B-roll style in a sentence (`style`: its name, what
 * it looks like, and the file name of a picture of it put beside the prompt, when there is one). Nothing else is set:
 * what each shot is, real or made, is the agent's to choose from what is said.
 */
export function spotPrompt(sentences, duration, max, style = null) {
  const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  const look = style ? `The B-roll style of this video is ${style.name}${style.about ? `: ${style.about.toLowerCase()}` : ''}.${style.image ? ` ${style.image} shows it.` : ''} What you design can stay close to it.\n\n` : '';
  return `Plan the B-roll for this video: the moments where something else is shown over it, to help the viewer follow, see or feel what is said.

Work from what the video is about. Pick the sections where B-roll adds something, and leave the video's own picture where it is the point. Up to ${max} sections, each ${MIN_SECTION} to ${MAX_SECTION} seconds, not overlapping.

For each section, plan its shots in order, 1 to 6, each on screen at least 2 seconds. A shot can be whatever serves that moment best:
- a real thing: a web page (a screenshot of its URL), a post, an app, a photo or logo, a GIF
- an animation you design for it: a diagram that builds, a process step by step, a number or a chart, a timeline, a comparison, a map, a line of type, or anything else that explains it
- a quick card: a number, a comparison, a list, a few words
Choose freely and mix them. Let the content decide.

${look}The video is ${mmss(duration)} long. Its transcript, as numbered sentences with start times:

${sentences.map((s, i) => `[${i}] (${mmss(s.start)}) ${s.text}`).join('\n')}

Reply with only a JSON array, one item per section:
{"from": first sentence number, "to": last sentence number, "title": "2-5 word title", "shots": [{"kind": "screenshot | tweet | app-icon | image | gif | animation | card", "show": "what the viewer sees, and how it moves, under 20 words", "fetch": "for a real thing: its URL, the apps, the post's author and words, or a search", "label": "words on screen, only if they add something"}]}`;
}

/** The sections in an agent's answer, placed on their sentences. */
export function parseAgentSpots(text, sentences) {
  const json = String(text ?? '').match(/\[[\s\S]*\]/)?.[0];
  if (!json) return null;
  let list;
  try { list = JSON.parse(json); } catch { return null; }
  if (!Array.isArray(list)) return null;
  return list.flatMap((item) => {
    const a = Number(item?.from), b = Number(item?.to ?? item?.from);
    if (!Number.isInteger(a) || !sentences[a] || !Number.isInteger(b) || b < a) return [];
    const words = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
    const beats = (Array.isArray(item.shots) ? item.shots : Array.isArray(item.beats) ? item.beats : []).flatMap((beat) => (SPOT_KINDS.includes(beat?.kind)
      ? [{ kind: beat.kind, show: words(beat.show, 140), ...(words(beat.fetch, 160) ? { fetch: words(beat.fetch, 160) } : {}), ...(words(beat.label, 40) ? { label: words(beat.label, 40) } : {}) }]
      : [])).slice(0, 6);
    if (!beats.length) return [];
    const title = typeof item.title === 'string' && item.title.trim() ? item.title.trim().slice(0, 60) : sentences[a].text.slice(0, 60);
    return [{ ...sectionOf(sentences, a, b), kind: beats.find((beat) => VISUAL.has(beat.kind))?.kind ?? beats[0].kind, title, beats }];
  });
}

/** The agent's sections, or why there are none. */
async function agentSpots(sentences, duration, max, signal, style) {
  const asked = await askAgent(spotPrompt(sentences, duration, max, style), (text) => {
    const spots = parseAgentSpots(text, sentences);
    return spots?.length ? spots : null;
  }, { signal, images: style?.file ? [style.file] : [] });
  return asked.why ? { why: asked.why } : { spots: asked.value, by: asked.by };
}

/** The project's B-roll style for the prompt: its name, what it looks like, and a picture of it (Promptcut's own styles). */
async function styleOf(root) {
  const id = await readBrollStyle(root);
  const style = (await stylesOf(root)).find((s) => s.id === id);
  if (!style) return null;
  const file = fileURLToPath(new URL(`./templates/broll-style-${id}.jpg`, import.meta.url));
  const there = id !== 'custom' && await access(file).then(() => true, () => false);
  return { name: style.name, about: style.about ?? '', ...(there ? { file, image: basename(file) } : {}) };
}

/** A section as a marker on the film: a yellow band over it, named by its title, its beats as the plan. */
export function spotMarker(section, n) {
  const plan = section.beats.map((beat) => [beat.show ? `${beat.kind}: ${beat.show}` : beat.kind, beat.fetch ? ` [${beat.fetch}]` : '', beat.label ? ` “${beat.label}”` : ''].join(''))
    .join(' → ').slice(0, 600);
  return { id: `spot${n}`, t: section.from, end: section.to, color: 'yellow', name: section.title.slice(0, 80), spot: { kind: section.kind, ...(plan ? { note: plan } : {}) } };
}

/**
 * Find the cut's B-roll sections and mark them on the timeline, in place of the spots found before. `agent: false` uses
 * the rules only. Returns the spots, who picked them (the agent's name, or 'rules') and, for rules, why.
 */
export async function findSpots(root, { signal, agent = true } = {}) {
  const { words, duration } = await filmWords(root, signal);
  if (words.length < 8) throw new HttpError(409, 'There are too few spoken words on the timeline to find B-roll spots.');
  const sentences = sentencesOf(words);
  const max = Math.max(2, Math.min(30, Math.round(duration / 35)));
  const asked = agent ? await agentSpots(sentences, duration, max, signal, await styleOf(root)) : { why: 'rules asked for' };
  let spots = asked.spots, by = asked.by;
  if (!spots?.length) {
    spots = ruleSpots(sentences, max);
    by = 'rules';
    console.warn(`B-roll spots picked by rules: ${asked.why ?? 'the agent picked none'}`);
  }
  spots = spaced(spots).slice(0, max).map((spot) => ({ ...spot, to: round(Math.min(spot.to, duration)) }));
  const film = await library('film');
  const kept = (await film.readMarkers(root)).filter((marker) => !marker.spot);
  const taken = new Set(kept.map((marker) => marker.id));
  let n = 0;
  const marked = spots.map((spot) => {
    do n++; while (taken.has(`spot${n}`));
    return spotMarker(spot, n);
  });
  await film.writeMarkers(root, [...kept, ...marked]);
  return { spots: marked, by, ...(by === 'rules' && asked.why ? { why: asked.why } : {}) };
}
