/**
 * The reel's plan: which clips, in what order, from where and for how many beats, with each shot's activity label; the
 * title, subtitle and ending; the cold open's flashes; and the clips left out, with why. The person's own AI agent
 * makes it from the reference's recipe, the clips' frames and facts and the brief; its answer is checked strictly
 * for available footage, distinct source ranges and the timing of the reference. If the agent is unavailable,
 * the local plan fits the material to the measured cuts or beat grid.
 */
import { basename } from 'node:path';
import { HttpError } from 'promptcut/plugin-server';
import { labelSubjects } from '../visual.mjs';
import { askAgent } from '../agent.mjs';
import { clipLine } from './clips.mjs';

const r3 = (t) => Math.round(t * 1000) / 1000;
const text = (value, max) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const MOST_BEATS = 8;
/** The share of the reel the brief wants to feature its brand ("at least 50% of the video features…"), or null. */
export function brandShareFromBrief(brief) {
  const m = /(?:at least|minimum of|min\.?)\s*(\d{1,3})\s*%/i.exec(String(brief ?? ''));
  const n = m ? Number(m[1]) : NaN;
  return n > 0 && n <= 100 ? n : null;
}

export function planPrompt({ recipe, reference, clips, sheets, brief, timing, previous = null, note = '' }) {
  const { period, budget, flashSlots, length } = timing;
  const slots = timing.mode === 'cuts' ? timing.slots : null;
  const share = brandShareFromBrief(brief);
  const sheetLines = sheets.map((s) => `${basename(s.file)}: rows ${s.ids[0]}–${s.ids.at(-1)}, top to bottom`);
  const examples = (recipe.labels.examples ?? []).map((p) => `"${p[0]}" | "${p[1]}"`).join(', ');
  return [
    'You are the editor of a short vertical reel (9:16) for a creator, made with their own clips in the style of an',
    'inspiration reel they love, cut to its song. Look at every picture named below (use the Read tool on each file)',
    'before answering.',
    '',
    'THE INSPIRATION REEL:',
    reference,
    `Its recipe: ${JSON.stringify(recipe)}`,
    '',
    'THE BRIEF (what the creator was asked to make; follow it where it says what to show, the share of a brand, the',
    'message and the ending):',
    brief || '(No brief. Let the footage and the reference guide the edit.)',
    '',
    'THE CLIPS: each row of the sheets is one clip: four frames of it, from 10 % to 90 % of its length, its id in the',
    'top-left corner.',
    ...sheetLines,
    ...clips.map(clipLine),
    '',
    slots ? `THE TIMING: the reel cuts exactly where the inspiration reel cuts, on the same song, about ${length} s in all.` :
      `THE TIMING: the song has a beat every ${period} s. The reel is about ${length} s.`,
    flashSlots ? `It opens like the reference: ${flashSlots} flashes of a fraction of a second each, cut on the song's clicks,` +
      ' under the title. Pick the clips for them ("flashes"): the most striking and varied moments, ideally ones that also' +
      ' appear later.' : 'It opens straight on the first shot, under the title.',
    slots ? `Then exactly ${slots.length} shots, one for each of its shots in order, lasting (seconds): ` +
      `${slots.map(([a, b], i) => `#${i + 1} ${(b - a).toFixed(2)}`).join(', ')}. Its rhythm is the point: a long slot` +
      ' should earn its time. Use motion, a held image or related details as the footage calls for.'
      : `Then the shots, which must add up to exactly ${budget} beats (the first shot counts as 2).`,
    '',
    'Choose the story, order, emphasis and transitions between shots. Look for what the footage actually shows.',
    'Use the reference for rhythm and visual ideas. Follow a time of day only if it matters to the story.',
    ...(slots ? [
      '- "from": the second of the clip the shot starts at: its best, steadiest part; from + its slot\'s length must fit',
      `  in the clip. Use distinct, non-overlapping parts when returning to a take.`,
    ] : [
      '- Choose each hold to suit the moment and the song. The maximum beats per shot is',
      `  ${MOST_BEATS}.`,
      `- "from": the second of the clip the shot starts at: its best, steadiest part; from + beats × ${period} must fit in`,
      `  the clip. Use distinct, non-overlapping parts when returning to a take.`,
    ]),
    '- Use the shots that serve the edit. Explain omissions in "skip".',
    '- If the reference has an opening title or activity labels, write original words for the creator’s actual footage. Use any explicit Title or Shot lines in their brief.',
    '- "activity": only when the reference uses labels. Keep it short, specific and supported by the image or brief.' +
      (examples ? ` Reference examples: ${examples}.` : ''),
    '  Leave it empty when no label belongs. The editor handles any recorded time.',
    '- "brand": true only if the brief names a brand and the shot actually represents it.',
    ...(share && slots ? [`- The brief wants at least ${share} % of the reel to feature the brand: brand shots on slots adding up to at least`,
      `  ${share} % of the time (the long slots).`] : []),
    ...(share && !slots ? [`- The brief wants at least ${share} % of the reel to feature the brand: give brand shots at least ${Math.ceil((budget * share) / 100)}`,
      `  of the ${budget} beats (longer holds on them, fewer shots elsewhere).`] : []),
    '- "title", "subtitle", "ending", "closing": use only the words this edit needs. Empty strings are fine.',
    '  Follow the reference typography and the creator’s own wording. Never put editing instructions, private brief',
    '  details, another creator’s sign-off or unsupported claims on screen.',
    ...(previous ? ['', ...revisionLines(previous, note, slots)] : []),
    '',
    'Answer with one JSON object only, no other text:',
    '{"title":"…","subtitle":"…","ending":"…","closing":"…",',
    ` "flashes":[${flashSlots ? '"C3","C8",…' : ''}],`,
    slots ? ' "shots":[{"clip":"C1","from":0.8,"activity":"…","brand":true},…],'
      : ' "shots":[{"clip":"C1","from":0.8,"beats":2,"activity":"…","brand":true},…],',
    ' "skip":[{"clip":"C9","why":"…"}]}',
  ].join('\n');
}

/** The last version and the creator's note on it, for a revision. `previous`: its plan, clip ids as they are now. */
export function revisionLines(previous, note, slots) {
  const shotLine = (x, i) => {
    const span = x.slot ? `${(x.slot[1] - x.slot[0]).toFixed(2)} s` : `${x.beats} beats`;
    return `#${i + 1} (${span}): ${x.clip} from ${x.from} "${x.activity ?? ''}"${x.brand ? ' brand' : ''}`;
  };
  return [
    'THE LAST VERSION, which the creator has watched:',
    ...previous.shots.map(shotLine),
    `Flashes: ${(previous.flashes ?? []).join(', ') || 'none'}. Title "${previous.title ?? ''}", subtitle "${previous.subtitle ?? ''}",` +
      ` ending "${previous.ending ?? ''}", closing "${previous.closing ?? ''}".`,
    `THEIR NOTE: "${String(note).replace(/\s+/g, ' ').trim()}"`,
    'Make the new version: change what the note asks and keep everything else as it was (the same clips in the same',
    `slots with the same labels, the same title and words) unless the change needs others to move${slots ? '' : ' or their beats to change'}.`,
    'A clip the note rejects is not used again anywhere, flashes included (put it in "skip" with the note as the reason).',
    'When the note asks for more of a part, give it more and longer slots and take them from the shots the note does not',
    'mention, preserving unrelated decisions. Clips added since the last version are in the list above: use them where the note',
    'points to them.',
  ];
}

/**
 * An answer checked against the clips and the timing: the plan, or null when it is not one (fewer than three usable
 * shots, or than the clips there are). Shots are kept as asked where they can be, mended where a number is off (a start that runs past the clip is
 * moved back), and left out where they cannot be (an unknown clip, a part overlapping its other use).
 */
export function parsePlan(answer, { clips, period, budget, flashSlots = 0, share = null, slots = null }) {
  const json = String(answer ?? '').match(/\{[\s\S]*\}/)?.[0];
  if (!json) return null;
  let v;
  try { v = JSON.parse(json); } catch { return null; }
  if (!v || typeof v !== 'object' || !Array.isArray(v.shots)) return null;
  const byId = new Map(clips.map((c) => [c.id, c]));
  if (slots) return parseSlotPlan(v, { byId, slots, flashSlots, share });
  const used = new Map();
  const shots = [], problems = [];
  for (const item of v.shots) {
    const clip = byId.get(String(item?.clip ?? '').trim().toUpperCase());
    if (!clip) { problems.push(`unknown clip ${item?.clip}`); continue; }
    let beats = Math.round(Number(item.beats));
    if (!Number.isFinite(beats) || beats < 1) beats = 2;
    beats = Math.min(MOST_BEATS, beats);
    const still = clip.kind === 'still';
    /* a video must hold the shot: fewer beats when it is short */
    if (!still) {
      const room = Math.floor((clip.duration - 0.1) / period);
      if (room < 1) { problems.push(`${clip.id} is too short`); continue; }
      beats = Math.min(beats, room);
    }
    const span = beats * period;
    let from = Number(item.from);
    if (!Number.isFinite(from) || from < 0) from = 0;
    if (!still) from = Math.max(0, Math.min(from, clip.duration - span - 0.05));
    else from = 0;
    const parts = used.get(clip.id) ?? [];
    if (parts.some(([a, b]) => from < b && from + span > a)) {
      /* the second part moved past the first when the clip has room */
      const after = Math.max(...parts.map(([, b]) => b)) + 0.3;
      if (!still && after + span <= clip.duration - 0.05) from = after;
      else { problems.push(`${clip.id}'s parts overlap`); continue; }
    }
    parts.push([from, from + span]);
    used.set(clip.id, parts);
    shots.push({ clip: clip.id, path: clip.path, from: r3(from), beats, activity: text(item.activity, 48), brand: item.brand === true });
  }
  /* fewer than three shots from three clips or more is a lazy answer; one clip may make one */
  if (shots.length < Math.min(3, clips.length)) return null;
  const flashes = [...new Set((Array.isArray(v.flashes) ? v.flashes : []).map((id) => String(id).trim().toUpperCase()).filter((id) => byId.has(id)))];
  const skip = (Array.isArray(v.skip) ? v.skip : []).flatMap((s) => {
    const clip = byId.get(String(s?.clip ?? '').trim().toUpperCase());
    return clip && !used.has(clip.id) ? [{ clip: clip.id, path: clip.path, why: text(s.why, 200) || 'Left out.' }] : [];
  });
  return {
    title: text(v.title, 70), subtitle: text(v.subtitle, 90), ending: text(v.ending, 120), closing: text(v.closing, 60),
    flashes: fillFlashes(flashes, shots, flashSlots), shots: balanceBrand(fitBudget(shots, budget, byId, period, { reuse: clips.length < 3 }), share, byId, period), skip,
    problems,
  };
}

/** The words of a plan's answer, and its skips (clips not used), the same in both kinds of plan. */
function wordsOf(v, byId, used) {
  const skip = (Array.isArray(v.skip) ? v.skip : []).flatMap((s) => {
    const clip = byId.get(String(s?.clip ?? '').trim().toUpperCase());
    return clip && !used.has(clip.id) ? [{ clip: clip.id, path: clip.path, why: text(s.why, 200) || 'Left out.' }] : [];
  });
  return { title: text(v.title, 70), subtitle: text(v.subtitle, 90), ending: text(v.ending, 120), closing: text(v.closing, 60), skip };
}

/**
 * A plan on the reference's own cuts: one shot a slot, in order, the cuts never moved. Too many shots, the middle ones
 * (not the brand's) go, said in `skip`; too few, clips nobody used or left out fill the slots, each at its place in the
 * day, and only when there are none do the two shortest neighbouring slots join. A clip that can't hold its slot (too
 * short even slowed to half speed, or its other use already took the part) gives it to an unused clip that can.
 */
export function parseSlotPlan(v, { byId, slots, flashSlots = 0, share = null }) {
  const problems = [];
  const shots = [];
  const uses = new Map();
  for (const item of v.shots) {
    const clip = byId.get(String(item?.clip ?? '').trim().toUpperCase());
    if (!clip) { problems.push(`unknown clip ${item?.clip}`); continue; }
    uses.set(clip.id, (uses.get(clip.id) ?? 0) + 1);
    const from = Number(item.from);
    shots.push({ clip: clip.id, path: clip.path, from: Number.isFinite(from) && from >= 0 ? from : 0, activity: text(item.activity, 48), brand: item.brand === true });
  }
  if (shots.length < Math.min(3, byId.size)) return null;
  const skipped = new Set((Array.isArray(v.skip) ? v.skip : []).map((x) => String(x?.clip ?? '').trim().toUpperCase()));
  const spares = byId.size < 3 ? moreParts([...byId.values()].filter((c) => !skipped.has(c.id)), slots.length)
    : [...byId.values()].filter((c) => !uses.has(c.id) && !skipped.has(c.id));
  const fitted = fitSlots(shots, slots, byId, spares);
  const used = new Set(fitted.shots.map((x) => x.clip));
  const flashes = [...new Set((Array.isArray(v.flashes) ? v.flashes : []).map((id) => String(id).trim().toUpperCase()).filter((id) => byId.has(id)))];
  const words = wordsOf(v, byId, used);
  const brand = fitted.shots.reduce((sum, x) => sum + (x.brand ? x.slot[1] - x.slot[0] : 0), 0);
  const all = fitted.slots.reduce((sum, [a, b]) => sum + b - a, 0);
  if (share && all > 0 && (brand / all) * 100 < share) problems.push(`the brand fills ${Math.round((brand / all) * 100)} % of the shots, short of the ${share} % asked`);
  return { ...words, skip: [...words.skip, ...fitted.dropped.filter((d) => !used.has(d.clip) && !words.skip.some((w) => w.clip === d.clip))],
    flashes: fillFlashes(flashes, fitted.shots, flashSlots), shots: fitted.shots, slots: fitted.slots, problems: [...problems, ...fitted.problems] };
}

/** With one or two clips, the clips again and again as spares: each a new part of its clip (fitSlots finds one clear). */
const moreParts = (clips, n) => (clips.length ? Array.from({ length: n }, (_, i) => clips[i % clips.length]) : []);

/** The slowest a clip is played to fill its slot. */
const SLOWEST = 0.5;
const dayOf = (c) => c?.minute ?? 0;

/**
 * Shots and slots made to match (see parseSlotPlan): each shot with its `slot` and its `from` fitted; `dropped`: the
 * shots left out for want of slots. `spares`: clips that may fill a slot.
 */
export function fitSlots(shotsIn, slotsIn, byId, sparesIn = []) {
  const shots = shotsIn.map((x) => ({ ...x }));
  const slots = slotsIn.map(([a, b]) => [a, b]);
  const spares = [...sparesIn].sort((p, q) => dayOf(p) - dayOf(q));
  const problems = [], dropped = [];
  while (shots.length > slots.length) {
    const middle = shots.map((x, i) => ({ x, i })).filter(({ i }) => i > 0 && i < shots.length - 1);
    const pool = middle.filter(({ x }) => !x.brand).length ? middle.filter(({ x }) => !x.brand) : middle;
    const drop = pool.length ? pool[Math.floor(pool.length / 2)].i : shots.length - 1;
    const [gone] = shots.splice(drop, 1);
    dropped.push({ clip: gone.clip, path: gone.path, why: 'Left out: the reference has fewer shots.' });
  }
  /* too few: spares at their places in the day */
  while (shots.length < slots.length && spares.length) {
    const c = spares.shift();
    let at = shots.findIndex((x) => dayOf(byId.get(x.clip)) > dayOf(c));
    if (at <= 0) at = at === 0 ? 1 : shots.length;
    shots.splice(at, 0, { clip: c.id, path: c.path, from: c.kind === 'still' ? 0 : r3(c.duration * 0.3), activity: '', brand: false, spare: true });
  }
  while (slots.length > shots.length && slots.length > 1) {
    let best = 0;
    for (let i = 1; i + 1 < slots.length; i++) if (slots[i + 1][1] - slots[i][0] < slots[best + 1][1] - slots[best][0]) best = i;
    slots.splice(best, 2, [slots[best][0], slots[best + 1][1]]);
    problems.push('two of the reference\'s shots joined: too few clips');
  }
  const taken = (clipId, i) => shots.slice(0, i).filter((o) => o.clip === clipId && o.slot);
  /** Where in `c` a span fits clear of its parts already placed, or null. */
  const partFor = (c, want, span, i) => {
    if (c.kind === 'still') return 0;
    const top = c.duration - 0.05;
    const room = Math.max(span * SLOWEST, Math.min(span, top));
    if (top < span * SLOWEST) return null;
    const earlier = taken(c.id, i);
    const clear = (f) => earlier.every((o) => f + room <= o.from - 0.3 + 1e-6 || f >= o.from + (o.slot[1] - o.slot[0]) + 0.3 - 1e-6);
    const first = r3(Math.max(0, Math.min(want, top - room)));
    if (clear(first)) return first;
    // A free range starts at zero or immediately after a prior range. Avoid
    // scanning an entire long recording in tenths of a second for every shot.
    if (clear(0)) return 0;
    for (const o of earlier.sort((a, b) => a.from - b.from)) {
      const f = Math.ceil((o.from + o.slot[1] - o.slot[0] + 0.3 - 1e-6) * 1000) / 1000;
      if (f + room <= top + 1e-6 && clear(f)) return f;
    }
    return null;
  };
  for (let i = 0; i < shots.length; i++) {
    const x = shots[i];
    const [a, b] = slots[i];
    const span = b - a;
    let from = partFor(byId.get(x.clip), x.from, span, i);
    if (from == null) {
      /* an unused clip that can, the nearest in the day */
      const c = byId.get(x.clip);
      const pick = spares.map((sp) => ({ sp, f: partFor(sp, sp.duration * 0.3, span, i) })).filter(({ f }) => f != null)
        .sort((p, q) => Math.abs(dayOf(p.sp) - dayOf(c)) - Math.abs(dayOf(q.sp) - dayOf(c)))[0];
      if (pick) {
        problems.push(`${x.clip} can't hold ${span.toFixed(1)} s: ${pick.sp.id} instead`);
        spares.splice(spares.indexOf(pick.sp), 1);
        Object.assign(x, { clip: pick.sp.id, path: pick.sp.path, activity: x.spare ? '' : x.activity, brand: false });
        from = pick.f;
      } else {
        problems.push(`${x.clip} needs a new range for the ${span.toFixed(1)} s shot`);
        from = 0;
      }
    }
    x.from = from;
    x.slot = [a, b];
    delete x.spare;
  }
  return { shots, slots, problems, dropped };
}

/** The flashes: those asked, then the shots' clips spread over the reel, as many as there are slots (repeating if few). */
export function fillFlashes(asked, shots, slots) {
  if (!slots) return [];
  const out = asked.slice(0, slots);
  const pool = [...new Set(shots.map((s) => s.clip))].filter((id) => !out.includes(id));
  const step = pool.length / Math.max(1, slots - out.length);
  for (let i = 0; out.length < slots && i < pool.length; i++) out.push(pool[Math.min(pool.length - 1, Math.floor(i * step))]);
  for (let i = 0; out.length < slots && out.length; i++) out.push(out[i]);
  return out.slice(0, slots);
}

/**
 * The shots made to add up to `budget` beats (the first counted as 2): too many, long holds shorten and shots from
 * the middle go; too few, the shortest holds of clips with room grow a beat at a time.
 */
export function fitBudget(shots, budget, byId, period, { reuse = false } = {}) {
  if (!budget) return shots;
  const count = (list) => list.reduce((s, x, i) => s + (i === 0 ? 2 : x.beats), 0);
  let out = shots.map((s) => ({ ...s }));
  /* too many: the longest holds shortened (to two beats at least), then shots from the middle of the day left out
     (not the brand's, the opening's or the ending's); one beat over, a middle shot one beat shorter */
  for (let guard = 0; count(out) > budget && guard < 400; guard++) {
    const hold = out.reduce((best, s, i) => (i > 0 && s.beats > 2 && (best < 0 || s.beats > out[best].beats) ? i : best), -1);
    if (hold >= 0) { out[hold].beats--; continue; }
    const middle = out.map((s, i) => ({ s, i })).filter(({ s, i }) => i > 0 && i < out.length - 2 && !s.brand);
    const pool = middle.length ? middle : out.map((s, i) => ({ s, i })).filter(({ i }) => i > 0 && i < out.length - 1);
    if (count(out) - budget === 1 && pool.length) { out[pool[Math.floor(pool.length / 2)].i].beats--; continue; }
    if (!pool.length) {
      if (out.length > 1 && out.at(-1).beats > 1) { out.at(-1).beats--; continue; }
      if (out.length > 1) { out.pop(); continue; }
      break;
    }
    const drop = pool[Math.floor(pool.length / 2)].i;
    /* a jump cut's two parts go together */
    const pair = out.findIndex((s, i) => i !== drop && s.clip === out[drop].clip && Math.abs(i - drop) === 1);
    out = out.filter((_, i) => i !== drop && (count(out) - budget < 3 || i !== pair));
  }
  for (let guard = 0; count(out) < budget && guard < 400; guard++) {
    /* grow the shortest hold whose clip has a beat of room left (a jump cut's parts stay as they are) */
    let best = -1, bestRoom = 0;
    out.forEach((s, i) => {
      if (i === 0 || s.beats >= 5 || (!reuse && out.filter((o) => o.clip === s.clip).length > 1)) return;
      const clip = byId.get(s.clip);
      /* with few clips, a part grows only up to the next part of its clip */
      const next = reuse ? Math.min(...out.filter((o) => o !== s && o.clip === s.clip && o.from > s.from).map((o) => o.from - 0.3)) : Infinity;
      const room = clip.kind === 'still' ? 10 : Math.min(clip.duration, next) - s.from - (s.beats + 1) * period - 0.05;
      if (room < 0) return;
      if (best < 0 || s.beats < out[best].beats || (s.beats === out[best].beats && room > bestRoom)) { best = i; bestRoom = room; }
    });
    if (best < 0) {
      /* no room anywhere: a clip whose start can move back makes room */
      const i = out.findIndex((s, j) => j > 0 && s.from >= period && out.filter((o) => o.clip === s.clip).length === 1);
      if (i < 0) break;
      out[i].from = r3(out[i].from - period);
      continue;
    }
    out[best].beats++;
  }
  return out;
}

/**
 * Beats moved to the brand's shots until they make `share` % of the shots' beats (the brief's ask): from the longest
 * other holds (down to two beats), then other shots from the middle left out, their beats given to brand shots with
 * room in their clips. The total stays the same; nothing changes when no shot is the brand's.
 */
export function balanceBrand(shots, share, byId, period) {
  if (!share || !shots.some((s) => s.brand)) return shots;
  let out = shots.map((s) => ({ ...s }));
  const beatsOf = (s, i) => (i === 0 ? 2 : s.beats);
  const total = out.reduce((sum, s, i) => sum + beatsOf(s, i), 0);
  const brandBeats = () => out.reduce((sum, s, i) => sum + (s.brand ? beatsOf(s, i) : 0), 0);
  const room = (s) => {
    const c = byId.get(s.clip);
    return c.kind === 'still' ? 10 : c.duration - s.from - (s.beats + 1) * period - 0.05;
  };
  for (let guard = 0; brandBeats() < (total * share) / 100 && guard < 200; guard++) {
    const takers = out.map((s, i) => ({ s, i })).filter(({ s, i }) => i > 0 && s.brand && s.beats < 5 && room(s) >= 0 && out.filter((o) => o.clip === s.clip).length === 1);
    if (!takers.length) break;
    const taker = takers.reduce((a, b) => (b.s.beats < a.s.beats ? b : a));
    const giver = out.reduce((best, s, i) => (i > 0 && !s.brand && s.beats > 2 && (best < 0 || s.beats > out[best].beats) ? i : best), -1);
    if (giver >= 0) { out[giver].beats--; taker.s.beats++; continue; }
    const others = out.map((s, i) => ({ s, i })).filter(({ s, i }) => i > 0 && i < out.length - 1 && !s.brand);
    if (!others.length) break;
    const drop = others[Math.floor(others.length / 2)];
    /* its beats to the brand's shots, one at a time, as long as they have room */
    let left = drop.s.beats;
    out = out.filter((_, i) => i !== drop.i);
    for (let g = 0; left > 0 && g < 50; g++) {
      const t = out.filter((s, i) => i > 0 && s.brand && s.beats < 5 && room(s) >= 0).sort((a, b) => a.beats - b.beats)[0];
      if (!t) break;
      t.beats++; left--;
    }
    if (left > 0) { out.splice(Math.min(drop.i, out.length), 0, { ...drop.s, beats: left }); break; }
  }
  return out;
}

/** Without the agent, a brief is private direction. Only a labelled title is on-screen copy. */
function rulesTitle(brief, recipe) {
  const title = String(brief ?? '').match(/^[ \t]*(?:on[- ]screen[ \t]+)?title[ \t]*:[ \t]*([^\r\n]+)$/im)?.[1].trim() ?? '';
  if (title.length > 48) return '';
  return recipe.title.case === 'lower' ? title.toLowerCase() : title;
}

/** Minutes after midnight, for ordering a day. */
const dayOrder = (c) => c.minute ?? 0;

/**
 * A plan without an agent: the clips in the order of the day; out those too short to hold two beats and those whose
 * light or warmth is far from both neighbours'; two beats each, then fitted to the budget; labels from times alone.
 */
export function rulePlan({ clips, recipe, brief, timing }) {
  const { period, budget, flashSlots } = timing;
  const ordered = [...clips].sort((a, b) => dayOrder(a) - dayOrder(b) || a.path.localeCompare(b.path));
  const skip = [];
  const least = timing.mode === 'cuts' ? Math.min(...timing.slots.map(([x, y]) => y - x)) * SLOWEST : 2 * period + 0.1;
  let usable = ordered.filter((c) => {
    if (c.kind !== 'still' && c.duration < least) { skip.push({ clip: c.id, path: c.path, why: 'Too short to hold two beats.' }); return false; }
    return true;
  });
  /* every clip too short: they are used anyway (slowed), there is nothing else */
  if (!usable.length) { usable = ordered; skip.length = 0; }
  const few = clips.length < 3;
  const clash = (c, n) => Math.abs(c.light - n.light) > 0.18 || Math.abs(c.warmth - n.warmth) > 0.14;
  usable = usable.filter((c, i, all) => {
    const prev = all[i - 1], next = all[i + 1];
    if (all.length > 6 && prev && next && clash(c, prev) && clash(c, next)) {
      skip.push({ clip: c.id, path: c.path, why: 'Its light and colour clash with the clips either side.' });
      return false;
    }
    return true;
  });
  /* more clips than beats allow: an even spread of them */
  const most = Math.max(3, Math.floor(budget / 2));
  if (timing.mode !== 'cuts' && usable.length > most) {
    const keep = new Set(Array.from({ length: most }, (_, i) => usable[Math.round((i * (usable.length - 1)) / (most - 1))].id));
    for (const c of usable) if (!keep.has(c.id)) skip.push({ clip: c.id, path: c.path, why: 'Left out for time.' });
    usable = usable.filter((c) => keep.has(c.id));
  }
  const byId = new Map(clips.map((c) => [c.id, c]));
  if (timing.mode === 'cuts') {
    const n = timing.slots.length;
    const pick = usable.length > n ? Array.from({ length: n }, (_, i) => usable[Math.round((i * (usable.length - 1)) / Math.max(1, n - 1))]) : usable;
    for (const c of usable) if (!pick.includes(c)) skip.push({ clip: c.id, path: c.path, why: 'Left out for time.' });
    const fitted = fitSlots(pick.map((c) => ({ clip: c.id, path: c.path, from: few && c.kind !== 'still' ? 0 : c.kind === 'still' ? 0 : r3(c.duration * 0.3), activity: '', brand: false })), timing.slots, byId,
      few ? moreParts(usable, n) : usable.filter((c) => !pick.includes(c)));
    return { title: rulesTitle(brief, recipe), subtitle: '', ending: '', closing: '',
      flashes: fillFlashes([], fitted.shots, flashSlots), shots: fitted.shots, slots: fitted.slots, skip, problems: fitted.problems };
  }
  const shots = few ? partsOf(usable, budget, period)
    : usable.map((c) => ({ clip: c.id, path: c.path, from: c.kind === 'still' ? 0 : r3(Math.max(0, (c.duration - 2 * period) * 0.35)), beats: 2, activity: '', brand: false }));
  return {
    title: rulesTitle(brief, recipe),
    subtitle: '', ending: '', closing: '',
    flashes: fillFlashes([], shots, flashSlots), shots: fitBudget(shots, budget, byId, period, { reuse: few }), skip, problems: [],
  };
}

/**
 * One or two clips made into the shots of a reel on the beat grid: two-beat parts of each, spread evenly through it in
 * its own order (a picture once), as many as the budget asks and the clips hold.
 */
export function partsOf(clips, budget, period) {
  const want = Math.max(1, Math.ceil(budget / 2));
  const span = 2 * period;
  const room = (c) => (c.kind === 'still' ? 1 : Math.max(1, Math.floor((c.duration - 0.1 + 0.3) / (span + 0.3))));
  const total = clips.reduce((n, c) => n + room(c), 0);
  return clips.flatMap((c) => {
    const n = Math.max(1, Math.min(room(c), Math.round((want * room(c)) / total)));
    if (c.kind === 'still') return [{ clip: c.id, path: c.path, from: 0, beats: 2, activity: '', brand: false }];
    const gap = n > 1 ? (c.duration - 0.1 - n * span) / (n - 1) : 0;
    return Array.from({ length: n }, (_, i) => ({ clip: c.id, path: c.path, from: r3(Math.max(0, i * (span + Math.max(0.3, gap)))), beats: 2, activity: '', brand: false }));
  });
}

/** The plan: the agent's, else the rules'. Returns it with who made it (and why the rules did). */
export async function makePlan(input, { signal, ask = askAgent } = {}) {
  const ctx = { clips: input.clips, period: input.timing.period, budget: input.timing.budget, flashSlots: input.timing.flashSlots, share: brandShareFromBrief(input.brief),
    slots: input.timing.mode === 'cuts' ? input.timing.slots : null };
  const answer = await ask(planPrompt(input), (t) => parsePlan(t, ctx), { signal, images: input.sheets.map((s) => s.file) });
  if (answer.value) return { plan: answer.value, by: answer.by };
  /* a note only an editor can follow: nothing changes without one */
  if (input.previous) throw new HttpError(503, `The AI editor didn't answer, so the reel is as it was${answer.why ? ` (${answer.why})` : ''}.`);
  const plan = rulePlan(input);
  if (input.recipe.labels?.elapsedIfUnknown || input.recipe.title?.measured || input.recipe.title?.shots ||
    [input.recipe.labels?.left, input.recipe.labels?.right].includes('activity')) {
    const subjects = new Map();
    for (const sheet of input.sheets.slice(0, 4)) {
      const values = await labelSubjects(sheet, signal);
      sheet.ids.forEach((id, i) => subjects.set(id, values[i]));
    }
    supplyLabels(plan, { ...input, clips: input.clips.map(c => ({ ...c, subject: subjects.get(c.id) })) });
  }
  return { plan, by: 'rules', why: answer.why };
}

// Base new wording only on the creator's directions or visible subject matter.
// Never transfer a stranger's names, schedule, or sponsor copy from OCR.
export function supplyLabels(plan, { recipe, brief = '', clips, timing }) {
  const { title, labels } = recipe;
  const names = new Map([...brief.matchAll(/^\s*(C\d+)\s*:\s*([^\r\n]{1,40})$/gim)].map(m => [m[1].toUpperCase(), m[2].trim()]));
  const byId = new Map(clips.map(c => [c.id, c]));
  const shotNames = new Map([...brief.matchAll(/^\s*shot[ \t]+(\d+)[ \t]*:[ \t]*([^\r\n]{1,40})$/gim)].map(m => [Number(m[1]), m[2].trim()]));
  if (/\b(?:no|without|skip) (?:on-screen )?(?:text|words|labels)\b/i.test(brief)) {
    recipe.labels = { ...labels, left: 'none', right: 'none' };
    return;
  }
  if (!plan.title && title.shots && !/\b(no|without|skip) (?:a |the )?(?:title|text|words)\b/i.test(brief)) {
    const subject = clips.find(c => c.subject && clips.filter(other => other.subject === c.subject).length > clips.length/2)?.subject;
    const seconds = Math.max(1, Math.round(timing.length || 0));
    const words = subject || (seconds < 60 ? seconds + ' seconds' : Math.floor(seconds/60) + 'm ' + seconds%60 + 's');
    plan.title = title.uppercase ? words.toUpperCase() : words;
  }
  if ([labels.left, labels.right].includes('activity')) {
    for (const [i, shot] of plan.shots.entries()) {
      const clip = byId.get(shot.clip);
      shot.activity = shotNames.get(i + 1) || names.get(shot.clip) || clip?.subject || '';
    }
  }
}
