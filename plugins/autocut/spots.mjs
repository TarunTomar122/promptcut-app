/**
 * Mark moments for B-roll. The planner reads the transcript and suggests an idea.
 * The editing agent sees the actual footage and decides how to make the shot.
 * Rules are only used when no agent answered or the caller requested them.
 */
import { HttpError, library } from 'promptcut/plugin-server';
import { selectedDirection, directionNote } from 'promptcut/kernel/broll-direction';
import { askAgent } from './agent.mjs';
import { pictureSpans, wordsForRange } from './broll-words.mjs';
import { round } from './planner.mjs';
import { sentencesOf } from './sentences.mjs';
export { sentencesOf } from './sentences.mjs';

/* Older plans supplied a list of typed beats. Continue to read them. */
export const SPOT_KINDS = Object.freeze(['screenshot', 'tweet', 'app-icon', 'image', 'gif', 'animation', 'card', 'meme', 'stat', 'versus', 'list', 'sticker']);
const VISUAL = new Set(['screenshot', 'tweet', 'app-icon', 'image', 'gif', 'animation', 'meme']);
const LEGACY_MIN_SECTION = 6;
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
  const { stage } = current.value;
  const context = [stage && `Frame ${stage.w}×${stage.h}`, tracks.some((track) => track.captions && !track.hidden) && 'Captions are visible'].filter(Boolean).join('. ');
  return { words, duration: end, revision: current.rev, context };
}

/** Sections that do not overlap, in time order (of two that do, the earlier one stays). */
export function spaced(sections) {
  const out = [];
  for (const section of [...sections].sort((a, b) => a.from - b.from)) {
    if (out.length && section.from < out.at(-1).to) continue;
    out.push(section);
  }
  return out;
}

/** A section from sentence `a` to sentence `b`, as long as a section may be. */
function sectionOf(sentences, a, b) {
  const first = sentences[a], last = sentences[Math.max(a, Math.min(b, sentences.length - 1))];
  const from = Math.max(0, first.start - 0.1);
  return { from: round(from), to: round(Math.min(from + MAX_SECTION, Math.max(last.end + 0.2, from + LEGACY_MIN_SECTION))) };
}

const KEYWORDS = [
  [/\b(tweet(ed)?|posted|announc\w*|launch\w*|released?|ship(ped|s)?|dropped|blog|paper|news|reddit|github)\b/i, 3],
  [/(\d|\b(percent|million|billion|thousand|hundred|twice|double|half)\b)/i, 3],
  [/\b(vs\.?|versus|compared?|better than|worse than|instead of)\b/i, 3],
  [/\b(first(ly)?|second(ly)?|three things|two things|steps?)\b/i, 1],
  [/\b(how (it|this) works|basically|essentially|the idea|imagine|means that|in other words)\b/i, 2],
];

/** Without an agent: runs of sentences that name things, give numbers, compare or explain, as sections. */
export function ruleSpots(sentences, max) {
  const scored = sentences.map((sentence) => {
    let score = 0;
    for (const [pattern, weight] of KEYWORDS) if (pattern.test(sentence.text)) score += weight;
    if (sentence.words.slice(1).some((w) => /^[A-Z][\w.+-]{2,}/.test(w.text) && !/^I('|$)/.test(w.text))) score += 2;
    return score;
  });
  const sections = [];
  for (let i = 0; i < sentences.length; i++) {
    if (scored[i] < 3) continue;
    let j = i;
    while (j + 1 < sentences.length && scored[j + 1] >= 2 && sentences[j + 1].end - sentences[i].start < MAX_SECTION * 0.6) j++;
    sections.push({ ...sectionOf(sentences, i, j), kind: 'idea', title: sentences[i].text.slice(0, 70),
      score: scored.slice(i, j + 1).reduce((sum, score) => sum + score, 0) });
    i = j;
  }
  return spaced(sections.sort((a, b) => b.score - a.score).slice(0, max)).map(({ score: _score, ...section }) => section);
}

/** The planner has the transcript. The editing agent has the tools to realise its ideas. */
export function spotPrompt(sentences, duration, max, context = '') {
  const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  return `Where would B-roll add something to this video? Read the whole transcript for context and suggest what the viewer could see. Leave the original picture alone wherever it works best.

The editor can use project footage, search the web for images, video or GIFs, capture public pages and posts, or build original animations and visual explanations. Choose freely. Find the part the camera leaves to the imagination. Give each idea a concrete shot, the word or action that changes it and a reason to return to the footage. For a comparison, describe how to put both events on the same clock. For an invisible process, bring the viewer inside it. Vary the approach. Skip generic noun illustrations and caption repeats. Never assume a particular asset exists. Keep each idea concise, in the speaker’s language.

Video length ${mmss(duration)}. ${context ? context + '. ' : ''}Numbered sentences with start times:
${sentences.map((s, i) => `[${i}] (${mmss(s.start)}) ${s.text}`).join('\n')}

Up to ${max} sections without overlap. Choose the span that fits the idea, even a single short sentence. Return only a JSON array of {"from": first sentence number, "to": last sentence number, "title": "short name", "idea": "describe the visual in your own words"}. Return [] if no section needs it.`;
}

/** The sections in an agent's answer, placed on their sentences. */
export function parseAgentSpots(text, sentences) {
  const json = String(text ?? '').match(/\[[\s\S]*\]/)?.[0];
  if (!json) return null;
  let list;
  try { list = JSON.parse(json); } catch { return null; }
  if (!Array.isArray(list)) return null;
  if (!list.length) return [];
  const parsed = list.flatMap((item) => {
    if (item?.from == null || item.from === '') return [];
    const a = Number(item.from), b = Number(item.to ?? item.from);
    if (!Number.isInteger(a) || !sentences[a] || !Number.isInteger(b) || b < a) return [];
    const words = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
    const beats = (Array.isArray(item.shots) ? item.shots : Array.isArray(item.beats) ? item.beats : []).flatMap((beat) => (SPOT_KINDS.includes(beat?.kind)
      ? [{ kind: beat.kind, show: words(beat.show, 140), ...(words(beat.fetch, 160) ? { fetch: words(beat.fetch, 160) } : {}), ...(words(beat.label, 40) ? { label: words(beat.label, 40) } : {}) }]
      : [])).slice(0, 6);
    const title = typeof item.title === 'string' && item.title.trim() ? item.title.trim().slice(0, 60) : sentences[a].text.slice(0, 60);
    const idea = words(item.idea, 600);
    if (idea && sentences[b]) return [{ from: round(sentences[a].start), to: round(sentences[b].end), kind: 'idea', title, idea }];
    if (!beats.length) return [];
    return [{ ...sectionOf(sentences, a, b), kind: beats.find((beat) => VISUAL.has(beat.kind))?.kind ?? beats[0].kind, title, beats }];
  });
  return parsed.length ? parsed : null;
}

async function agentSpots(sentences, duration, max, signal, context, ask) {
  const asked = await ask(spotPrompt(sentences, duration, max, context), (text) => parseAgentSpots(text, sentences), { signal });
  return asked.why ? { why: asked.why } : { spots: asked.value, by: asked.by };
}

/** A section as a marker on the film: a yellow band over it, named by its title, its beats as the plan. */
export function spotMarker(section, n) {
  const plan = section.idea ?? (section.beats ?? []).map((beat) => [beat.show ? `${beat.kind}: ${beat.show}` : beat.kind, beat.fetch ? ` [${beat.fetch}]` : '', beat.label ? ` “${beat.label}”` : ''].join(''))
    .join(' → ').slice(0, 600);
  return { id: `spot${n}`, t: section.from, end: section.to, color: 'yellow', name: section.title.slice(0, 80), spot: { kind: section.kind, ...(plan ? { note: plan } : {}) } };
}

/**
 * Find the cut's B-roll sections and mark them on the timeline, in place of the spots found before. `agent: false` uses
 * the rules only. Returns the spots, who picked them (the agent's name, or 'rules') and, for rules, why.
 */
export async function findSpots(root, { signal, agent = true, ask = askAgent, onCommit, expectedRevision } = {}) {
  const film = await library('film');
  const expected = await film.readMarkers(root);
  const { words, duration, revision, context } = await filmWords(root, signal);
  if (expectedRevision && revision !== expectedRevision) throw new HttpError(409, 'The timeline changed before marking B-roll.');
  if (words.length < 8) throw new HttpError(409, 'There are too few spoken words on the timeline to find B-roll spots.');
  const sentences = sentencesOf(words);
  const max = Math.min(30, sentences.length);
  const direction = agent ? directionNote(await selectedDirection(root)) : '';
  const asked = agent ? await agentSpots(sentences, duration, max, signal, [context, direction].filter(Boolean).join('\n'), ask) : { why: 'rules asked for' };
  let spots = asked.spots, by = asked.by;
  if (!spots) {
    spots = ruleSpots(sentences, Math.min(max, Math.max(2, Math.round(duration / 35))));
    by = 'rules';
    console.warn(`B-roll spots picked by rules: ${asked.why ?? 'the agent picked none'}`);
  }
  spots = spaced(spots).slice(0, max).map((spot) => ({ ...spot, to: round(Math.min(spot.to, duration)) }));
  const kept = expected.filter((marker) => !marker.spot);
  const taken = new Set(kept.map((marker) => marker.id));
  let n = 0;
  const marked = spots.map((spot) => {
    do n++; while (taken.has(`spot${n}`));
    return spotMarker(spot, n);
  });
  signal?.throwIfAborted();
  onCommit?.();
  await film.writeMarkers(root, [...kept, ...marked], { expected, revision, signal });
  return { spots: marked, by, ...(by === 'rules' && asked.why ? { why: asked.why } : {}) };
}
