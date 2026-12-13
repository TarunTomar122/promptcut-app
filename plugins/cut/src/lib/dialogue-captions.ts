/**
 * Plain captions at the edges of a Transcript cut. planCutRange trims a cue that has word timings (timedText) word
 * by word, but a plain cue (an edited VTT, an imported SRT) only gets new times: the removed words would stay on
 * screen. This works out which words of each edge cue were spoken in the cut, by matching the cue's words to the
 * removed text exactly, and gives those cues stand-in word timings so planCutRange removes those words and keeps the rest.
 *
 *   const dc = planDialogueCaptions(editModel(), range, textOf);
 *   if (dc.problem) throw new Error(dc.problem);
 *   const plan = finishDialogueCaptions(planCutRange(dc.model, range), dc.plain);
 *
 * The stand-in timings are never written: finishDialogueCaptions takes them out of the plan again, so the cue keeps
 * plain text (exactly its kept words, line breaks and punctuation included). Where the words cannot be matched with
 * certainty (a translation, styling, a rephrased line, a repeated word, speech that no caption shows) nothing is
 * guessed: `problem` says why, for the caller to block the cut. Inner cues and the cue edges must account for the
 * removed words in order; extra words may sit only in a gap of OPEN_GAP_MS or more, and a reading that gives more
 * of them to the edge captions wins over one that leaves them to a gap.
 *
 * Pure, no React.
 */
import { timedForCut, trimSpokenCue, MIN_CUE_S, type EditClip, type EditModel, type EditPlan, type EditTrack, type Op } from '@promptcut/film/page';

/** planCutRange's touch tolerance (timeline-edit TOUCH_MS). */
const TOUCH = 1;
/** A cue reaching less than this into the cut can only have lost silence or the tail of a sound: its text stays. */
export const EDGE_SLIVER_MS = 150;
/** A gap between captions at least this long may hold speech that no caption shows. */
export const OPEN_GAP_MS = 250;

export interface DialogueCaptions {
  /** The model to plan the cut on: the same object when nothing needs help, else a copy. */
  model: EditModel;
  /** Ids of cues given stand-in timings; pass to finishDialogueCaptions. */
  plain: ReadonlySet<string>;
  spans?: ReadonlyMap<string, { left: number; count: number }>;
  /** Why the cut would leave captions wrong; the caller should block it and show this. */
  problem?: string;
}

type Token = { raw: string; word: string };
type Cue = { clip: EditClip; text: string; tokens: Token[]; words: string[] };

/** One spoken word as compared: case, accents of form, apostrophes and punctuation ignored. */
export function normWord(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

/** The words of a removed stretch as the transcript gives them. */
export function wordsOf(text: string): string[] {
  return text.split(/\s+/).map(normWord).filter(Boolean);
}

/** A plain cue's text cut into words, each with its own spacing after it (so the parts join back to the text). */
function tokensOf(text: string): Token[] {
  const out: Token[] = [];
  for (const raw of text.match(/\s*\S+\s*/g) ?? []) {
    const word = normWord(raw);
    /* a dash or a lone mark goes with the word before it (or after it, at the start) */
    if (!word && out.length) out[out.length - 1]!.raw += raw;
    else if (!word) out.push({ raw, word: '' });
    else if (out.length === 1 && !out[0]!.word) out[0] = { raw: out[0]!.raw + raw, word };
    else out.push({ raw, word });
  }
  return out.length === 1 && !out[0]!.word ? [] : out;
}

const styled = (text: string) => /[<&]/.test(text);
/** The words of a cue only read for matching (inner cues go whole): markup dropped. */
const looseWords = (text: string) => wordsOf(text.replace(/<[^>]*>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' '));

const quote = (text: string) => {
  const s = text.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  return `“${s.length > 40 ? s.slice(0, 39).trimEnd() + '…' : s}”`;
};

const stamp = (ms: number) => {
  const t = Math.max(0, Math.round(ms));
  const h = Math.floor(t / 3600000), m = Math.floor(t / 60000) % 60, s = Math.floor(t / 1000) % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(t % 1000).padStart(3, '0')}`;
};

/** `count` stamps spread over [from, to), whole ms; to > from. */
function spread(count: number, from: number, to: number): number[] {
  const lo = Math.ceil(from), hi = Math.ceil(to) - 1;
  return Array.from({ length: count }, (_, i) => Math.min(hi, lo + Math.floor((i * (hi - lo + 1)) / Math.max(1, count))));
}

/** The cue's tokens with stand-in timings: `before` words before a, `cut` in [a, b), the rest from b. */
function synthetic(cue: Cue, before: number, cut: number, a: number, b: number): string {
  const { startMs: s, endMs: e } = cue.clip;
  const after = cue.tokens.length - before - cut;
  const at = [
    ...spread(before, s, a),
    ...Array<number>(cut).fill(Math.max(Math.ceil(a), Math.ceil(s))),
    ...spread(after, b, e),
  ];
  return cue.tokens.map((t, i) => `<${stamp(at[i]!)}>${t.raw}`).join('');
}

const eq = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((w, i) => w === b[i]);

/** Every place `needle` stands in `hay`. */
function places(hay: readonly string[], needle: readonly string[]): number[] {
  const out: number[] = [];
  for (let i = 0; i + needle.length <= hay.length; i += 1) if (eq(hay.slice(i, i + needle.length), needle)) out.push(i);
  return out;
}

/** Whether `words` are the inner cues' words in order, with extra words only in open gaps (gaps.length = blocks + 1). */
function aligns(words: readonly string[], blocks: readonly (readonly string[])[], gaps: readonly boolean[]): boolean {
  const memo = new Map<number, boolean>();
  const go = (bi: number, pos: number): boolean => {
    const key = bi * 100000 + pos;
    if (memo.has(key)) return memo.get(key)!;
    let ok = false;
    if (bi === blocks.length) ok = pos === words.length || gaps[bi]!;
    else {
      const block = blocks[bi]!;
      const most = gaps[bi] ? words.length - pos : 0;
      for (let extra = 0; extra <= most && !ok; extra += 1) {
        const p = pos + extra;
        if (p + block.length <= words.length && eq(words.slice(p, p + block.length), block)) ok = go(bi + 1, p + block.length);
      }
    }
    memo.set(key, ok);
    return ok;
  };
  return go(0, 0);
}

// A pause cut must never remove caption words. A cue without word
// timestamps can lose a silent tail but cannot be split into duplicate cues.
export function safeCaptionPause(text:string, start:number, end:number, from:number, to:number) {
  if (end <= from + TOUCH || start >= to - TOUCH) return true;
  if (start >= from - TOUCH && end <= to + TOUCH) return false;
  const full = timedForCut(text,start,end);
  if (!full) return !!text && !/<\d[\d:.]*>/.test(text) && start < from && end <= to && from-start >= MIN_CUE_S*1000;
  const after = trimSpokenCue(full,start,end,from,to,true);
  const plain = (s:string) => s.replace(/<\d[\d:.]*>/g,'').trim();
  return !!after && plain(full)===plain(after.timedText);
}

/**
 * Plain caption cues crossing the edges of a cut [startMs, endMs) whose removed words are `text`: given stand-in word
 * timings where their words match the removed text with certainty, else a problem. `textOf`: a cue clip's own text
 * (VttCue.text) by its clip id; caption-blocks cueOf(id) gives its file and cue id.
 */
export function planDialogueCaptions(
  model: EditModel,
  range: { startMs: number; endMs: number; text: string },
  textOf: (clipId: string) => string | null | undefined,
): DialogueCaptions {
  // Some WebVTT tracks have a first word without a timestamp. Validate the
  // whole line here so styled or malformed lines cannot fall through to a split.
  const { startMs, endMs } = range;
  let issue: string | undefined;
  let updated = false;
  const tracks = model.map(track => {
    if (!track.captions || track.locked) return track;
    const clips = track.clips.map(c => {
      if (c.endMs <= startMs + TOUCH || c.startMs >= endMs - TOUCH ||
          (c.startMs >= startMs - TOUCH && c.endMs <= endMs + TOUCH)) return c;
      const raw = c.timedText ?? textOf(c.id);
      if (!raw || !/<\d[\d:.]*>/.test(raw)) return c;
      const timedText = timedForCut(raw, c.startMs, c.endMs);
      if (!timedText) issue = 'A caption has styling or incomplete word timings at this cut. Check it on the timeline first.';
      if (!timedText || timedText === c.timedText) return c;
      updated = true;
      return { ...c, timedText };
    });
    return { ...track, clips };
  });
  if (issue) return { model, plain: new Set(), problem: issue };
  if (updated) model = tracks;
  const unchanged: DialogueCaptions = { model, plain: new Set() };
  const { startMs: a, endMs: b } = range;
  if (!(b - a > TOUCH)) return unchanged;
  if (range.text === '') {
    for (const t of model) if (t.captions && !t.locked) for (const c of t.clips) {
      if (c.startMs >= b || c.endMs <= a) continue;
      if (!safeCaptionPause(c.timedText ?? textOf(c.id) ?? '', c.startMs,c.endMs,a,b))
        return { ...unchanged, problem:'A caption needs the time in this pause. Keep this pause or adjust the caption first.' };
    }
    return unchanged;
  }
  const R = wordsOf(range.text ?? '');
  const patch = new Map<string, string>();
  const spans = new Map<string, { left: number; count: number }>();
  const match = (cue: Cue, left: number, count: number) => {
    spans.set(cue.clip.id, { left, count });
    patch.set(cue.clip.id, synthetic(cue, left, count, a, b));
  };

  for (const track of model) {
    if (!track.captions || track.locked) continue;
    /* sorted as planCutRange sees them: what it trims, what it takes out whole */
    const tails: EditClip[] = [], heads: EditClip[] = [], spans: EditClip[] = [], inner: EditClip[] = [];
    for (const c of [...track.clips].sort((x, y) => x.startMs - y.startMs)) {
      if (!c.cue || c.endMs <= a + TOUCH || c.startMs >= b - TOUCH) continue;
      if (c.startMs >= a - TOUCH && c.endMs <= b + TOUCH) inner.push(c);
      else if (c.startMs < a && c.endMs > b) spans.push(c);
      else if (c.startMs < a) tails.push(c);
      else heads.push(c);
    }
    /* word-timed cues are planCutRange's own; a cue reaching only a sliver into the cut keeps its words */
    const needs = (c: EditClip, overlap: number) => !c.timedText && overlap > EDGE_SLIVER_MS;
    const edges = [
      ...tails.filter(c => needs(c, Math.min(c.endMs, b) - a)),
      ...heads.filter(c => needs(c, c.endMs > b ? b - Math.max(c.startMs, a) : 0)),
      ...spans.filter(c => needs(c, b - a)),
    ];
    if (!edges.length) continue;
    if (tails.length > 1 || heads.length > 1 || (spans.length && tails.length + heads.length + spans.length + inner.length > 1))
      return { ...unchanged, problem: `Captions overlap at this cut (${quote(textOf(edges[0]!.id) ?? '')}). Separate them on the timeline first.` };

    const cueOf = (c: EditClip): Cue | string => {
      const text = textOf(c.id);
      if (text == null) return `Couldn’t read the caption at this cut. Refresh the transcript and try again.`;
      if (styled(text)) return `Caption ${quote(text)} has styling at this cut. Remove the styling, or cut it on the timeline instead.`;
      const tokens = tokensOf(text);
      return { clip: c, text, tokens, words: tokens.map(t => t.word) };
    };

    /* one cue across the whole cut: the removed words must stand in it once */
    if (spans.length) {
      const cue = cueOf(spans[0]!);
      if (typeof cue === 'string') return { ...unchanged, problem: cue };
      if (!R.length || !cue.words.length) continue;
      const at = places(cue.words, R);
      if (!at.length) return { ...unchanged, problem: mismatch(cue) };
      if (at.length > 1) return { ...unchanged, problem: repeated(cue) };
      const left = at[0]!, right = cue.words.length - left - R.length;
      const { startMs: s, endMs: e } = cue.clip;
      if ((left || right) && (a - s) + (e - b) < MIN_CUE_S * 1000) return { ...unchanged, problem: tooShort(cue) };
      match(cue, left, R.length);
      continue;
    }

    const tail = tails[0], head = heads[0];
    const tailCue = tail && edges.includes(tail) ? cueOf(tail) : null;
    const headCue = head && edges.includes(head) ? cueOf(head) : null;
    if (typeof tailCue === 'string') return { ...unchanged, problem: tailCue };
    if (typeof headCue === 'string') return { ...unchanged, problem: headCue };
    /* gaps between what the cut holds, open where uncaptioned speech fits */
    const bounds: [number, number][] = [
      [tail ? tail.endMs : a, a],
      ...inner.map(c => [c.endMs, c.startMs] as [number, number]),
      [b, head ? head.startMs : b],
    ];
    const gaps = bounds.slice(0, -1).map(([end], i) => bounds[i + 1]![1] - end >= OPEN_GAP_MS);
    const blocks = inner.map(c => looseWords(textOf(c.id) ?? ''));
    const n1 = tailCue ? tailCue.words.length : 0, n2 = headCue ? headCue.words.length : 0;
    const found: [number, number][] = [];
    for (let k1 = 0; k1 <= n1; k1 += 1) {
      if (!eq(tailCue ? tailCue.words.slice(n1 - k1) : [], R.slice(0, k1))) continue;
      for (let k2 = 0; k2 <= n2 && k1 + k2 <= R.length; k2 += 1) {
        if (!eq(headCue ? headCue.words.slice(0, k2) : [], R.slice(R.length - k2))) continue;
        if (aligns(R.slice(k1, R.length - k2), blocks, gaps)) found.push([k1, k2]);
      }
    }
    const named = [tailCue, headCue].filter((c): c is Cue => !!c && c.words.length > 0);
    if (!named.length) continue;
    if (!found.length) return { ...unchanged, problem: mismatch(named[0]!) };
    /* words a caption shows beat uncaptioned speech in a gap; two equal readings are a real doubt */
    const most = Math.max(...found.map(([x, y]) => x + y));
    const best = found.filter(([x, y]) => x + y === most);
    if (best.length > 1) {
      const which = best.some(f => f[0] !== best[0]![0]) && tailCue ? tailCue : headCue ?? tailCue!;
      return { ...unchanged, problem: repeated(which) };
    }
    const [k1, k2] = best[0]!;
    /* nothing of an edge cue matched, but the cut reaches into it beside speech no caption shows: can't tell */
    if (R.length && tailCue && n1 && !k1 && gaps[0]) return { ...unchanged, problem: unsure(tailCue) };
    if (R.length && headCue && n2 && !k2 && gaps.at(-1)) return { ...unchanged, problem: unsure(headCue) };
    if (tailCue && k1) {
      if (k1 < n1 && a - tailCue.clip.startMs < MIN_CUE_S * 1000) return { ...unchanged, problem: tooShort(tailCue) };
      match(tailCue, n1 - k1, k1);
    }
    if (headCue && k2) {
      if (k2 < n2 && headCue.clip.endMs - b < MIN_CUE_S * 1000) return { ...unchanged, problem: tooShort(headCue) };
      match(headCue, 0, k2);
    }
  }

  if (!patch.size) return unchanged;
  const next: EditTrack[] = model.map(t => t.clips.some(c => patch.has(c.id))
    ? { ...t, clips: t.clips.map(c => (patch.has(c.id) ? { ...c, timedText: patch.get(c.id)! } : c)) }
    : t);
  return { model: next, plain: new Set(patch.keys()), spans };
}

const mismatch = (cue: Cue) =>
  `Caption ${quote(cue.text)} doesn’t match the spoken words being cut (a translation or edited text?). Fix the caption, or cut it on the timeline instead.`;
const repeated = (cue: Cue) =>
  `Caption ${quote(cue.text)} repeats words at this cut, so it isn’t clear which to remove. Edit the caption by hand after cutting on the timeline.`;
const unsure = (cue: Cue) =>
  `Can’t tell which words of caption ${quote(cue.text)} are in this cut. Fix the caption to match the speech, or cut it on the timeline instead.`;
const tooShort = (cue: Cue) =>
  `Caption ${quote(cue.text)} would be too short to show after this cut. Edit it on the timeline instead.`;

/** The plan with the stand-in word timings taken out again: those cues keep plain text, only the words removed. */
export function finishDialogueCaptions(plan: EditPlan, plain: ReadonlySet<string>): EditPlan {
  if (!plain.size) return plan;
  let changed = false;
  const ops = plan.ops.map((op): Op => {
    if (op.op !== 'fields' || !plain.has(op.clip) || typeof op.fields.timedText !== 'string') return op;
    changed = true;
    return { ...op, fields: { ...op.fields, timedText: op.fields.timedText.replace(/<\d[\d:.]*>/g, '') } };
  });
  return changed ? { ...plan, ops } : plan;
}


/** Resolve each selection against the original caption. Never use a previous
 * selection's temporary word stamps as evidence for the next one. */
export function batchDialogueCaptions(model: EditModel, ranges: readonly { startMs: number; endMs: number; text: string }[],
  textOf: (id: string) => string | null | undefined): DialogueCaptions {
  if (ranges.length === 1) return planDialogueCaptions(model, ranges[0]!, textOf);
  const cuts = [...ranges].sort((a,b) => a.startMs - b.startMs);
  const spans = new Map<string, Map<number, {left: number; count: number}>>();
  const updated = new Map<string, string>();
  for (const [i, range] of cuts.entries()) {
    const dc = planDialogueCaptions(model, range, textOf);
    if (dc.problem) return dc;
    for (const [id, span] of dc.spans ?? []) {
      if (!spans.has(id)) spans.set(id, new Map());
      spans.get(id)!.set(i, span);
    }
    if (dc.model !== model) for (const t of dc.model) if (t.captions)
      for (const c of t.clips) if (c.timedText && !dc.plain.has(c.id)) updated.set(c.id, c.timedText);
  }
  const unsafe = { model, plain: new Set<string>(), problem: 'These cuts conflict in a rewritten caption. Check the caption or apply one cut at a time.' };
  for (const track of model) for (const c of track.clips) {
    const parts = spans.get(c.id);
    if (!parts) continue;
    const tokens = tokensOf(textOf(c.id) ?? '');
    const at: number[] = [];
    let from = c.startMs;
    for (const [i, {startMs, endMs}] of cuts.entries()) {
      if (startMs >= c.endMs || endMs <= c.startMs) continue;
      const span = parts.get(i);
      if (!span) {
        // A cut may just graze a caption's leading or trailing silence.
        if (endMs <= c.startMs + EDGE_SLIVER_MS) from = endMs;
        else if (startMs >= c.endMs - EDGE_SLIVER_MS) {
          if (startMs <= from && tokens.length > at.length) return unsafe;
          at.push(...spread(tokens.length - at.length, from, startMs));
        } else return unsafe;
        continue;
      }
      if (span.left < at.length || (span.left > at.length && startMs <= from)) return unsafe;
      at.push(...spread(span.left - at.length, from, startMs));
      at.push(...Array<number>(span.count).fill(Math.max(startMs,c.startMs)));
      from = endMs;
    }
    if (at.length > tokens.length || (at.length < tokens.length && from >= c.endMs)) return unsafe;
    at.push(...spread(tokens.length - at.length, from, c.endMs));
    updated.set(c.id, tokens.map((token,i) => `<${stamp(at[i]!)}>${token.raw}`).join(''));
  }
  if (!updated.size) return { model, plain: new Set() };
  return { model: model.map(t => t.captions ? { ...t, clips: t.clips.map(c =>
    updated.has(c.id) ? { ...c, timedText: updated.get(c.id)! } : c) } : t), plain: new Set(spans.keys()) };
}
