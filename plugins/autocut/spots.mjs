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
import { askAgent } from './agent.mjs';
import { pictureSpans, wordsForRange } from './broll-words.mjs';
import { round } from './planner.mjs';
import { sentencesOf } from './sentences.mjs';
export { sentencesOf } from './sentences.mjs';

/* the visual kinds first: a section should mostly show real things, the text kinds only where the words are numbers,
   a comparison or a list */
export const SPOT_KINDS = Object.freeze(['screenshot', 'tweet', 'app-icon', 'image', 'meme', 'stat', 'versus', 'list', 'sticker']);
const VISUAL = new Set(['screenshot', 'tweet', 'app-icon', 'image', 'meme']);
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

export function spotPrompt(sentences, duration, max) {
  const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  return `You are the B-roll editor for a fast, punchy tech YouTube video in the style of Fireship: the speaker talks to camera, and whole sections of the talk are covered by quick B-roll: real posts/tweets, website and app screenshots with zooms and highlights, app icons, big numbers, comparisons, lists, bold sticker words, and the odd reaction meme. Each element holds at least 2 seconds; several elements play one after another inside a section.

Below is the transcript as numbered sentences with start times. The video is ${mmss(duration)} long.

Mark the SECTIONS that deserve B-roll. Good sections: news (a launch, announcement, post, paper, quote), a named product, company, app, model or person, numbers and stats, comparisons, explanations of how something works or why it matters, a list being counted out, a story with concrete things to show. Leave the speaker on camera for greetings, sign-offs, "subscribe", personal feelings with nothing to show, and the punchline right after a section.
Aim to cover about half of the video, in ${Math.max(2, Math.round(max * 0.6))} to ${max} sections, each ${MIN_SECTION}-${MAX_SECTION} seconds, never overlapping.

For each section plan 2-6 beats in order. Make it VISUAL: at least two of every three beats show a real thing fetched from the web, never just words on a card:
- screenshot: a real web page; give its exact URL in "fetch" (a product page, a GitHub repo, a pricing page, a news article)
- tweet: a real public post; give the author and what it says in "fetch" (or its URL if you know it)
- app-icon: real apps; name 1-3 apps in "fetch"
- image: a real photo or logo of the thing named; give a concrete image search in "fetch" ("Google Drive logo", "server rack")
- meme: a reaction GIF to how the line FEELS, not what it literally says. Be creative and funny, like a good editor: "why would anyone buy this?" → a confused dog tilting its head; "it just worked" → mind blown; a bold claim → stonks; something going wrong → this is fine; a smug win → a cat with sunglasses. Give a short GIF search in "fetch". Most sections deserve one well-timed reaction.
- stat / versus / list / sticker: text cards, at most one per section, only where the words are a number, a comparison or a list
Put short punchy sticker words (2-4 words, caps) in "label" on top of a visual beat instead of making a sticker beat.

Two sections from a real video of this channel, for the level of detail wanted:
- "How much code AI writes" (34 s): app-icon fetch "Spotify, Notion, Uber" label "ONLY 5%"; stat "5% → 60%"; tweet fetch "Andrej Karpathy post coining vibe coding"; screenshot fetch "https://github.com/trending" label "VIBE CODING".
- "Cloning Spotify" (28 s): screenshot fetch "https://open.spotify.com" label "THE REAL ONE"; image fetch "Spotify clone app UI" label "THE CLONE"; meme fetch "wolf of wall street laughing" label "COMPETE?"; list "network, data, brand" label "MOAT".
- "Is the upgrade worth it?" (12 s): meme fetch "suspicious cat side eye" label "WORTH IT?" on "is it really worth paying for"; screenshot fetch "https://www.apple.com/iphone/compare/" label "SPOT THE DIFFERENCE".

Reply with only a JSON array, no other text, each item:
{"from": first sentence number, "to": last sentence number, "title": "2-5 word title", "beats": [{"kind": "...", "show": "what the viewer sees, under 12 words", "fetch": "URL, apps, author or search (visual kinds)", "label": "optional sticker words"}]}

${sentences.map((s, i) => `[${i}] (${mmss(s.start)}) ${s.text}`).join('\n')}`;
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
    const beats = (Array.isArray(item.beats) ? item.beats : []).flatMap((beat) => (SPOT_KINDS.includes(beat?.kind)
      ? [{ kind: beat.kind, show: words(beat.show, 90), ...(words(beat.fetch, 160) ? { fetch: words(beat.fetch, 160) } : {}), ...(words(beat.label, 40) ? { label: words(beat.label, 40) } : {}) }]
      : [])).slice(0, 6);
    if (!beats.length) return [];
    const title = typeof item.title === 'string' && item.title.trim() ? item.title.trim().slice(0, 60) : sentences[a].text.slice(0, 60);
    return [{ ...sectionOf(sentences, a, b), kind: beats.find((beat) => VISUAL.has(beat.kind))?.kind ?? beats[0].kind, title, beats }];
  });
}

/** The agent's sections, or why there are none. */
async function agentSpots(sentences, duration, max, signal) {
  const asked = await askAgent(spotPrompt(sentences, duration, max), (text) => {
    const spots = parseAgentSpots(text, sentences);
    return spots?.length ? spots : null;
  }, { signal });
  return asked.why ? { why: asked.why } : { spots: asked.value, by: asked.by };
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
  const asked = agent ? await agentSpots(sentences, duration, max, signal) : { why: 'rules asked for' };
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
