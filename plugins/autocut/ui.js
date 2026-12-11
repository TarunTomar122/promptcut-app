/**
 * Promptcut's Auto edit tab (the library drawer's first tab): the one-button edit of a talking-head clip as steps the
 * person switches on and off — cuts, look, captions, mirror, sound — under a recipe (a saved set of them).
 *
 * The panel reads as the edit's pipeline: a header with the recipe and what the cut did (or the run's progress), then
 * one compact row per step (all of them in view), opened one at a time, by the person:
 *   · Cuts: the pace, and a way into the review of every cut (Gling-style), opened in place of the steps: what was said,
 *     why it went, a click to hear it, one to keep it after all (`cuts.keep`, by the cut's span; server edit.mjs withKept).
 *     And the transcript (Descript-style), opened the same way: every word of the take (GET transcript), the cuts crossed
 *     out where they were; a click on one keeps it (or cuts it again), on any other word plays from it. Each paragraph starts
 *     with its time in the film (a click plays from it), and a search over it lights every match (Enter: the next, played).
 *   · Look: the person's own frame through every look (the server's look-previews, as JPEGs), a few seconds of it moving
 *     on hover (look-clip), and the strength.
 *   · Captions: each style drawn over the person's own frame.
 * Changes go to the film through Auto Cut's routes (server.mjs), a moment after the last one; a run's steps come as the
 * plugin's `progress` events and its end as a `run` event. A run started elsewhere (Promptcut's start, another window) is
 * followed by its request id — a reel made like another one (the home page's "Make it like a reel you love", the
 * `reel` route) among them: its steps shown in a creator's words, and once made, what it made (GET reel) in the header;
 * and a launch film (the home page's Launch film template, the `launch` route), its steps shown the same way.
 * The B-roll spots marked on the timeline (film markers with `spot`, the film plugin's
 * markers route) are counted in the header. What the person picks (`draft`) is kept apart from what the film has: a change made while
 * a run goes is sent once it ends, never lost to the earlier run's answer.
 *
 * A custom element (plugins/README.md, An element), no framework, no build.
 */
import { chat, open, openSettings, pluginApi, project, toast } from 'promptcut/studio';

const ID = 'autocut';
const FALLBACK_LOOKS = { 'clean-natural': 'Clean natural', 'golden-room': 'Golden room', 'teal-orange': 'Teal & orange', 'portra-film': 'Portra film', 'moody-night': 'Moody night', 'bright-airy': 'Bright & airy', 'seventies-faded': '70s faded', 'classic-chrome': 'Classic chrome' };
const DEFAULT_STRENGTH = { 'clean-natural': 90, 'golden-room': 85, 'teal-orange': 80, 'portra-film': 85, 'moody-night': 80, 'bright-airy': 85, 'seventies-faded': 85, 'classic-chrome': 85 };
/* looks shipped before the current eight, by the one that took each one's place (studio/server/library.mjs LEGACY_LOOKS) */
const LEGACY_LOOKS = { 'warm-film': 'golden-room', 'pastel-film': 'portra-film', 'clean-bright': 'clean-natural', moody: 'moody-night', mono: 'classic-chrome' };
/* the preset a look's file is of: promptcut-<preset>-<sha8>.cube (server.mjs installLook), or an older <preset>.cube */
const presetOf = (look) => { const id = presetOfFile(look); return LEGACY_LOOKS[id] ?? id; };
const presetOfFile = (look) => look?.preset ?? (/\/promptcut-([a-z0-9-]+)-[0-9a-f]{8}\.cube$/.exec(look?.path ?? '')?.[1] ?? /\/([a-z0-9-]+)\.cube$/.exec(look?.path ?? '')?.[1] ?? null);

/* recipes: the server's (recipes.mjs), then the person's own, kept in this browser */
const KEEP = 'promptcut.recipes.v1';
/* v2 (12-09): the default became Clean natural, mirrored, quiet captions; a recipe picked before starts there again */
const PICKED = 'promptcut.recipe.v2';
const OPENED = 'promptcut.modules.open';
const read = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key, value) => { try { localStorage.setItem(key, value); return true; } catch { return false; } };
/* the step opened is remembered for this session only: every new session starts with all of them closed */
const readSession = (key) => { try { return sessionStorage.getItem(key); } catch { return null; } };
const writeSession = (key, value) => { try { sessionStorage.setItem(key, value); } catch { /* not kept */ } };
const isModules = (m) => Boolean(m) && typeof m === 'object' && ['cuts', 'mirror', 'look', 'captions', 'broll'].every((k) => m[k] && typeof m[k] === 'object');
const ownRecipes = () => {
  try {
    const all = JSON.parse(read(KEEP) ?? '{}');
    return Object.fromEntries(Object.entries(all && typeof all === 'object' ? all : {})
      .filter(([id, r]) => /^[a-z0-9-]{1,40}$/.test(id) && r && typeof r.name === 'string' && isModules(r.modules)));
  } catch { return {}; }
};

const DEFAULT_SOUND = { on: true, music: 'medium' };
/* a reel made like another (the `reel` operation): its own steps */
const REEL_STEPS = [['reference', 'Studying the reference reel'], ['clips', 'Looking at your clips'], ['plan', 'Planning the edit'], ['build', 'Building your reel']];
/* the request a reel was started with, kept by the home page's dialog (ReelStart.tsx reelRequestKey), to start it again */
const REEL_REQUEST = (projectId) => `promptcut.reel.${projectId}`;
/* a launch film (the `launch` operation): its own steps, and the request the home page's dialog kept
   (LaunchStart.tsx launchRequestKey) to start it again */
const LAUNCH_STEPS = [['cut', 'Cutting your talk'], ['voice', 'Cleaning your voice'], ['plan', 'Planning the film'], ['archive', 'Finding archive footage'], ['screens', 'Cutting your screen recordings'], ['build', 'Building the film'], ['music', 'Laying the music']];
const LAUNCH_REQUEST = (projectId) => `promptcut.launch.${projectId}`;
/* what a run that did not end well is called, by its operation */
const FAILED = { reel: 'The reel was not made.', launch: 'The launch film was not made.', 'like-video': 'The video was not made.' };
/* a video made like a YouTube video (the `like-video` operation): its own steps, Auto Cut's among them */
const LIKE_STEPS = [['reference', 'Studying the video'], ['clips', 'Sorting your clips'], ['transcribe', 'Listening to your take'], ['plan', 'Planning cuts'], ['voice', 'Cleaning your voice'], ['arrange', 'Placing your B-roll'], ['music', 'Finding music']];
/** Every step's name as the person reads it, by id, for a step told running that a list does not hold. */
/** A style of the person's own, drawn small from its colours: its page, and a sticker on it. */
const swatch = (spec, words = 'Aa') => {
  const safe = (v) => String(v ?? '').replace(/[^#0-9a-zA-Z(),.% -]/g, '');
  const ink = safe(spec.sticker?.ink), fill = safe(spec.sticker?.fill);
  return `<span class="bswatch" style="background:${safe(spec.background)}"><i style="background:${fill};color:${ink === '' ? '#111' : ink};transform:rotate(${Number(spec.sticker?.tilt) || 0}deg);border-radius:${Number(spec.sticker?.radius) || 0}em">${esc(words)}</i></span>`;
};

const STEP_NAMES = { landing: 'Putting it on your timeline', write: 'Putting it on your timeline', broll: 'Finding B-roll', voice: 'Cleaning up your voice', spots: 'Finding spots for B-roll', arrange: 'Placing your B-roll', faces: 'Finding your face', matte: 'Fixing face color' };
const STEPS = [['transcribe', 'Listening to your take'], ['retakes', 'Finding repeated takes'], ['plan', 'Planning cuts'], ['verify', 'Checking for clipped words'], ['look', 'Applying your look'], ['captions', 'Writing captions'], ['sfx', 'Adding sound effects'], ['sound', 'Balancing the sound']];
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const mmss = (v) => { const s = Math.round(num(v, NaN)); return Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : '–'; };
const stamp = (v) => { const t = Math.max(0, num(v)); return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`; };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clone = (v) => JSON.parse(JSON.stringify(v));
/* why a cut went, as a short tag: the planner's reasons (planner.mjs: filler, stutter, retake, pause; joined by +) */
const REASONS = { filler: ['um', 'Ums'], stutter: ['stutter', 'Stutters'], retake: ['retake', 'Retakes'], pause: ['pause', 'Pauses'] };
const PACES = [['loose', 'Loose'], ['natural', 'Natural'], ['tight', 'Tight']];
const MUSIC = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']];
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/* a reel's length: seconds under a minute, else m:ss */
const secs = (v) => { const t = Math.round(num(v)); return t < 60 ? `${t} s` : mmss(t); };
/* a pause shorter than this is hard to hear on its own (the review folds them) */
const SHORT_PAUSE = 0.3;
const reasonOf = (cut) => { const first = String(cut?.reason ?? '').split('+').find((r) => REASONS[r]); return first ?? 'filler'; };
/* a cut the person keeps (`cuts.keep`, spans or older starts): the same match `restore` uses to take one out again */
const keptBy = (keep, cut) => keep.some((k) => {
  const [a, b] = Array.isArray(k) ? k : [k, k];
  return Math.abs(num(a) - num(cut.start)) <= 0.02 || (num(a) < num(cut.end) && num(b) > num(cut.start));
});

/**
 * The transcript as paragraphs of runs, in the take's order: a word that stays ({ cut: -1, words: [it] }), or one cut
 * ({ cut: its index in `cuts`, words }), its words those whose middle falls in it; a cut no word was heard in (a pause,
 * or an um the transcript missed) is a run with no words. A paragraph ends after a sentence once it is long enough or a
 * long pause follows, or at a very long pause; never inside a cut. `cuts` are sorted by start and do not overlap.
 */
export function transcriptParas(words, cuts) {
  const list = (Array.isArray(words) ? words : [])
    .filter((w) => w && String(w.text ?? '').trim() && Number.isFinite(Number(w.start)) && Number.isFinite(Number(w.end)))
    .map((w) => ({ text: String(w.text).trim(), start: Number(w.start), end: Number(w.end) }))
    .sort((a, b) => a.start - b.start);
  const used = new Set();
  let ci = 0;
  const at = list.map((w) => {
    const mid = (w.start + w.end) / 2;
    while (ci < cuts.length && num(cuts[ci].end) <= mid) ci++;
    const hit = ci < cuts.length && num(cuts[ci].start) <= mid ? ci : -1;
    if (hit >= 0) used.add(hit);
    return hit;
  });
  const runs = [];
  const push = (cut, word) => {
    const last = runs.at(-1);
    if (word && cut >= 0 && last && last.cut === cut && last.words.length) last.words.push(word);
    else runs.push({ cut, words: word ? [word] : [] });
  };
  let k = 0;
  const lone = (until) => { for (; k < cuts.length && num(cuts[k].start) <= until; k++) if (!used.has(k)) push(k, null); };
  list.forEach((w, i) => { lone(at[i] >= 0 ? Math.min(w.start, num(cuts[at[i]].start)) : w.start); push(at[i], w); });
  lone(Infinity);
  /* where the next word starts, after each run */
  const next = new Array(runs.length).fill(null);
  for (let i = runs.length - 2; i >= 0; i--) next[i] = runs[i + 1].words[0]?.start ?? next[i + 1];
  const paras = [];
  let para = [], count = 0, pending = false;
  runs.forEach((run, i) => {
    if (pending && run.words.length) { paras.push(para); para = []; count = 0; pending = false; }
    para.push(run);
    count += run.words.length;
    const last = run.words.at(-1);
    if (!last || next[i] == null) return;
    const gap = next[i] - last.end;
    const sentence = /[.?!…]["'”’)\]]*$/.test(last.text);
    if ((sentence && (count >= 40 || gap >= 1.2)) || (gap >= 2.5 && count >= 8) || (count >= 120 && gap >= 0.3)) pending = true;
  });
  if (para.length) paras.push(para);
  return paras;
}

/* words as the search compares them: no case, no accents, no punctuation (“don’t,” finds dont) */
export const fold = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}\s]+/gu, '').replace(/\s+/g, ' ').trim();

/**
 * The search over the transcript: `texts` its words in order (a cut: its words as one), `query` what was typed. Each
 * match (in order, none overlapping) as the indexes of the words it covers; a match may begin or end inside a word, and
 * may run over several. Nothing for an empty query.
 */
export function findIn(texts, query) {
  const q = fold(query);
  if (!q) return [];
  let all = '';
  const at = [];
  texts.forEach((t, i) => {
    const f = fold(t);
    if (!f) return;
    if (all) all += ' ';
    at.push([i, all.length, all.length + f.length]);
    all += f;
  });
  const out = [];
  let k = 0;
  for (let from = all.indexOf(q); from >= 0; from = all.indexOf(q, from + q.length)) {
    const to = from + q.length;
    while (k < at.length && at[k][2] <= from) k++;
    const hit = [];
    for (let j = k; j < at.length && at[j][1] < to; j++) hit.push(at[j][0]);
    if (hit.length) out.push(hit);
  }
  return out;
}

const ICON = {
  cuts: '<path d="M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm0 12a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12"/>',
  look: '<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor" stroke="none"/>',
  captions: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M7 15h4M13 15h4M7 11h10"/>',
  sound: '<path d="M3 12h2m3-5v10m4-14v18m4-14v10m3-5h2"/>',
  mirror: '<path d="M12 3v18M8 7 3 12l5 5M16 7l5 5-5 5"/>',
  sfx: '<path d="M4 9v6h4l5 4V5L8 9Z"/><path d="M17 8.5a5 5 0 0 1 0 7M19.5 6a8.5 8.5 0 0 1 0 12"/>',
  broll: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m3 15 5-5 4 4 3-3 6 6"/><circle cx="15.5" cy="8.5" r="1.5"/>',
  arrange: '<rect x="2" y="6" width="13" height="12" rx="2"/><path d="m15 10 6-3v10l-6-3"/>',
  brollstyle: '<rect x="3" y="3" width="8" height="8" rx="1.5"/><circle cx="17" cy="7" r="4"/><path d="M7 14l4.5 7h-9z"/><rect x="13" y="14" width="8" height="7" rx="1.5"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
  play: '<path d="M7 5v14l12-7Z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor" stroke="none"/>',
  save: '<path d="M6 3h12v18l-6-4-6 4Z"/>',
  chev: '<path d="m9 6 6 6-6 6"/>',
  back: '<path d="m15 6-6 6 6 6"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r=".8" fill="currentColor"/><circle cx="4.5" cy="12" r=".8" fill="currentColor"/><circle cx="4.5" cy="18" r=".8" fill="currentColor"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>',
  spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  text: '<path d="M4 6h16M4 10h16M4 14h16M4 18h9"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
};
const svg = (name, size = 16) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name]}</svg>`;

const CSS = `
* { box-sizing: border-box; scrollbar-width: none; } ::-webkit-scrollbar { display: none; }
:host { display: block !important; position: relative !important; flex: 1 1 auto; min-width: 0; min-height: 0; height: 100% !important; width: 100%;
  font: 13px/1.45 var(--font-sans, -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif); letter-spacing: -0.003em; color: var(--text); -webkit-font-smoothing: antialiased;
  --r: 10px; --line: color-mix(in srgb, var(--border) 85%, transparent); --soft: color-mix(in srgb, var(--text) 5%, transparent);
  /* secondary words: never dimmer than the theme's muted text */
  --text-2: var(--text-muted); --text-1: color-mix(in srgb, var(--text) 92%, var(--bg-raised, #191d23));
  --on: var(--switch-on, var(--accent)); --picked: var(--bg-selected, color-mix(in srgb, var(--accent) 16%, transparent)); }
button, select, input { font: inherit; color: inherit; }
button { cursor: pointer; border: 0; background: none; padding: 0; }
button:focus-visible, select:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 6px; }
.wrap { position: absolute; inset: 0; display: flex; flex-direction: column; }
.scroll { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; padding: 12px 12px 28px; display: flex; flex-direction: column; gap: 12px;
  /* the column fades out just above the foot, so a line it scrolls under is never cut by a hard edge; its end (the
     padding) is where the fade is, so the last line, scrolled to, is clear of it */
  -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 18px), transparent); mask-image: linear-gradient(to bottom, #000 calc(100% - 18px), transparent); }
/* the panel's parts keep their height: the column scrolls, never squeezes (and clips) the steps */
.scroll > * { flex-shrink: 0; }

/* header: what the cut did */
.pick { position: relative; flex: 1; min-width: 0; display: flex; align-items: center; height: 32px; border-radius: 8px; background: var(--soft); border: 1px solid var(--line); }
.pick:hover { border-color: var(--border-strong, var(--border)); }
.pick span { padding-left: 10px; font-size: 12px; color: var(--text-2); white-space: nowrap; }
.pick select { appearance: none; -webkit-appearance: none; flex: 1; min-width: 0; height: 100%; border: 0; background: none; padding: 0 26px 0 6px; font-weight: 600; font-size: 13px; outline: none; cursor: pointer; text-overflow: ellipsis; }
/* the select draws no ring of its own (it fills the picker): the picker shows it, when reached by keyboard */
.pick:has(select:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
.pick svg { position: absolute; right: 9px; pointer-events: none; color: var(--text-2); transform: rotate(90deg); }
.stat { border-radius: 12px; padding: 12px 12px 12px; background: var(--bg-raised); border: 1px solid var(--line); display: grid; gap: 6px; }
.stat .big { display: flex; align-items: baseline; gap: 8px; font-variant-numeric: tabular-nums; }
/* how long the video is now, large; what it was beside it; what Auto did (its cuts, how much shorter) in the colour
   of what the AI did */
.stat .big s { color: var(--text-2); text-decoration: none; font-size: 13px; }
.stat .big b { font-size: 34px; line-height: 36px; font-weight: 500; letter-spacing: -.02em; }
.stat .meta .did { color: var(--dawn-text, var(--dawn, #f0b27a)); font-weight: 500; }
.stat .meta { display: flex; flex-wrap: wrap; align-items: center; gap: 0 6px; min-height: 24px; color: var(--text-2); font-size: 12.5px; }
/* the accent is kept for switches on, the one action and what is picked: a status is said in plain words, a green tick */
.stat .meta .ok, .foot .state.ok { color: var(--text-2); display: inline-flex; align-items: center; gap: 5px; }
.ok > svg { color: var(--ok, #4cc27a); flex: none; }
.stat .meta .warn { color: var(--warn, #e0a03a); }
.link { color: var(--text-1); text-decoration: underline; text-decoration-color: color-mix(in srgb, var(--text) 30%, transparent); text-underline-offset: 3px; min-height: 24px; display: inline-flex; align-items: center; }
.link:hover { color: var(--text); text-decoration-color: currentColor; }
/* a way somewhere else (the transcript): plain words, underlined under the pointer */
.link.read { text-decoration-color: transparent; }
.link.read:hover { text-decoration-color: currentColor; }
.spots { margin-top: 2px; display: flex; align-items: center; gap: 8px; min-height: 32px; padding: 0 10px; border-radius: 8px; text-align: left; font-size: 12.5px; font-weight: 600;
  color: var(--text); background: var(--soft); border: 1px solid var(--line); }
.spots > svg { color: var(--text-2); flex: none; }
.spots span { flex: 1; min-width: 0; }
.spots:hover { border-color: var(--border-strong, var(--border)); background: color-mix(in srgb, var(--text) 8%, transparent); }
.stat.idle { background: var(--bg-raised); }
/* a reel made like another: what it made, the clips left out */
.reel-made { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px; font-size: 14px; }
.reel-made > svg { align-self: center; color: var(--ok, #4cc27a); flex: none; }
.reel-made b { font-weight: 650; }
.reel-made span { color: var(--text-2); font-size: 13px; font-variant-numeric: tabular-nums; }
.reel-left { display: grid; gap: 4px; margin-top: 2px; font-size: 12.5px; color: var(--text-2); }
.reel-left ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
.reel-left li { display: grid; gap: 1px; min-width: 0; padding: 6px 9px; border-radius: 8px; background: var(--soft); }
.reel-left b { font-size: 12.5px; font-weight: 600; color: var(--text-1); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.reel-left small { font-size: 12px; color: var(--text-2); line-height: 1.4; }
.stat.idle p { margin: 0; color: var(--text-2); font-size: 12.5px; }
.stat.idle p b { color: var(--text); display: block; font-size: 14px; margin-bottom: 2px; }
.progress { display: grid; gap: 8px; }
/* while a cut runs the steps wait: nothing to press that would not take effect */
.steps.locked, .locked { opacity: .45; pointer-events: none; filter: saturate(.6); }
.locked-note { margin: 0 2px; font-size: 12.5px; color: var(--text-2); }
.progress .now { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 13px; }
.progress .bar { height: 4px; border-radius: 99px; background: var(--soft); overflow: hidden; }
.progress .bar i { display: block; height: 100%; background: var(--accent); border-radius: inherit; transition: width .4s ease; }
.progress small { color: var(--text-2); font-size: 12px; }
.clock { margin-left: auto; font-weight: 500; font-size: 12px; color: var(--text-2); font-variant-numeric: tabular-nums; }
.stat.fail { background: color-mix(in srgb, var(--err) 10%, var(--bg-raised)); border-color: color-mix(in srgb, var(--err) 40%, transparent); gap: 0; }
.stat.fail b { display: block; font-size: 14px; }
.stat.fail p { margin: 3px 0 10px; color: var(--text-2); font-size: 12.5px; }
.fail-actions { display: flex; gap: 6px; }
.spin { width: 13px; height: 13px; border-radius: 50%; border: 2px solid color-mix(in srgb, var(--accent) 30%, transparent); border-top-color: var(--accent); animation: spin .8s linear infinite; flex: none; }
@keyframes spin { to { transform: rotate(360deg); } }

/* the steps: one compact row each (icon, name, a line of what it does, its switch); one opened at a time */
.steps { display: flex; flex-direction: column; border: 1px solid var(--line); border-radius: 12px; overflow: hidden; background: var(--bg-raised); }
.mod + .mod { border-top: 1px solid var(--line); }
.row { width: 100%; min-height: 56px; display: flex; align-items: center; gap: 6px; padding: 0 8px 0 0; }
.row:hover { background: var(--soft); }
.disc { flex: 1; min-width: 0; align-self: stretch; display: flex; align-items: center; gap: 10px; padding: 9px 0 9px 12px; text-align: left; }
.steps button:focus-visible { outline-offset: -2px; }
.ico { width: 30px; height: 30px; border-radius: 8px; flex: none; display: grid; place-items: center; color: var(--text-2); background: var(--soft); transition: background .15s, color .15s; }
.mod[data-on] .ico { color: var(--text); background: color-mix(in srgb, var(--text) 9%, transparent); }
.row .t { flex: 1; min-width: 0; }
.row b { display: block; font-weight: 600; font-size: 13px; line-height: 18px; }
.row small { display: block; color: var(--text-2); font-size: 12px; line-height: 17px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.caret { color: var(--text-2); transition: transform .15s; flex: none; display: grid; }
.mod[data-open] .caret { transform: rotate(90deg); }
.mod[data-open] > .row { background: var(--soft); }
/* the switch: a 24px target round an 18px track */
.sw { position: relative; width: 40px; height: 28px; flex: none; border-radius: 999px; }
.sw::before, .sw-vis::before { content: ""; position: absolute; left: 4px; top: 5px; width: 32px; height: 18px; border-radius: 999px; background: color-mix(in srgb, var(--text) 22%, transparent); transition: background .15s; }
.sw::after, .sw-vis::after { content: ""; position: absolute; top: 7px; left: 6px; width: 14px; height: 14px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px #0005; transition: left .15s; }
.sw[aria-checked="true"]::before, input:checked + .sw-vis::before { background: var(--on); }
/* on is said without the colour too: the knob is at the right */
.sw[aria-checked="true"]::after, input:checked + .sw-vis::after { left: 20px; }
@media (forced-colors: active) { .sw::before, .sw-vis::before { border: 1px solid CanvasText; } }
.sw-vis { position: relative; width: 40px; height: 28px; flex: none; }
input:focus-visible + .sw-vis { outline: 2px solid var(--accent); outline-offset: -1px; border-radius: 999px; }
.vh { position: absolute; width: 1px; height: 1px; opacity: 0; margin: 0; pointer-events: none; }
.body { display: none; grid-template-columns: minmax(0, 1fr); padding: 6px 12px 14px; gap: 10px; }
.mod[data-open] .body { display: grid; }
.mod:not([data-on]) .body .needs-on { opacity: .5; }
.mod:not([data-on]) .body .needs-on:hover { opacity: .85; }
.label { font-size: 11px; letter-spacing: .06em; text-transform: uppercase; color: var(--text-2); font-weight: 600; display: flex; align-items: center; justify-content: space-between; margin-top: 2px; }
.label span { text-transform: none; letter-spacing: 0; font-weight: 500; font-size: 12px; }
/* the one segmented control (pace, music, how much B-roll): the picked part in the accent */
.seg { display: flex; gap: 2px; background: var(--soft); border-radius: 9px; padding: 2px; border: 1px solid var(--line); }
.seg button { flex: 1; min-width: 0; height: 28px; border-radius: 7px; font-size: 12.5px; color: var(--text-2); white-space: nowrap; transition: background .12s, color .12s; }
.seg button:hover { color: var(--text); background: var(--soft); }
.seg button[aria-pressed="true"] { background: var(--picked); color: var(--accent); font-weight: 600; box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 55%, transparent); }
/* an option with a switch (remove repeated takes) */
.opt { display: flex; align-items: center; gap: 10px; min-height: 44px; cursor: pointer; }
.opt > span:first-of-type { flex: 1; min-width: 0; }
.opt b { display: block; font-weight: 500; font-size: 13px; }
.opt small { display: block; color: var(--text-2); font-size: 12px; }
/* the way into the review */
.drill { display: flex; align-items: center; gap: 10px; min-height: 48px; padding: 7px 8px 7px 10px; border-radius: 9px; text-align: left; background: var(--soft); border: 1px solid var(--line); }
.drill:hover { border-color: var(--border-strong, var(--border)); background: color-mix(in srgb, var(--text) 8%, transparent); }
.drill > svg:first-child { color: var(--text-2); flex: none; }
.drill span { flex: 1; min-width: 0; }
.drill b { display: block; font-weight: 600; font-size: 13px; }
.drill small { display: block; color: var(--text-2); font-size: 12px; }
.drill .chev { color: var(--text-2); flex: none; }
.hint { color: var(--text-2); font-size: 12.5px; margin: 0; }
.mpick { border-radius: 12px; padding: 12px; background: var(--bg-raised); border: 1px solid var(--line); display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
.mpick > b { font-size: 13px; font-weight: 600; }
.mrow { display: flex; align-items: center; gap: 8px; min-height: 36px; }
.mrow .mplay { width: 28px; height: 28px; flex: none; border-radius: 50%; display: grid; place-items: center; background: var(--soft); border: 1px solid var(--line); color: var(--text); cursor: pointer; padding: 0; }
.mrow .mplay:hover { border-color: var(--accent); color: var(--accent); }
.mrow > span { flex: 1; min-width: 0; }
.mrow > span b { display: block; font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mrow > span small { display: block; color: var(--text-2); font-size: 12px; line-height: 1.35; }
.mrow .quiet-btn { flex: none; }
.mrow .quiet-btn[aria-pressed="true"] { color: var(--accent); font-weight: 600; }
.hint.reading { display: flex; align-items: center; gap: 7px; margin: 0 0 8px; }
.bstyles { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.bstyle { display: grid; gap: 5px; padding: 0; border: 0; background: none; color: var(--text); cursor: pointer; text-align: left; font: inherit; }
.bstyle img { display: block; width: 100%; aspect-ratio: 16 / 9; object-fit: cover; border-radius: 7px; box-shadow: 0 0 0 1px color-mix(in srgb, var(--text) 10%, transparent); transition: box-shadow .12s; }
.bstyle:hover img { box-shadow: 0 0 0 1px color-mix(in srgb, var(--text) 28%, transparent); }
.bstyle[aria-pressed="true"] img { box-shadow: 0 0 0 2px var(--accent); }
.bstyle:focus-visible { outline: none; }
.bstyle:focus-visible img { box-shadow: 0 0 0 2px var(--accent); }
.bstyle span { font-size: 12px; font-weight: 600; line-height: 1.2; }
.bstyle[aria-pressed="true"] span { color: var(--accent); }
.bstyle:disabled { cursor: progress; opacity: .7; }
/* the style under the pointer, bigger and playing: its sample, beside the panel */
.bpreview { position: fixed; z-index: 50; width: 420px; padding: 10px; border-radius: 12px; background: var(--bg-raised, var(--bg)); border: 1px solid var(--border);
  box-shadow: 0 24px 60px rgb(0 0 0 / 35%); pointer-events: none; opacity: 0; transform: translateY(4px); transition: opacity .12s, transform .12s; }
.bpreview[data-on] { opacity: 1; transform: none; }
.bpreview video { display: block; width: 100%; aspect-ratio: 16 / 9; border-radius: 8px; background: #000; object-fit: cover; }
.bpreview b { display: block; margin: 10px 2px 2px; font-size: 13.5px; }
.bpreview small { display: block; margin: 0 2px 2px; color: var(--text-2); font-size: 12px; }
/* Your own: the tile that makes one, a made one drawn from its colours, and the small form */
.bnew { display: grid; place-items: center; width: 100%; aspect-ratio: 16 / 9; border-radius: 7px; border: 1.5px dashed color-mix(in srgb, var(--text) 25%, transparent);
  color: var(--text-2); font-size: 20px; }
.bstyle:hover .bnew { border-color: var(--accent); color: var(--accent); }
.bswatch { position: relative; display: grid; place-items: center; width: 100%; aspect-ratio: 16 / 9; border-radius: 7px; overflow: hidden;
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--text) 10%, transparent); }
.bstyle[aria-pressed="true"] .bswatch { box-shadow: 0 0 0 2px var(--accent); }
.bswatch i { font-style: normal; font-weight: 800; font-size: 13px; padding: 2px 6px; line-height: 1.2; }
.bpreview .bswatch { aspect-ratio: 16 / 9; border-radius: 8px; }
.bpreview .bswatch i { font-size: 34px; padding: 6px 16px; }
.bcustom { display: grid; gap: 8px; padding: 12px; border-radius: 10px; background: color-mix(in srgb, var(--text) 4%, transparent); }
.bcustom textarea, .bcustom input[type=url] { width: 100%; box-sizing: border-box; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--text);
  font: inherit; font-size: 12.5px; padding: 8px 10px; resize: none; }
.bcustom textarea { min-height: 54px; }
.bcustom .row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.bcustom .img { font-size: 12px; color: var(--text-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 150px; }

/* the review: opened in place of the steps, back to them at the top */
.review { padding: 0 0 8px; }
.rv-head { display: flex; align-items: center; gap: 8px; min-height: 48px; padding: 0 12px 0 4px; border-bottom: 1px solid var(--line); }
.back { display: inline-flex; align-items: center; gap: 2px; height: 32px; padding: 0 10px 0 4px; border-radius: 8px; font-weight: 600; font-size: 13px; color: var(--text); }
.back:hover { background: var(--soft); }
.rv-head .count { margin-left: auto; color: var(--text-2); font-size: 12.5px; font-variant-numeric: tabular-nums; }
.rv-top { display: grid; gap: 10px; padding: 12px 12px 6px; }
.map { position: relative; height: 24px; border-radius: 6px; background: color-mix(in srgb, var(--text) 12%, var(--soft)); overflow: hidden; }
.map i { position: absolute; top: 0; bottom: 0; min-width: 2px; background: var(--err); opacity: .85; cursor: pointer; }
.map i.kept { background: var(--text-2); opacity: .55; }
.map i:hover { opacity: 1; box-shadow: 0 0 0 1px #fff8; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.chips button { height: 28px; padding: 0 11px; border-radius: 99px; font-size: 12.5px; color: var(--text-2); border: 1px solid var(--line); display: inline-flex; align-items: center; gap: 5px; }
.chips button:hover { color: var(--text); border-color: var(--border-strong, var(--border)); }
.chips button[aria-pressed="true"] { color: var(--accent); font-weight: 600; background: var(--picked); border-color: color-mix(in srgb, var(--accent) 55%, transparent); }
.cutlist { display: flex; flex-direction: column; padding: 0 6px; }
.stat .next { display: flex; align-items: center; gap: 10px; margin-top: 12px; }
.stat .next .go { flex: 1; justify-content: center; }
.stat .next .skip { color: var(--text-2); font-size: 12.5px; }
.cutlist .fold { margin: 6px 6px 10px; height: 32px; border-radius: 8px; border: 1px dashed var(--line); color: var(--text-2); font-size: 12.5px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
.cutlist .fold:hover { color: var(--text); border-color: var(--border-strong, var(--border)); }
.cut { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 8px; padding: 2px 4px 2px 0; border-radius: 8px; }
.cut + .cut { border-top: 1px solid var(--line); }
.cut:hover { background: var(--soft); }
.seek { display: grid; gap: 3px; min-width: 0; padding: 8px 4px 8px 8px; text-align: left; border-radius: 8px; }
.seek .when { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text-2); font-variant-numeric: tabular-nums; }
.seek .when svg { color: var(--text-2); }
.cut:hover .seek .when, .cut:hover .seek .when svg { color: var(--text); }
.seek .words { font-size: 13px; line-height: 1.4; color: var(--text-1); overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow-wrap: anywhere;
  text-decoration: line-through; text-decoration-color: var(--err); text-decoration-thickness: 1.5px; }
.seek .words.silence { text-decoration: none; color: var(--text-2); }
.cut[data-back] .words { text-decoration: none; color: var(--text); }
.cut[data-back] { box-shadow: inset 2px 0 0 var(--accent); }
.tag { flex: none; font-size: 11px; line-height: 16px; font-weight: 650; letter-spacing: .04em; text-transform: uppercase; padding: 0 6px; border-radius: 99px;
  background: color-mix(in srgb, var(--err) 20%, transparent); color: color-mix(in srgb, var(--err) 45%, var(--text)); }
.tag.pause { background: color-mix(in srgb, var(--text) 12%, transparent); color: var(--text-1); }
.tag.retake { background: color-mix(in srgb, var(--warn, #e0a03a) 22%, transparent); color: color-mix(in srgb, var(--warn, #e0a03a) 45%, var(--text)); }
.tag.kept { background: var(--picked); color: var(--accent); }
.restore { height: 28px; padding: 0 10px; border-radius: 7px; font-size: 12.5px; font-weight: 600; color: var(--text); display: inline-flex; align-items: center; gap: 5px; white-space: nowrap;
  border: 1px solid var(--border-strong, var(--line)); background: var(--bg-raised); }
.restore:hover { color: var(--text); border-color: color-mix(in srgb, var(--text) 35%, transparent); background: var(--soft); }
.cut[data-back] .restore { color: var(--text-2); font-weight: 500; }
.drills { display: grid; gap: 6px; }
.stat .meta .read { margin-left: auto; gap: 2px; }

/* the transcript: every word, the cuts crossed out in it (a click puts one back, or cuts it again) */
/* its head (back, the search) stays at the top of the column while it is read */
.steps.tx { overflow: visible; padding: 0 0 12px; }
.tx-head { position: sticky; top: -12px; z-index: 2; background: var(--bg-raised); border-radius: 12px 12px 0 0; border-bottom: 1px solid var(--line); }
.tx-head .rv-head { border-bottom: 0; }
.find { position: relative; display: flex; align-items: center; margin: 0 10px 10px; height: 32px; border-radius: 8px; background: var(--soft); border: 1px solid var(--line); }
.find:focus-within { border-color: color-mix(in srgb, var(--text) 35%, transparent); }
.find > svg { position: absolute; left: 9px; color: var(--text-2); pointer-events: none; }
.find input { flex: 1; min-width: 0; height: 100%; border: 0; background: none; outline: none; padding: 0 4px 0 30px; font-size: 13px; }
.find input::placeholder { color: var(--text-2); }
.find input::-webkit-search-cancel-button { -webkit-appearance: none; display: none; }
.find input:disabled { cursor: default; }
.find output { flex: none; padding: 0 2px 0 4px; font-size: 12px; color: var(--text-2); font-variant-numeric: tabular-nums; white-space: nowrap; }
.find .clear { flex: none; width: 24px; height: 24px; margin-right: 4px; border-radius: 6px; display: grid; place-items: center; color: var(--text-2); }
.find .clear:hover { color: var(--text); background: var(--soft); }
.find .clear[hidden] { display: none; }
.tx .rv-top { padding-top: 10px; }
/* each paragraph after its time in the film, in a narrow gutter */
.tx-body { padding: 4px 12px 0 6px; }
.tx-body .para { display: grid; grid-template-columns: auto minmax(0, 1fr); column-gap: 8px; margin: 0 0 14px; }
.tx-body .para:last-child { margin-bottom: 0; }
.tx-time { width: var(--gw, 4ch); padding: 0 2px; border-radius: 4px; align-self: start; text-align: right; font-size: 12px; line-height: 22.4px; color: var(--text-2); font-variant-numeric: tabular-nums; }
.tx-time:hover { color: var(--text); text-decoration: underline; text-underline-offset: 3px; }
.tx-body p { margin: 0; font-size: 14px; line-height: 1.6; color: var(--text-1); overflow-wrap: break-word; }
.tx-body .w { cursor: pointer; border-radius: 3px; }
.tx-body .w:hover { background: color-mix(in srgb, var(--text) 10%, transparent); color: var(--text); }
.tx-body .w.at { background: color-mix(in srgb, var(--accent) 24%, transparent); color: var(--text); }
.tx-body .x { cursor: pointer; border-radius: 4px; padding: 1px 2px; -webkit-box-decoration-break: clone; box-decoration-break: clone;
  color: color-mix(in srgb, var(--err) 38%, var(--text-muted)); background: color-mix(in srgb, var(--err) 10%, transparent);
  text-decoration: line-through; text-decoration-color: color-mix(in srgb, var(--err) 80%, transparent); text-decoration-thickness: 1.5px; }
.tx-body .x:hover { background: color-mix(in srgb, var(--err) 20%, transparent); color: var(--text); }
.tx-body .x.putback { color: var(--text); background: none; text-decoration: underline; text-decoration-color: var(--accent); text-decoration-thickness: 2px; text-underline-offset: 4px; }
.tx-body .x.putback:hover { background: var(--picked); }
.tx-body .x:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.tx-body .x.gap { display: inline-block; white-space: nowrap; text-decoration: none; font-size: 12px; line-height: 18px; padding: 0 7px; border-radius: 99px; vertical-align: 1px;
  font-variant-numeric: tabular-nums; border: 1px solid color-mix(in srgb, var(--err) 35%, transparent); }
.tx-body .x.gap.putback { color: var(--accent); background: var(--picked); border-color: color-mix(in srgb, var(--accent) 55%, transparent); }
/* the search's matches: every one lit, the one gone to in the accent (it is the one picked) */
.tx-body .hit { background: color-mix(in srgb, var(--text) 20%, transparent); color: var(--text); border-radius: 3px; box-shadow: 0 0 0 1px color-mix(in srgb, var(--text) 20%, transparent); }
.tx-body .x.hit { background: color-mix(in srgb, var(--text) 20%, transparent); }
.tx-body .hit.now { background: color-mix(in srgb, var(--accent) 34%, transparent); box-shadow: 0 0 0 1px var(--accent); color: var(--text); }
.tx-body .mk { display: inline-block; font-size: 12px; line-height: 16px; padding: 0 6px; margin-right: 4px; border-radius: 99px; vertical-align: 1px; text-decoration: none;
  background: color-mix(in srgb, var(--warn, #e0a03a) 22%, transparent); color: color-mix(in srgb, var(--warn, #e0a03a) 50%, var(--text)); }
.tx-body .x.putback .mk { background: var(--picked); color: var(--accent); }
.tx-wait { padding: 28px 14px; text-align: center; color: var(--text-2); font-size: 12.5px; }
.tx-wait .quiet-btn { margin-top: 10px; }

/* looks: the person's own frame through each */
.looks { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.look { position: relative; border-radius: 9px; overflow: hidden; aspect-ratio: 16 / 10; background: var(--soft); text-align: left; box-shadow: 0 0 0 1px var(--line); transition: box-shadow .12s, transform .12s; }
.look:hover { transform: translateY(-1px); box-shadow: 0 0 0 1px var(--border-strong, var(--border)), 0 6px 16px #0006; }
.look[aria-pressed="true"] { box-shadow: 0 0 0 2px var(--accent), 0 6px 16px #0006; }
.look img, .look video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
.look video { opacity: 0; transition: opacity .2s; }
.look video.on { opacity: 1; }
.look span { position: absolute; left: 0; right: 0; bottom: 0; padding: 14px 8px 6px; font-size: 12px; font-weight: 600; color: #fff; background: linear-gradient(transparent, #000b); text-shadow: 0 1px 2px #000a; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.look .tick { position: absolute; top: 6px; right: 6px; width: 18px; height: 18px; border-radius: 50%; background: var(--accent); color: var(--on-accent, #fff); display: none; place-items: center; }
.look[aria-pressed="true"] .tick { display: grid; }
/* a look being put on that takes a moment (not fitted to the take yet): said on its tile, after a beat so an instant one shows nothing */
.look[data-pending]::before { content: ''; position: absolute; z-index: 1; top: 6px; left: 6px; width: 14px; height: 14px; border-radius: 50%; border: 2px solid #fff5; border-top-color: #fff; opacity: 0; animation: look-wait 0s .25s forwards, spin .8s linear infinite; }
@keyframes look-wait { to { opacity: 1; } }
/* the look picked, being applied: a ring turning on its tile until the timeline has it */
.shimmer { position: absolute; inset: 0; background: linear-gradient(100deg, transparent 30%, color-mix(in srgb, var(--text) 7%, transparent) 50%, transparent 70%); background-size: 200% 100%; animation: shimmer 1.2s linear infinite; }
@keyframes shimmer { from { background-position: 150% 0; } to { background-position: -50% 0; } }
.strength { display: flex; align-items: center; gap: 10px; min-height: 28px; font-size: 12.5px; color: var(--text-2); }
.strength input { flex: 1; min-width: 0; accent-color: var(--accent); height: 24px; }
.strength output { min-width: 38px; text-align: right; color: var(--text); font-variant-numeric: tabular-nums; }

/* captions: each style over the person's frame */
.caps { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
.cap { position: relative; aspect-ratio: 9 / 12; border-radius: 8px; overflow: hidden; background: #222 center / cover; box-shadow: 0 0 0 1px var(--line); display: flex; flex-direction: column; justify-content: flex-end; }
.cap[aria-pressed="true"] { box-shadow: 0 0 0 2px var(--accent); }
.cap::before { content: ""; position: absolute; inset: 0; background: linear-gradient(transparent 40%, #000a); }
.cap q { position: relative; quotes: none; margin: 0 4px 8px; text-align: center; color: #fff; line-height: 1.15; }
.cap q.quiet { font-size: 12px; font-weight: 600; text-shadow: 0 1px 3px #000; }
.cap q.bold { font-size: 13px; font-weight: 850; text-transform: uppercase; letter-spacing: -.01em; text-shadow: 0 2px 0 #000, 0 0 6px #000; }
.cap q.bold em { font-style: normal; color: #ffd23f; }
.cap q.boxed { font-size: 12px; font-weight: 600; background: #000c; padding: 2px 4px; border-radius: 3px; align-self: center; }
.cap span { position: relative; font-size: 12px; padding: 0 0 6px; text-align: center; color: #fff; font-weight: 600; }

/* B-roll */
.ask { display: flex; align-items: center; justify-content: center; gap: 6px; height: 34px; border-radius: 8px; font-weight: 600; font-size: 13px; background: var(--soft); border: 1px solid var(--line); }
.ask:hover { border-color: var(--border-strong, var(--border)); }

/* the foot: what happens next (beside the column, never over it) */
.foot { flex: none; padding: 10px 12px 12px; border-top: 1px solid var(--line); background: var(--bg-panel, var(--bg-raised)); display: flex; align-items: center; gap: 8px; }
.foot .state { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; font-size: 12.5px; color: var(--text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.foot .state.err { color: var(--err); white-space: normal; }
.go { height: 34px; padding: 0 14px; border-radius: 9px; background: var(--accent); color: var(--on-accent, #fff); font-weight: 650; font-size: 13px; display: inline-flex; align-items: center; gap: 6px; box-shadow: 0 1px 0 #fff3 inset, 0 4px 14px color-mix(in srgb, var(--accent) 35%, transparent); }
.go.wide { flex: 1; justify-content: center; }
.go:hover { filter: brightness(1.07); }
.go:disabled { opacity: .5; cursor: default; box-shadow: none; }
.quiet-btn { height: 32px; padding: 0 11px; border-radius: 8px; font-size: 12.5px; color: var(--text-1); display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--line); }
.quiet-btn:hover { color: var(--text); border-color: var(--border-strong, var(--border)); }
.empty { text-align: center; padding: 28px 14px; color: var(--text-2); border: 1px dashed var(--line); border-radius: 12px; }
.empty b { display: block; color: var(--text); font-size: 14px; margin-bottom: 4px; }
.clip-pick { display: flex; flex: none; }
`;

export default class PromptcutModules extends HTMLElement {
  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    this.recipes = {};
    this.lookNames = { ...FALLBACK_LOOKS };
    this.lookOrder = Object.keys(FALLBACK_LOOKS);
    this.state = {
      draft: null, applied: false, report: null, clipId: null, clipAt: 0, clips: [], problem: null, error: null,
      busy: false, requestId: null, operation: null, reel: null, launchMade: false, steps: {}, recipe: read(PICKED) || 'x-edit', edited: false, loaded: false,
      opened: readSession(OPENED) || null, filter: 'all', sort: 'time', showShort: false, skipped: [], review: false, transcript: false, txAt: null, spots: [], arrange: null,
      /* the transcript's search: what is typed, and the match gone to (-1: none yet) */
      txQuery: '', txHit: -1,
      stills: null, stillsKey: null, stillsError: false,
    };
    this.version = 0;
    this.pending = false;
    this.clipUrls = new Map();
    /* the transcript's words ({ key, list, error }), read when it opens; its drawn paragraphs kept until something changes */
    this.words = null;
    this.txMemo = null;
    this.root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.state.review) { e.stopPropagation(); this.closeReview(true); }
      else if (e.key === 'Escape' && this.state.transcript) { e.stopPropagation(); this.closeTranscript(true); }
      /* ⌘F in the transcript: its own search */
      else if (e.key === 'f' && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && this.state.transcript) {
        const find = this.root.querySelector('[data-tx-search]');
        if (find && !find.disabled) { e.preventDefault(); e.stopPropagation(); find.focus(); find.select(); }
      }
    });
  }

  static get observedAttributes() { return ['project-id']; }
  attributeChangedCallback(name, before, after) {
    if (name === 'project-id' && before && after && before !== after && this.isConnected) { this.disconnectedCallback(); this.connectedCallback(); }
  }

  connectedCallback() {
    /* another project: its own path and review order, not the last one's */
    if (this.projectId && this.projectId !== this.getAttribute('project-id')) Object.assign(this.state, { skipped: [], sort: 'time', showShort: false, music: null, musicBusy: null, musicFetch: 0, musicError: null });
    this.projectId = this.getAttribute('project-id');
    this.api = pluginApi(ID, { project: this.projectId });
    /* the film's markers (its B-roll spots among them) are the film plugin's */
    this.film = pluginApi('film', { project: this.projectId });
    this.stopEvents = this.api.events(this.projectId, (event) => this.onEvent(event));
    /* the project changed (a clip dropped in, files listed): read again, unless a run is ours to wait for */
    this.stopProject = project(this.projectId).subscribe(() => {
      clearTimeout(this.reread);
      this.reread = setTimeout(() => { if (!this.state.busy) void this.load(); }, 900);
    });
    /* the timeline's length changed (a hand edit): the header's length drawn again */
    this.onLength = (e) => {
      const d = e.detail;
      if (d?.projectId !== this.projectId || d.totalMs === this.lengthSeen) return;
      this.lengthSeen = d.totalMs;
      if (this.state.applied && this.state.report && !this.state.busy) this.draw();
    };
    window.addEventListener('promptcut:playhead', this.onLength);
    this.draw();
    void this.start();
  }

  disconnectedCallback() {
    window.removeEventListener('promptcut:playhead', this.onLength);
    this.stopListening();
    this.syncReading();
    clearInterval(this.ticker); clearTimeout(this.previewTimer); clearInterval(this.arrangePoll); this.arrangePoll = null;
    this.loadGen = (this.loadGen ?? 0) + 1;
    this.stopEvents?.(); this.stopProject?.(); clearTimeout(this.timer); clearTimeout(this.reread);
    for (const url of this.clipUrls.values()) if (typeof url === 'string') URL.revokeObjectURL(url);
    this.clipUrls.clear();
  }

  async start() {
    try {
      const got = await this.api.get('recipes');
      this.recipes = got?.recipes && typeof got.recipes === 'object' ? got.recipes : {};
      if (got?.lookNames && typeof got.lookNames === 'object') this.lookNames = { ...got.lookNames };
      if (Array.isArray(got?.looks)) this.lookOrder = got.looks.filter((id) => typeof id === 'string');
    } catch { this.recipes = {}; }
    await this.load();
  }

  allRecipes() { return { ...this.recipes, ...ownRecipes() }; }
  recipeModules(id) { const r = this.allRecipes()[id]; return r && isModules(r.modules) ? clone({ sound: DEFAULT_SOUND, ...r.modules }) : null; }

  async load() {
    const s = this.state;
    /* only the latest read counts, and none once the panel is gone */
    const gen = this.loadGen = (this.loadGen ?? 0) + 1;
    const stale = () => !this.isConnected || gen !== this.loadGen;
    try {
      const q = s.clipId ? `?clipId=${encodeURIComponent(s.clipId)}` : '';
      const got = await this.api.get(`projects/${encodeURIComponent(this.projectId)}/modules${q}`);
      if (stale()) return;
      /* the question whether to replace the person's own changes stays until they answer it */
      const asking = s.error && !s.busy && /changed this cut on the timeline/i.test(s.error) ? s.error : null;
      Object.assign(s, { loaded: true, error: asking, problem: got.problem ?? null, clips: Array.isArray(got.clips) ? got.clips : s.clips });
      if (got.running?.requestId) {
        this.follow(got.running.requestId, num(got.running.startedAt, Date.now()), got.running.operation);
        /* opened mid-run: where it has got to */
        if (got.running.steps && typeof got.running.steps === 'object') {
          for (const [step, e] of Object.entries(got.running.steps)) s.steps[step] = { status: String(e?.status ?? ''), message: e?.message, reason: e?.reason };
        }
      } else if (s.busy) s.busy = false;
      /* stopped by the person: picked up from here when they like */
      s.stopped = got.lastRun?.status === 'stopped' && !got.running;
      /* a launch film cuts the talk first: one that failed later is said even with the cut applied */
      if (got.lastRun?.status === 'failed' && (!got.applied || got.lastRun.operation === 'launch') && (got.lastRun.requestId === s.requestId || !s.requestId)) {
        s.operation = got.lastRun.operation ?? s.operation;
        s.error = String(got.lastRun.error ?? FAILED[s.operation] ?? 'The cut did not finish.');
      }
      s.launchMade = got.lastRun?.operation === 'launch' && got.lastRun.status === 'done';
      /* made from a reel (the home page's "Make it like a reel you love"): what it made, shown until Auto Cut cuts a clip */
      const reel = await this.api.get(`projects/${encodeURIComponent(this.projectId)}/reel`).catch(() => null);
      if (stale()) return;
      s.reel = reel && typeof reel === 'object' && !reel.none ? reel : null;
      /* made like a video with music under its voice: tracks like it to pick from (music-pick.mjs) */
      const music = await this.api.get(`projects/${encodeURIComponent(this.projectId)}/music-choices`).catch(() => null);
      if (stale()) return;
      s.music = music && typeof music === 'object' && !music.none && Array.isArray(music.choices) ? music : null;
      if (got.problem) {
        s.applied = false; s.report = null;
        if (!s.draft) s.draft = this.recipeModules(s.recipe);
        /* a reel's mirror is its own: on when its face shots are flipped */
        if (s.reel && s.draft) s.draft = { ...s.draft, mirror: { ...s.draft.mirror, on: Boolean(s.reel.input?.mirror) } };
      } else {
        s.clipId = got.clipId ?? s.clipId;
        s.applied = Boolean(got.applied);
        s.report = got.report && typeof got.report === 'object' ? got.report : null;
        /* the modules the film has now: what a change is told against */
        this.filmModules = got.applied && isModules(got.modules) ? clone(got.modules) : null;
        /* the film's modules, unless the person has unsent changes */
        if (!s.edited || !s.draft) s.draft = got.applied && isModules(got.modules) ? clone(got.modules) : (this.recipeModules(s.recipe) ?? (isModules(got.modules) ? clone(got.modules) : null));
      }
      /* the film's clips as they are now (one added, one moved), and the picked one if it is still there */
      if (!s.problem) {
        const listed = await this.api.get(`projects/${encodeURIComponent(this.projectId)}/clips`).catch(() => null);
        if (stale()) return;
        if (Array.isArray(listed?.clips)) s.clips = listed.clips;
      }
      if (s.clipId && s.clips.length && !s.clips.some((c) => c.id === s.clipId)) s.clipId = null;
      s.clipAt = num(s.clips.find((c) => c.id === s.clipId)?.at ?? s.clips[0]?.at, 0);
    } catch (error) {
      if (stale()) return;
      s.loaded = true;
      s.error = String(error?.message ?? error);
      if (!s.draft) s.draft = this.recipeModules(s.recipe);
    }
    this.draw();
    void this.loadStills();
    void this.loadSpots();
    void this.loadBrollStyle();
    /* the transcript open: its words for this clip (read again once a run has ended) */
    if (s.transcript && s.applied && s.report) { const force = this.wordsStale; this.wordsStale = false; void this.loadWords(force); }
  }

  /* B-roll style: the look of the B-roll Promptcut makes when asked in the chat (the project's style, picked once, kept
     for it; changing it restyles what is made already). The person's own clips go where they ask the chat to put them */
  brollStyleBody() {
    const styles = Array.isArray(this.state.brollStyles) ? this.state.brollStyles : [];
    const picked = this.state.brollStyle ?? 'notebook';
    const busy = this.state.brollStyleBusy || this.state.customBusy;
    const tiles = styles.map((s) => `<button type="button" class="bstyle" data-broll-style="${esc(s.id)}" aria-pressed="${s.id === picked}" aria-label="${esc(`${s.name}: ${s.about ?? ''}`)}" ${busy ? 'disabled' : ''}>
        ${s.custom ? swatch(s.custom) : `<img src="/api/plugins/${ID}/templates/broll-style-${esc(s.id)}.jpg" alt="" draggable="false">`}<span>${esc(s.name)}</span></button>`).join('');
    const own = styles.length ? `<button type="button" class="bstyle" data-custom-open aria-expanded="${Boolean(this.state.customOpen)}" ${busy ? 'disabled' : ''}>
        <span class="bnew" aria-hidden="true">+</span><span>${styles.some((s) => s.custom) ? 'Make another' : 'Your own'}</span></button>` : '';
    const c = this.state.customDraft ?? {};
    const form = this.state.customOpen ? `<form class="bcustom" data-custom-form>
        <textarea data-custom-words placeholder="Describe the look: 'clean white, blue accents, rounded', 'like a comic book'…" ${busy ? 'disabled' : ''}>${esc(c.prompt ?? '')}</textarea>
        <input type="url" data-custom-link placeholder="or an example video link (YouTube, Instagram, TikTok)" value="${esc(c.link ?? '')}" ${busy ? 'disabled' : ''}>
        <div class="row">
          <button type="button" class="quiet-btn" data-custom-image ${busy ? 'disabled' : ''}>${c.imageName ? 'Change image' : 'Add an image'}</button>
          ${c.imageName ? `<span class="img">${esc(c.imageName)}</span>` : ''}
          <input type="file" accept="image/*" data-custom-file hidden>
        </div>
        <div class="row">
          <button type="submit" class="go" ${busy ? 'disabled' : ''}>${this.state.customBusy ? 'Making your style…' : 'Make my style'}</button>
          <button type="button" class="quiet-btn" data-custom-cancel ${busy ? 'disabled' : ''}>Cancel</button>
        </div>
        ${this.state.customBusy ? '<p class="hint">Looking at your example and picking colors, type and shapes. Under a minute.</p>' : ''}
      </form>` : '';
    return tiles ? `<div class="bstyles" role="group" aria-label="B-roll style">${tiles}${own}</div>${form}
      <p class="hint">The look of the B-roll the chat makes for you: stats, lists, titles, screenshots.</p>` : '<p class="hint">Loading the styles…</p>';
  }

  /* the style under the pointer (or the keyboard), bigger and playing its sample, beside the panel; none: hidden */
  showStyle(tile) {
    let pop = this.root.querySelector('.bpreview');
    if (!tile) {
      if (pop) { pop.toggleAttribute('data-on', false); pop.querySelector('video')?.pause(); }
      return;
    }
    const style = this.state.brollStyles?.find((s) => s.id === tile.dataset.brollStyle);
    if (!style) return;
    if (!pop) {
      pop = document.createElement('div');
      pop.className = 'bpreview';
      pop.setAttribute('aria-hidden', 'true');
      pop.innerHTML = '<video muted loop playsinline preload="auto"></video><b></b><small></small>';
      this.root.appendChild(pop);
    }
    /* a style of the person's own: drawn from its colours; the five: their sample playing */
    const video = pop.querySelector('video');
    let drawn = pop.querySelector('.bswatch');
    if (style.custom) {
      video.pause(); video.hidden = true;
      if (drawn) drawn.remove();
      pop.insertAdjacentHTML('afterbegin', swatch(style.custom, 'Your style'));
    } else {
      if (drawn) drawn.remove();
      video.hidden = false;
      const src = `/api/plugins/${ID}/templates/broll-style-${style.id}.mp4`;
      if (video.getAttribute('src') !== src) { video.setAttribute('src', src); video.currentTime = 0; }
      void video.play().catch(() => {});
    }
    pop.querySelector('b').textContent = style.name;
    pop.querySelector('small').textContent = style.about ?? '';
    const r = tile.getBoundingClientRect();
    const panel = this.getBoundingClientRect();
    const left = Math.min(window.innerWidth - 432, Math.max(panel.right + 12, 12));
    const top = Math.max(12, Math.min(window.innerHeight - 300, r.top - 60));
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    pop.toggleAttribute('data-on', true);
  }

  /* Your own: the person's words, link or picture to a style of their own (the picture brought into the project first) */
  async makeCustomStyle() {
    const s = this.state, d = s.customDraft ?? {};
    if (s.customBusy) return;
    if (!d.prompt?.trim() && !d.link?.trim() && !d.image) { toast('Describe the look, or add an example video link or an image.', { error: true }); return; }
    s.customBusy = true; this.draw();
    try {
      let image;
      if (d.image) {
        const name = `assets/style/${Date.now().toString(36)}-${d.image.name.replace(/[^\w.-]+/g, '-')}`.slice(0, 120);
        const res = await fetch(`/api/projects/${encodeURIComponent(this.projectId)}/files?path=${encodeURIComponent(name)}`, { method: 'PUT', body: d.image });
        if (!res.ok) throw new Error('the image could not be brought in');
        image = (await res.json().catch(() => ({})))?.path ?? name;
      }
      const got = await this.api.post(`projects/${encodeURIComponent(this.projectId)}/broll-style/custom`, {
        ...(d.prompt?.trim() ? { prompt: d.prompt.trim() } : {}), ...(d.link?.trim() ? { link: d.link.trim() } : {}), ...(image ? { image } : {}),
      });
      s.customOpen = false; s.customDraft = {};
      await this.loadBrollStyle();
      s.brollStyle = 'custom';
      toast(`Your style "${got?.custom?.name ?? 'Your own'}" is on your B-roll`);
    } catch (error) {
      toast(`Couldn't make your style: ${error?.message ?? error}`, { error: true });
    } finally { s.customBusy = false; this.draw(); }
  }

  async loadBrollStyle() {
    const got = await this.api.get(`projects/${encodeURIComponent(this.projectId)}/broll-style`).catch(() => null);
    if (!this.isConnected || !got) return;
    const changed = got.style !== this.state.brollStyle || !this.state.brollStyles;
    this.state.brollStyle = got.style;
    this.state.brollStyles = got.styles;
    if (changed) this.draw();
  }

  async pickBrollStyle(id) {
    const s = this.state;
    if (s.brollStyleBusy || id === s.brollStyle) return;
    const was = s.brollStyle;
    s.brollStyle = id; s.brollStyleBusy = true; this.draw();
    try {
      await this.api.put(`projects/${encodeURIComponent(this.projectId)}/broll-style`, { style: id });
      toast(`B-roll style: ${s.brollStyles?.find((x) => x.id === id)?.name ?? id}`);
    } catch (error) {
      s.brollStyle = was;
      toast(`Couldn't change the B-roll style: ${error?.message ?? error}`, { error: true });
    } finally { s.brollStyleBusy = false; this.draw(); }
  }

  /* the B-roll spots marked on the timeline (film markers with a `spot`), to be made or dismissed there */
  async loadSpots() {
    const gen = this.loadGen;
    try {
      const got = await this.film.get(`projects/${encodeURIComponent(this.projectId)}/markers`);
      if (!this.isConnected || gen !== this.loadGen) return;
      const spots = (Array.isArray(got?.markers) ? got.markers : [])
        .filter((mk) => mk && typeof mk === 'object' && mk.spot && Number.isFinite(Number(mk.t)))
        .sort((a, b) => num(a.t) - num(b.t));
      const key = (list) => list.map((mk) => `${mk.id}@${mk.t}`).join();
      const changed = key(spots) !== key(this.state.spots);
      this.state.spots = spots;
      if (changed) this.draw();
    } catch { /* no markers read: no spots said */ }
  }

  /* the review of every cut, opened in place of the steps; back to them (and to the Cuts step) */
  openReview() {
    Object.assign(this.state, { review: true, transcript: false, opened: 'cuts' });
    writeSession(OPENED, 'cuts');
    this.toTop = true;
    this.draw();
    this.root.querySelector('[data-review-back]')?.focus({ preventScroll: true });
  }
  closeReview(keyboard = false) {
    this.state.review = false;
    this.draw();
    const drill = this.root.querySelector('.drill');
    drill?.scrollIntoView({ block: 'nearest' });
    if (keyboard) drill?.focus({ preventScroll: true });
  }

  /* the transcript, in place of the steps like the review: every word, the cuts crossed out in it */
  openTranscript() {
    Object.assign(this.state, { transcript: true, review: false, opened: 'cuts' });
    writeSession(OPENED, 'cuts');
    this.toTop = true;
    this.draw();
    this.root.querySelector('[data-tx-back]')?.focus({ preventScroll: true });
    const force = this.wordsStale;
    this.wordsStale = false;
    void this.loadWords(force);
  }
  closeTranscript(keyboard = false) {
    Object.assign(this.state, { transcript: false, txQuery: '', txHit: -1 });
    this.draw();
    const drill = this.root.querySelector('.drill[data-transcript]');
    drill?.scrollIntoView({ block: 'nearest' });
    if (keyboard) drill?.focus({ preventScroll: true });
  }

  /* the cut clip's words (GET transcript, from its saved analysis): read again for another clip, or after a run */
  async loadWords(force = false) {
    const s = this.state;
    const key = `${s.clipId ?? ''}|${num(s.report?.duration_before)}`;
    if (!force && this.words?.key === key && !this.words.error) return;
    const prev = this.words;
    /* the clip's words shown while they are read again, never another clip's */
    this.words = { key, list: prev && prev.key.split('|')[0] === (s.clipId ?? '') ? prev.list : null, error: false };
    try {
      const q = s.clipId ? `?clipId=${encodeURIComponent(s.clipId)}` : '';
      const got = await this.api.get(`projects/${encodeURIComponent(this.projectId)}/transcript${q}`);
      if (this.words?.key !== key) return;
      this.words = { key, list: Array.isArray(got?.words) ? got.words : [], error: false };
    } catch {
      if (this.words?.key !== key) return;
      this.words = { key, list: this.words.list, error: true };
    }
    if (this.isConnected && s.transcript) this.draw();
  }

  /* the person's frame through every look: asked again when the clip or the mirror changes. With several clips and
     none picked (a reel), the film's first clip shows them (the server's previewSource) */
  async loadStills() {
    const s = this.state;
    if (s.problem === 'empty' || !s.loaded || !s.draft) return;
    const mirror = Boolean(s.draft.mirror?.on);
    const key = `${s.clipId ?? ''}|${mirror}`;
    if (s.stillsKey === key) return;
    s.stillsKey = key;
    s.stillsError = false;
    try {
      const q = new URLSearchParams({ ...(s.clipId ? { clipId: s.clipId } : {}), ...(mirror ? { mirror: '1' } : {}) });
      const got = await this.api.get(`projects/${encodeURIComponent(this.projectId)}/look-previews?${q}`);
      if (s.stillsKey !== key) return;
      s.stills = got?.stills && typeof got.stills === 'object' ? got.stills : null;
      s.stillsAt = num(got?.at, 0);
      if (got?.names && typeof got.names === 'object') this.lookNames = { ...this.lookNames, ...got.names };
      if (Array.isArray(got?.order)) this.lookOrder = got.order;
      for (const url of this.clipUrls.values()) if (typeof url === 'string') URL.revokeObjectURL(url);
      this.clipUrls.clear();
    } catch {
      if (s.stillsKey === key) { s.stillsError = true; s.stillsKey = null; }
    }
    this.draw();
  }

  /* a few seconds of the person's footage through a look, played over its still while the pointer is on it */
  async hoverLook(tile, id) {
    const s = this.state;
    let url = this.clipUrls.get(id);
    if (!url) {
      const q = new URLSearchParams({ look: id, t: String(s.stillsAt ?? ''), ...(s.clipId ? { clipId: s.clipId } : {}), ...(s.draft?.mirror?.on ? { mirror: '1' } : {}) });
      const pending = fetch(`/api/plugins/${ID}/projects/${encodeURIComponent(this.projectId)}/look-clip?${q}`, { headers: { 'x-promptcut-project': this.projectId } })
        .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status))))).then((blob) => URL.createObjectURL(blob));
      this.clipUrls.set(id, pending);
      url = await pending.catch(() => null);
      if (!url) { this.clipUrls.delete(id); return; }
      this.clipUrls.set(id, url);
    } else if (typeof url !== 'string') url = await url.catch(() => null);
    if (!url || !tile.matches(':hover')) return;
    let video = tile.querySelector('video');
    if (!video) {
      video = document.createElement('video');
      Object.assign(video, { muted: true, loop: true, playsInline: true, src: url });
      video.addEventListener('playing', () => video.classList.add('on'), { once: true });
      tile.insertBefore(video, tile.querySelector('span'));
    }
    void video.play().catch(() => {});
  }
  leaveLook(tile) { tile.querySelector('video')?.remove(); }

  /* a run started somewhere (this tab, the start page, another window): its steps shown until its `run` event */
  follow(requestId, startedAt, operation) {
    if (!this.isConnected) return;
    if (this.state.requestId !== requestId) { this.state.steps = {}; this.state.startedAt = startedAt ?? Date.now(); this.state.operation = null; this.state.intent = null; }
    if (typeof operation === 'string') this.state.operation = operation;
    this.state.requestId = requestId;
    this.state.busy = true;
    this.state.error = null;
    clearInterval(this.ticker);
    /* the clock in the header moves every second, so a long take never looks stuck */
    this.ticker = setInterval(() => {
      if (!this.state.busy) { clearInterval(this.ticker); return; }
      const clock = this.root.querySelector('[data-clock]');
      if (clock) clock.textContent = mmss((Date.now() - this.state.startedAt) / 1000);
    }, 1000);
  }

  onEvent(event) {
    if (!event || typeof event !== 'object') return;
    /* B-roll spots marked (or marked again) on the timeline */
    if (event.type === 'markers') { void this.loadSpots(); return; }
    /* a picked track coming down (music-pick.mjs) */
    if (event.type === 'music-fetch') { if (this.state.musicBusy === event.pick) { this.state.musicFetch = Number(event.fraction) || 0; this.draw(); } return; }
    /* undone or redone in the timeline: the film's modules are what it has now */
    if (event.type === 'edit-state') { this.state.edited = false; if (/changed this cut on the timeline/i.test(this.state.error ?? '')) this.state.error = null; void this.load(); return; }
    if (event.type === 'run' && !this.state.busy && event.status === 'started') return;
    if (event.operation && !['apply', 'modules', 'arrange', 'reel', 'launch', 'like-video'].includes(event.operation)) return;
    if (event.requestId !== this.state.requestId) {
      /* a run this tab did not start (Promptcut's start, a reel made from the home page): followed from its first step */
      if (event.type === 'progress' && !this.state.busy && typeof event.requestId === 'string') this.follow(event.requestId, undefined, event.operation);
      else return;
    }
    if (typeof event.operation === 'string') this.state.operation = event.operation;
    const reel = this.state.operation === 'reel', launch = this.state.operation === 'launch', like = this.state.operation === 'like-video';
    if (event.type === 'progress' && typeof event.step === 'string') {
      this.state.steps[event.step] = { status: String(event.status ?? ''), message: event.message, reason: event.reason, fraction: event.fraction };
      this.draw();
    } else if (event.type === 'run') {
      /* done: said as made once the timeline shows it (the editor draws the new film first), never before; a restyle (a
         look, the mirror, captions) is changed in place on the timeline, nothing to wait for */
      if (event.status === 'done' && !event.restyled && !this.state.steps.landing) { this.landed(() => this.onEvent(event)); return; }
      delete this.state.steps.landing;
      this.state.busy = false;
      this.wordsStale = true;
      if (event.status === 'stopped') {
        this.forgetStopped();
        toast('Stopped. What was done is kept: pick it up here whenever you like.');
      } else if (event.status === 'failed') {
        this.state.error = String(event.error ?? FAILED[this.state.operation] ?? 'The cut did not finish.');
        /* the person's own changes in the way: asked in the panel (Apply anyway), not said as a failure */
        if (!/changed this cut on the timeline/i.test(this.state.error)) toast(`${reel ? 'Your reel was not made' : launch ? 'Your launch film was not made' : like ? 'Your video was not made' : 'The cut did not finish'}: ${this.state.error}`, { error: true });
      } else if (reel && event.status === 'done') toast('Your reel is made');
      else if (launch && event.status === 'done') toast('Your launch film is made');
      else if (like && event.status === 'done') toast('Your video is made');
      void this.load().then(() => this.flush());
    }
  }

  /* the run's film on the timeline: waits while the editor draws it (told by the editor: promptcut:film-drawing), a
     moment for the editor to hear of the write, and never longer than 20 seconds; then `then` */
  landed(then) {
    const s = this.state, id = this.projectId;
    s.steps.landing = { status: 'running' };
    this.draw();
    const drawing = () => Boolean(window.promptcutFilmDrawing?.[id]);
    let seen = drawing(), finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(grace); clearTimeout(cap);
      window.removeEventListener('promptcut:film-drawing', told);
      if (this.isConnected) then(); else s.steps.landing = { status: 'done' };
    };
    const told = (e) => {
      if (e.detail?.projectId !== id) return;
      if (e.detail.drawing) seen = true;
      else if (seen) finish();
    };
    window.addEventListener('promptcut:film-drawing', told);
    const grace = setTimeout(() => { if (!seen && !drawing()) finish(); }, 1500);
    const cap = setTimeout(finish, 20000);
  }

  async run(label, clipId = this.state.clipId) {
    const s = this.state;
    clearTimeout(this.timer);
    if (s.busy) { this.pending = true; return; }
    if (!s.draft) return;
    /* a look shown before the cut is settled first, so it never lands while the cut reads the film */
    clearTimeout(this.previewTimer);
    await this.previewing?.catch(() => {});
    if (clipId !== s.clipId) return;
    const sent = this.version;
    const modules = clone(s.draft);
    /* what the person asked for, said in the panel until a step of the run says what it is on (a look change reads
       "Applying your look", never a step it does not take) */
    const was = s.applied && isModules(this.filmModules) ? this.filmModules : null;
    const changed = was ? Object.keys(modules).filter((key) => JSON.stringify(modules[key]) !== JSON.stringify(was[key])) : [];
    const INTENT = { look: modules.look?.faceColor && !was?.look?.faceColor ? 'Fixing face color' : 'Applying your look', mirror: modules.mirror?.on ? 'Flipping your clips' : 'Unflipping your clips', captions: 'Updating your captions',
      sound: 'Setting the sound', sfx: modules.sfx?.on ? 'Adding sound effects' : 'Taking off sound effects', cuts: 'Cutting again', punch: 'Setting the punch-ins', broll: 'Updating B-roll', arrange: 'Placing your B-roll' };
    const requestId = `pc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    this.follow(requestId);
    s.intent = changed.length === 1 ? INTENT[changed[0]] ?? null : changed.length ? 'Updating your edit' : null;
    s.error = null;
    this.draw();
    try {
      const where = clipId ? { clipId } : {};
      const replace = this.replaceEdits ? { replaceEdits: true } : {};
      this.replaceEdits = false;
      /* only what was changed here, field by field, against the film's modules as this window last read them: a second
         window (or the chat) that changed something else meanwhile keeps its change, never put back by a stale draft */
      const patch = was ? Object.fromEntries(Object.keys(modules).flatMap((key) => {
        const fields = Object.fromEntries(Object.entries(modules[key] ?? {}).filter(([field, v]) => JSON.stringify(v) !== JSON.stringify(was[key]?.[field])));
        return Object.keys(fields).length ? [[key, fields]] : [];
      })) : modules;
      const done = await this.api.post(`projects/${encodeURIComponent(this.projectId)}/apply`, { requestId, modules: patch, ...where, ...replace });
      /* another clip picked meanwhile: this answer is that clip's no longer */
      if (clipId !== s.clipId) return;
      /* stopped: the film as it was, the panel with it */
      if (done?.stopped) { this.forgetStopped(); return; }
      s.applied = true;
      s.report = done && typeof done === 'object' ? done : null;
      s.clipId = done?.clipId ?? s.clipId;
      s.problem = null;
      /* changed meanwhile: keep the newer draft, and send it */
      if (this.version === sent) { s.draft = isModules(done?.modules) ? clone(done.modules) : s.draft; s.edited = false; }
      else this.pending = true;
      if (label) toast(label);
      /* a look or the mirror put on a cut the person changed by hand: said, so they know their changes stayed */
      else if (done?.kept === 'edits') toast('Done. Your own changes on the timeline are kept.');
    } catch (error) {
      s.error = String(error?.message ?? error);
      if (!/already working|changed this cut on the timeline/i.test(s.error)) toast(s.error, { error: true });
    } finally {
      if (s.requestId === requestId) s.busy = false;
      this.draw();
      this.flush();
      void this.loadStills();
    }
  }

  /* the reel's face shots flipped, or back: the reel built again with the same plan */
  reelMirror(on) {
    const s = this.state;
    if (s.busy) { toast('Wait for the current run to finish, then flip it.'); s.draft = { ...s.draft, mirror: { ...s.draft.mirror, on: !on } }; this.draw(); return; }
    const requestId = `reel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    this.follow(requestId, Date.now(), 'reel');
    this.api.post(`projects/${encodeURIComponent(this.projectId)}/reel`, { mirror: on, requestId }).catch((error) => {
      toast(`The reel wasn't flipped: ${error?.message ?? error}`, { error: true });
    });
  }

  /* a reel that was not made, started again as it was asked for (the request the home page's dialog kept) */
  reelRequest() {
    try { const body = JSON.parse(read(REEL_REQUEST(this.projectId)) ?? 'null'); return body && typeof body.reference === 'string' ? body : null; } catch { return null; }
  }
  reelAgain() {
    const s = this.state, body = this.reelRequest();
    if (!body || s.busy) return;
    const requestId = `reel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    write(REEL_REQUEST(this.projectId), JSON.stringify({ ...body, requestId }));
    this.follow(requestId, Date.now(), 'reel');
    this.draw();
    /* it answers when the reel is made; its `run` event ends it here. A refusal before it starts is said at once */
    this.api.post(`projects/${encodeURIComponent(this.projectId)}/reel`, { ...body, requestId }).catch((error) => {
      if (s.requestId !== requestId || !s.busy) return;
      s.busy = false;
      s.error = String(error?.message ?? error);
      this.draw();
    });
  }

  /* a launch film that was not made, started again as it was asked for (the request the home page's dialog kept) */
  launchRequest() {
    try { const body = JSON.parse(read(LAUNCH_REQUEST(this.projectId)) ?? 'null'); return body && typeof body === 'object' && !Array.isArray(body) ? body : null; } catch { return null; }
  }
  launchAgain() {
    const s = this.state, body = this.launchRequest();
    if (!body || s.busy) return;
    const requestId = `launch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    write(LAUNCH_REQUEST(this.projectId), JSON.stringify({ ...body, requestId }));
    this.follow(requestId, Date.now(), 'launch');
    s.launchMade = false;
    this.draw();
    /* it answers when the film is made; its `run` event ends it here. A refusal before it starts is said at once */
    this.api.post(`projects/${encodeURIComponent(this.projectId)}/launch`, { ...body, requestId }).catch((error) => {
      if (s.requestId !== requestId || !s.busy) return;
      s.busy = false;
      s.error = String(error?.message ?? error);
      this.draw();
    });
  }

  preview() {
    clearTimeout(this.previewTimer);
    const clipId = this.state.clipId;
    this.previewTimer = setTimeout(() => {
      const m = this.state.draft;
      if (!m || clipId !== this.state.clipId || this.state.busy) return;
      this.previewing = this.api.post(`projects/${encodeURIComponent(this.projectId)}/preview`, { look: m.look, mirror: m.mirror, ...(clipId ? { clipId } : {}) })
        .catch((error) => { if (!/working|changed/i.test(String(error?.message))) toast(`The look could not be shown: ${String(error?.message ?? error)}`, { error: true }); })
        .finally(() => { this.previewing = null; });
    }, 200);
  }

  flush() { if (this.pending && !this.state.busy) { this.pending = false; void this.run(); } }

  /* a run stopped: what it was asked and did not do is never asked for again by itself (face color stopped while it
     was made stays as the film has it, its switch with it), and no change waits to be sent after it */
  forgetStopped() {
    const s = this.state;
    this.pending = false;
    clearTimeout(this.timer);
    /* the panel as the film is: every change the run was to make taken back, nothing said as gone wrong */
    if (this.filmModules) s.draft = clone(this.filmModules);
    s.edited = false;
    s.error = null;
    this.draw();
  }

  /* a module changed: shown at once, applied a moment later (several quick changes go as one run); `now`: a pick of one
     thing (a look, face color), applied at once */
  change(key, value, now = false) {
    const s = this.state;
    if (!s.draft) return;
    s.draft = { ...s.draft, [key]: { ...s.draft[key], ...value } };
    s.edited = true;
    this.version++;
    this.draw();
    /* on a reel the mirror flips the shots of the creator's own face, not one clip */
    if (key === 'mirror' && s.reel && !s.applied) { this.reelMirror(Boolean(s.draft.mirror?.on)); return; }
    if (key === 'mirror') void this.loadStills();
    /* a cut is running (the first one too): this change goes once it ends */
    if (s.busy) { this.pending = true; return; }
    /* not cut yet: the look and mirror still show on the picture at once */
    if (!s.applied) { if ((key === 'look' || key === 'mirror') && !s.problem) this.preview(); return; }
    clearTimeout(this.timer);
    const clipId = s.clipId;
    if (now) void this.run(null, clipId);
    else this.timer = setTimeout(() => void this.run(null, clipId), 450);
  }

  pickRecipe(id) {
    const modules = this.recipeModules(id);
    if (!modules) return;
    this.state.recipe = id;
    write(PICKED, id);
    this.state.draft = modules;
    this.state.edited = this.state.applied;
    this.version++;
    this.draw();
    void this.loadStills();
    if (this.state.applied) void this.run(`Recipe: ${this.allRecipes()[id]?.name ?? id}`);
  }

  saveRecipe() {
    const s = this.state;
    if (!s.draft) return;
    const all = ownRecipes();
    const name = this.allRecipes()[s.recipe]?.name ?? 'My recipe';
    const modules = clone(s.draft);
    const preset = presetOf(modules.look);
    if (preset && this.lookNames[preset]) modules.look = { on: Boolean(modules.look.on), preset, strength: num(modules.look.strength, 100) };
    /* a recipe is how the next video starts: the cuts brought back are this video's own */
    if (modules.cuts) delete modules.cuts.keep;
    all[s.recipe] = { name, modules };
    if (!write(KEEP, JSON.stringify(all))) { toast('The recipe could not be kept on this computer.', { error: true }); return; }
    toast(`Saved to “${name}”. Your next video starts like this.`);
    this.draw();
  }

  askBroll() {
    const m = this.state.draft?.broll ?? {};
    const where = (Array.isArray(m.sources) ? m.sources : []).join(', ') || 'the web';
    chat.ask?.({ text: `Find ${m.amount === 'lots' ? 'B-roll for every moment that needs it' : 'a few B-roll shots for the key moments'} in this video (sources: ${where}). Put each one on a track above the footage at the moment it's mentioned, keep the source of every file, and list what you added so I can keep or drop each one.`, refs: [] });
  }

  /* where a moment of the source is in the film: after the clip's start, less what was cut before it */
  filmTime(t, removed) {
    let cut = 0;
    for (const c of removed) if (num(c.end) <= t) cut += num(c.end) - num(c.start);
    return this.state.clipAt + Math.max(0, t - cut);
  }
  seek(t) { open(`film.html#t=${Math.max(0, t).toFixed(3)}`); }

  /* the transcript's search, lit in the words drawn: every match, the one gone to; how many said beside it. `show`:
     the column scrolled to the one gone to (else the first) when it is out of view */
  find(show = false) {
    const s = this.state;
    for (const el of this.txLit ?? []) el.classList.remove('hit', 'now');
    this.txLit = [];
    this.txHits = [];
    const count = this.root.querySelector('[data-tx-count]');
    const clear = this.root.querySelector('[data-tx-clear]');
    if (clear) clear.hidden = !s.txQuery;
    const tx = this.root.querySelector('[data-tx]');
    if (!tx || !fold(s.txQuery)) { if (count) count.textContent = ''; s.txHit = -1; return; }
    /* its words (a cut's as one, its retake mark left out), read once for the words drawn */
    if (this.txIdx?.el !== tx) {
      const els = [...tx.querySelectorAll('.w, .x:not(.gap)')];
      this.txIdx = { el: tx, els, texts: els.map((el) => (el.classList.contains('x') ? [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('') : el.textContent)) };
    }
    const { els, texts } = this.txIdx;
    const hits = this.txHits = findIn(texts, s.txQuery).map((m) => m.map((i) => els[i]));
    if (s.txHit >= hits.length) s.txHit = -1;
    hits.forEach((m, i) => m.forEach((el) => { el.classList.add('hit'); if (i === s.txHit) el.classList.add('now'); this.txLit.push(el); }));
    if (count) count.textContent = !hits.length ? 'No matches' : s.txHit >= 0 ? `${s.txHit + 1} of ${hits.length}` : plural(hits.length, 'match', 'matches');
    if (show && hits.length) this.reveal(hits[Math.max(0, s.txHit)][0]);
  }

  /* Enter in the search: the next match (Shift: the one before), shown and played from */
  findStep(back = false) {
    const s = this.state;
    const n = this.txHits?.length ?? 0;
    if (!n) return;
    s.txHit = s.txHit < 0 ? (back ? n - 1 : 0) : (s.txHit + (back ? -1 : 1) + n) % n;
    this.find(true);
    const el = this.txHits[s.txHit]?.[0];
    if (!el) return;
    this.root.querySelector('[data-tx] .w.at')?.classList.remove('at');
    s.txAt = el.matches('.w') ? el.dataset.t : null;
    if (s.txAt != null) el.classList.add('at');
    const removed = Array.isArray(s.report?.removed) ? s.report.removed : [];
    this.seek(this.filmTime(Number(el.dataset.t ?? el.dataset.cut), removed));
  }

  /* a word brought into view in the column, in the middle of what shows below the transcript's head, if it is not in view */
  reveal(el) {
    const scroll = this.root.querySelector('.scroll');
    if (!scroll || !el) return;
    const box = scroll.getBoundingClientRect();
    const top = box.top + (this.root.querySelector('.tx-head')?.offsetHeight ?? 0);
    const bottom = box.bottom - 28;
    const r = el.getBoundingClientRect();
    if (r.top >= top + 4 && r.bottom <= bottom) return;
    scroll.scrollTop += (r.top + r.bottom) / 2 - (top + bottom) / 2;
  }

  /* a cut kept by its span ([start, end], as the server matches it across a new pace); older keeps were a start alone */
  restore(start, end, back) {
    const keep = Array.isArray(this.state.draft?.cuts?.keep) ? this.state.draft.cuts.keep : [];
    const overlaps = (k) => {
      const [a, b] = Array.isArray(k) ? k : [k, k];
      return Math.abs(a - start) <= 0.02 || (a < end && b > start);
    };
    const others = keep.filter((k) => !overlaps(k));
    this.change('cuts', { keep: back ? [...others, [start, end]] : others });
  }

  /* ── drawing ── */

  /* the music to pick for a video made like another: the free tracks nearest its music, and its own */
  musicHtml() {
    const s = this.state, m = s.music;
    if (!m) return '';
    const playing = this.listening?.pick;
    const row = (pick, title, sub, { canPlay = true, disabled = false } = {}) => {
      const using = m.picked === pick, busy = s.musicBusy === pick;
      const label = busy ? (s.musicFetch > 0 && s.musicFetch < 1 ? `${Math.round(s.musicFetch * 100)}%` : '<span class="spin"></span>') : using ? `${svg('check', 13)} Using` : 'Use';
      return `<div class="mrow">
        ${canPlay ? `<button class="mplay" data-mplay="${esc(pick)}" aria-label="${playing === pick ? 'Pause' : 'Play'} ${esc(title)}">${svg(playing === pick ? 'pause' : 'play', 12)}</button>` : '<span class="mplay" aria-hidden="true" style="visibility:hidden"></span>'}
        <span><b>${esc(title)}</b><small>${esc(sub)}</small></span>
        ${disabled ? '' : `<button class="quiet-btn" data-muse="${esc(pick)}" aria-pressed="${using}" ${s.musicBusy && !busy ? 'disabled' : ''}>${label}</button>`}
      </div>`;
    };
    const rows = m.choices.map((c) => row(c.id, c.title, [c.artist, c.why || c.mood].filter(Boolean).join(' · ')));
    const own = m.own ? row('own', 'Its own music', 'From the video, its voice taken out', { canPlay: false })
      : m.ownNeeds === 'music-split' ? row('own', 'Its own music', 'Download “Music from a video” in Settings → General first (39 MB)', { canPlay: false, disabled: true }) : '';
    return `<section class="mpick"><b>Music for your video</b>
      <p class="hint">${m.picked ? 'Playing under your voice. Pick another to swap it.' : 'The video you copied has music under its voice. These sound closest. Pick one to put under yours.'}</p>
      ${rows.join('')}${own}
      ${s.musicError ? `<p class="hint" style="color:var(--danger, #d33)">${esc(s.musicError)}</p>` : ''}
    </section>`;
  }

  /* a track of the picker heard, or stopped; one at a time, kept playing across redraws */
  listen(pick) {
    const was = this.listening?.pick;
    this.stopListening();
    if (was !== pick) {
      const audio = new Audio(`/api/plugins/${ID}/music-listen/${encodeURIComponent(pick)}`);
      this.listening = { pick, audio };
      const over = (failed) => {
        if (this.listening?.audio !== audio) return;
        this.stopListening();
        if (failed) this.state.musicError = 'That track could not be played. Check your internet, then try again.';
        this.draw();
      };
      audio.addEventListener('ended', () => over(false));
      audio.addEventListener('error', () => over(true));
      audio.play().catch((error) => over(error?.name !== 'AbortError'));
    }
    this.draw();
  }

  /* the track heard stopped, and its download let go */
  stopListening() {
    const audio = this.listening?.audio;
    this.listening = null;
    if (!audio) return;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }

  async useMusic(pick) {
    const s = this.state, project = this.projectId;
    if (s.musicBusy) return;
    this.stopListening();
    Object.assign(s, { musicBusy: pick, musicFetch: 0, musicError: null });
    this.draw();
    try {
      await this.api.post(`projects/${encodeURIComponent(project)}/music-choice`, { pick });
      if (project !== this.projectId) return;
      if (s.music) s.music = { ...s.music, picked: pick };
      toast('Music added under your voice');
    } catch (error) {
      if (project === this.projectId) s.musicError = error?.message ?? 'The music was not added.';
    } finally {
      if (project === this.projectId) { s.musicBusy = null; this.draw(); }
    }
  }

  headHtml() {
    const s = this.state, r = s.applied ? s.report : null;
    if (s.busy) {
      /* a run whose steps may be passed over (a launch film, a video made like another): passed once a later one starts */
      const launch = s.operation === 'launch' || s.operation === 'like-video';
      const steps = s.operation === 'reel' ? REEL_STEPS : s.operation === 'like-video' ? LIKE_STEPS : s.operation === 'launch' ? LAUNCH_STEPS : [...STEPS, ...(s.steps.voice ? [['voice', 'Cleaning up your voice']] : []), ...(s.steps.spots ? [['spots', 'Finding spots for B-roll']] : []), ...(s.steps.arrange ? [['arrange', 'Placing your B-roll']] : [])];
      /* a launch film's step that was not needed (the voice clean already) is passed once a later one starts */
      const done = steps.filter(([id], i) => ['done', 'completed', 'skipped'].includes(s.steps[id]?.status) || (launch && steps.slice(i + 1).some(([later]) => s.steps[later]))).length;
      /* what it is on: the step it last said it is running (any step, listed or not); nothing told yet, getting started;
         between steps, the next one not begun. Never a guess at the first step while another is going on */
      const live = Object.entries(s.steps).filter(([, e]) => ['running', 'started', 'progress'].includes(e?.status)).at(-1);
      const lastSeen = steps.reduce((at, [id], i) => (s.steps[id] ? i : at), -1);
      const now = live ? [live[0], STEP_NAMES[live[0]] ?? steps.find(([id]) => id === live[0])?.[1] ?? 'Working']
        : !Object.keys(s.steps).length ? [null, s.intent ?? 'Getting started']
          : s.intent && (s.operation === 'apply' || s.operation === 'modules') ? [null, s.intent]
          /* between steps of a reel or launch film (long, each told as it begins): the next one; of an edit, never a guess
             (a look change would read "Balancing the sound" while the edit is saved) */
          : (s.operation === 'apply' || s.operation === 'modules' || !s.operation ? null : steps.find(([id], i) => !s.steps[id] && i > lastSeen && (!launch || i >= done))) ?? [null, 'Finishing up'];
      const msg = now ? s.steps[now[0]]?.message : null, fraction = now ? s.steps[now[0]]?.fraction : null;
      return `<div class="stat"><div class="progress">
        <div class="now"><span class="spin"></span>${esc(now?.[1] ?? 'Finishing')}…<span class="clock" data-clock>${esc(mmss((Date.now() - (s.startedAt ?? Date.now())) / 1000))}</span></div>
        <div class="bar"><i style="width:${Math.round((Number.isFinite(fraction) ? fraction : Math.max(done, 0.3) / steps.length) * 100)}%"></i></div>
        <small>${esc(msg ?? `Step ${Math.min(done + 1, steps.length)} of ${steps.length}`)}</small>
      </div></div>`;
    }
    /* a launch film not made: said even over the cut it made first, and tried again as it was asked for */
    if (s.error && s.operation === 'launch') {
      const speech = /whisper|speech model|transcri/i.test(s.error);
      const again = this.launchRequest() ? `<button class="${speech ? 'quiet-btn' : 'go'}" data-launch-again>${svg('refresh', 14)} Try again</button>` : '';
      return `<div class="stat fail"><b>${speech ? 'Speech recognition isn’t set up' : 'Your launch film wasn’t made'}</b><p>${esc(speech ? 'Promptcut listens to your talk to plan the film. Set it up once, then try again.' : s.error)}</p>
        <div class="fail-actions">${speech ? `<button class="go" data-setup>Set up</button>` : ''}${again}</div></div>`;
    }
    if (s.error && !r) {
      const speech = /whisper|speech model|transcri/i.test(s.error);
      /* a reel not made: tried again as it was asked for, not cut as a talking head */
      const reel = s.operation === 'reel';
      const again = reel ? (this.reelRequest() ? `<button class="${speech ? 'quiet-btn' : 'go'}" data-reel-again>${speech ? `${svg('refresh', 14)} ` : ''}Try again</button>` : '') : `<button class="quiet-btn" data-go>${svg('refresh', 14)} Try again</button>`;
      return `<div class="stat fail"><b>${speech ? 'Speech recognition isn’t set up' : reel ? 'Your reel wasn’t made' : 'The cut didn’t finish'}</b><p>${esc(speech ? `Promptcut listens to your ${reel ? 'clips' : 'take'} to ${reel ? 'plan the edit' : 'find the ums'}. Set it up once, then try again.` : s.error)}</p>
        <div class="fail-actions">${speech ? `<button class="go" data-setup>Set up</button>` : ''}${again}</div></div>`;
    }
    const spots = this.spotsHtml();
    if (!r && s.reel) return this.reelHtml(spots);
    if (!r) return `<div class="stat idle"><p><b>Ready to cut</b>Your footage stays untouched.</p>${spots}</div>`;
    const removed = Array.isArray(r.removed) ? r.removed : [];
    const before = num(r.duration_before);
    /* the timeline's own length once it is known (hand edits since the cut move it), so this matches the monitor and Export */
    const told = window.promptcutPlayhead;
    const after = told?.projectId === this.projectId && told.totalMs > 0 ? told.totalMs / 1000 : num(r.duration_after);
    const v = r.verify && typeof r.verify === 'object' ? r.verify : null;
    const issues = Array.isArray(v?.remaining_issues) ? v.remaining_issues.length : 0;
    const kept = Array.isArray(r.restored_cuts) ? r.restored_cuts.length : 0;
    /* that every cut was listened to again is not said (it is what always happens): only that some may clip a word */
    const checked = v && issues ? `<span class="warn">${esc(plural(issues, 'cut'))} may clip a word</span>` : '';
    const shorter = Math.max(0, Math.round(before - after));
    const cuts = removed.length || kept ? `<button class="link did" data-review title="See and hear every cut">${esc(plural(removed.length, 'cut'))}</button>` : '<span>No cuts</span>';
    return `<div class="stat">
      ${s.launchMade ? `<div class="reel-made">${svg('check', 15)}<b>Launch film made</b></div>` : ''}
      <div class="big"><b>${esc(mmss(Math.floor(after)))}</b><s>was ${esc(mmss(before))}</s></div>
      <div class="meta">${cuts}${shorter ? `<span aria-hidden="true">·</span><span class="did">${shorter} s shorter</span>` : ''}${kept ? `<span aria-hidden="true">·</span><span>${kept} kept</span>` : ''}<button class="link read" data-transcript title="Every word, with the cuts crossed out">Read transcript${svg('chev', 12)}</button></div>
      ${checked ? `<div class="meta">${checked}</div>` : ''}
      ${this.nextHtml()}
      ${spots}
    </div>`;
  }

  /* a reel made like another (GET reel): how long, how many shots, which clips were left out and why */
  reelHtml(spots) {
    /* the saved reel (reel/index.mjs readReel): its `result` (the route's answer), else the answer's own fields */
    const saved = this.state.reel ?? {}, g = saved.result && typeof saved.result === 'object' ? saved.result : saved;
    const plan = saved.plan && typeof saved.plan === 'object' ? saved.plan : {};
    const shotList = Array.isArray(g.shots) ? g.shots : Array.isArray(plan.shots) ? plan.shots : null;
    const shots = Number.isFinite(Number(g.shots)) && !Array.isArray(g.shots) ? num(g.shots) : shotList ? shotList.length : null;
    const length = num(g.length) || num(plan.length) || (shotList ? shotList.reduce((t, x) => t + Math.max(0, num(x?.duration, num(x?.end) - num(x?.start))), 0) : 0);
    const left = Array.isArray(g.skipped) ? g.skipped : [];
    const leftCount = Array.isArray(g.skipped) ? left.length : num(g.skipped);
    const nameOf = (x) => String(typeof x === 'string' ? x : x?.path ?? x?.name ?? '').split('/').pop();
    const ref = [saved.input?.reference, saved.reference?.url, saved.reference?.path, saved.reference].find((x) => typeof x === 'string' && x) ?? '';
    const like = /^https?:/i.test(ref)
      ? (/instagram\.com/i.test(ref) ? 'your Instagram reel' : /tiktok\.com/i.test(ref) ? 'your TikTok' : /youtu\.?be/i.test(ref) ? 'your YouTube video' : 'your reel')
      : ref ? ref.split('/').pop() : '';
    const parts = [length ? secs(length) : '', shots ? plural(shots, 'shot') : ''].filter(Boolean);
    const named = left.filter((x) => nameOf(x)).slice(0, 4);
    return `<div class="stat reel">
      <div class="reel-made">${svg('check', 15)}<b>Reel made</b>${parts.length ? `<span>· ${esc(parts.join(' · '))}</span>` : ''}</div>
      ${like ? `<div class="meta"><span>Cut like ${esc(like)}</span></div>` : ''}
      ${leftCount ? `<div class="reel-left"><span>${esc(plural(leftCount, 'clip'))} not used</span>${named.length ? `<ul>${named.map((x) => `<li><b>${esc(nameOf(x))}</b>${typeof x === 'object' && x?.why ? `<small>${esc(x.why)}</small>` : ''}</li>`).join('')}${left.length > named.length ? `<li><small>and ${left.length - named.length} more</small></li>` : ''}</ul>` : ''}</div>` : ''}
      ${spots}
    </div>`;
  }

  /* the B-roll spots marked on the timeline, still to be made: a way to the first */
  spotsHtml() {
    const spots = this.state.spots;
    if (!spots.length) return '';
    return `<button class="spots" data-spot="${num(spots[0].t)}" title="Go to the first spot on the timeline">${svg('broll', 15)}<span>${esc(plural(spots.length, 'B-roll spot'))} to fill</span>${svg('chev', 13)}</button>`;
  }

  /* every cut of the report, the ones kept after all among them, in the take's order */
  allCuts(r) {
    const removed = Array.isArray(r?.removed) ? r.removed.filter((c) => Number.isFinite(Number(c?.start))) : [];
    const restored = Array.isArray(r?.restored_cuts) ? r.restored_cuts.filter((c) => Number.isFinite(Number(c?.start))) : [];
    return [...removed.map((c) => ({ ...c, back: false })), ...restored.map((c) => ({ ...c, back: true }))].sort((a, b) => num(a.start) - num(b.start));
  }

  cutsBody(m, r) {
    const pace = `<div class="label">Pace</div><div class="seg needs-on" role="group" aria-label="Pace">${PACES.map(([val, n]) => `<button aria-pressed="${m.cuts?.pace === val}" data-pace="${val}">${n}</button>`).join('')}</div>`;
    const retakes = `<label class="opt needs-on"><span><b>Remove repeated takes</b><small>Keeps your best take of each line</small></span><input type="checkbox" class="vh" role="switch" data-retakes ${m.cuts?.retakes !== false ? 'checked' : ''}><span class="sw-vis" aria-hidden="true"></span></label>`;
    if (!r) return `${pace}${retakes}`;
    const all = this.allCuts(r);
    const read = `<button class="drill" data-transcript>${svg('text', 16)}<span><b>Read transcript</b><small>Every word, with the cuts crossed out</small></span><span class="chev">${svg('chev', 14)}</span></button>`;
    if (!all.length) return `${pace}${retakes}<p class="hint">Nothing needed cutting.</p>${read}`;
    const counts = {};
    for (const c of all) if (!c.back) counts[reasonOf(c)] = (counts[reasonOf(c)] ?? 0) + 1;
    const kept = all.filter((c) => c.back).length;
    const cut = all.length - kept;
    const parts = [...Object.keys(REASONS).filter((k) => counts[k]).map((k) => plural(counts[k], REASONS[k][0])), ...(kept ? [`${kept} kept`] : [])];
    return `${pace}${retakes}
      <div class="drills"><button class="drill" data-review>${svg('list', 16)}<span><b>Review ${esc(plural(cut, 'cut'))}</b><small>${esc(parts.join(' · '))}</small></span><span class="chev">${svg('chev', 14)}</span></button>${read}</div>`;
  }

  /* the transcript, in place of the steps: what was said, the cuts crossed out where they were; a click on one puts it
     back (or cuts it again), on any other word plays from there */
  transcriptHtml(r) {
    const s = this.state;
    const removed = Array.isArray(r?.removed) ? r.removed : [];
    const saved = Math.max(0, Math.round(num(r?.duration_before) - num(r?.duration_after)));
    const w = this.words;
    let body;
    if (!w || (!w.list && !w.error)) body = '<div class="tx-wait"><span class="spin" style="display:inline-block"></span></div>';
    else if (!w.list) body = `<div class="tx-wait">Couldn’t show the transcript.<br><button class="quiet-btn" data-tx-retry>${svg('refresh', 14)} Try again</button></div>`;
    else if (!w.list.length) body = '<div class="tx-wait">No words were heard in this clip.</div>';
    else body = this.transcriptBody(w.list, r);
    /* the search: there while the words are, kept above them as they scroll */
    const off = s.busy || !w?.list?.length;
    const find = `<label class="find">${svg('search', 14)}<input type="search" data-tx-search placeholder="Search transcript" aria-label="Search the transcript" title="Enter: next match · Esc: clear" value="${esc(s.txQuery)}" autocomplete="off" spellcheck="false" ${off ? 'disabled' : ''}><output data-tx-count aria-live="polite"></output><button class="clear" data-tx-clear aria-label="Clear the search" title="Clear (Esc)" ${s.txQuery ? '' : 'hidden'}>${svg('close', 12)}</button></label>`;
    return `<div class="steps review tx">
      <div class="tx-head">
        <div class="rv-head"><button class="back" data-tx-back aria-label="Back to all steps">${svg('back', 16)} Transcript</button><span class="count">${esc(plural(removed.length, 'cut'))} · −${saved}s</span></div>
        ${find}
      </div>
      <div class="${s.busy ? 'locked' : ''}" ${s.busy ? 'inert' : ''}>
        <div class="rv-top"><p class="hint">Crossed-out words are cut. Click one to put it back, or any other word to play from there.</p></div>
        ${body}
      </div>
    </div>`;
  }

  /* after the cut, one thing to do next (Lite's path too): a look, captions, then Export; each can be skipped */
  nextStep() {
    const s = this.state, m = s.draft;
    if (!m || !s.applied || s.busy || s.reel || s.review || s.transcript) return null;
    const steps = [
      ['look', 'Next: pick a look', !m.look?.on],
      ['captions', 'Next: add captions', !m.captions?.on],
    ];
    const step = steps.find(([key, , open]) => open && !s.skipped.includes(key));
    return step ? { key: step[0], label: step[1] } : { key: 'export', label: 'Next: export' };
  }

  nextHtml() {
    const next = this.nextStep();
    if (!next) return '';
    return `<div class="next"><button class="go" data-next="${next.key}">${esc(next.label)}</button>${next.key === 'export' ? '' : `<button class="link skip" data-skip="${next.key}">Skip</button>`}</div>`;
  }

  /* the paragraphs, built once for these words, cuts and keeps (a run's progress redraws the panel, not them); each after
     its time in the film, where it plays from */
  transcriptBody(words, r) {
    const keep = Array.isArray(this.state.draft?.cuts?.keep) ? this.state.draft.cuts.keep : null;
    const keepKey = JSON.stringify(keep);
    const clipAt = this.state.clipAt;
    const memo = this.txMemo;
    if (memo && memo.words === words && memo.report === r && memo.keep === keepKey && memo.clipAt === clipAt) return memo.html;
    const cuts = this.allCuts(r);
    const removed = Array.isArray(r?.removed) ? r.removed : [];
    const paras = transcriptParas(words, cuts);
    const times = paras.map((para) => {
      const first = para[0];
      const t = this.filmTime(first.cut < 0 ? first.words[0].start : num(cuts[first.cut].start), removed);
      return [t, mmss(t)];
    });
    /* the gutter as wide as its longest time (12:34 is wider than 0:15), so every paragraph starts in line */
    const gw = Math.max(4, ...times.map(([, label]) => label.length));
    const html = `<div class="tx-body" data-tx style="--gw:${gw}ch">${paras.map((para, pi) => `<div class="para"><button class="tx-time" data-tx-time="${times[pi][0].toFixed(3)}" aria-label="Play from ${times[pi][1]}" title="Play from ${times[pi][1]}">${times[pi][1]}</button><p>${para.map((run) => {
      if (run.cut < 0) return run.words.map((x) => `<span class="w" data-t="${x.start}">${esc(x.text)}</span>`).join(' ');
      const c = cuts[run.cut];
      /* shown as kept from what the person picked, before the run that brings it back has ended */
      const back = keep ? keptBy(keep, c) : c.back;
      const span = `data-cut="${num(c.start)}" data-end="${num(c.end)}" role="button" tabindex="0"`;
      const said = run.words.length ? run.words.map((x) => x.text).join(' ') : String(c.text ?? '').trim();
      if (!said) {
        const len = `${Math.max(0.1, num(c.end) - num(c.start)).toFixed(1)}s`;
        return `<span class="x gap${back ? ' putback' : ''}" ${span} title="${back ? `A ${len} pause, put back. Click to cut it again` : `A ${len} pause, cut. Click to put it back`}" aria-label="${back ? `${len} pause, kept` : `${len} pause, cut`}">⏸ ${len}</span>`;
      }
      const retake = String(c.reason ?? '').split('+').includes('retake');
      const what = retake ? 'repeated take' : REASONS[reasonOf(c)][0];
      return `<span class="x${back ? ' putback' : ''}" ${span} title="${back ? 'Put back. Click to cut it again' : `Cut (${what}). Click to put it back`}">${retake ? '<span class="mk">retake</span>' : ''}${esc(said)}</span>`;
    }).join(' ')}</p></div>`).join('')}</div>`;
    this.txMemo = { words, report: r, keep: keepKey, clipAt, html };
    return html;
  }

  /* the review, in place of the steps: hear each cut, keep it after all, or cut it again */
  reviewHtml(r) {
    const s = this.state;
    const removed = Array.isArray(r?.removed) ? r.removed : [];
    const all = this.allCuts(r);
    const before = num(r?.duration_before);
    const counts = { all: all.length };
    for (const c of all) counts[reasonOf(c)] = (counts[reasonOf(c)] ?? 0) + 1;
    if (s.filter !== 'all' && !counts[s.filter]) s.filter = 'all';
    const len = (c) => num(c.end) - num(c.start);
    let shown = all.filter((c) => s.filter === 'all' || reasonOf(c) === s.filter);
    if (s.sort === 'longest') shown = [...shown].sort((a, b) => len(b) - len(a));
    /* the pauses too short to hear as one row, opened on asking: they were burying the cuts worth a listen */
    const short = shown.filter((c) => !c.text && !c.back && len(c) < SHORT_PAUSE);
    const folded = !s.showShort && short.length >= 3;
    if (folded) shown = shown.filter((c) => !short.includes(c));
    const map = before > 0 ? `<div class="map" aria-label="Where the cuts are">${all.map((c) => `<i class="${c.back ? 'kept' : ''}" data-jump="${num(c.start)}" title="${esc(stamp(num(c.start)))} · ${esc(REASONS[reasonOf(c)][0])}" style="left:${(num(c.start) / before * 100).toFixed(2)}%;width:${(Math.max(0.12, num(c.end) - num(c.start)) / before * 100).toFixed(2)}%"></i>`).join('')}</div>` : '';
    const order = `<div class="chips" role="group" aria-label="Order">${[['time', 'In order'], ['longest', 'Longest first']].map(([k, n]) => `<button aria-pressed="${s.sort === k}" data-sort="${k}">${n}</button>`).join('')}</div>`;
    const fold = folded ? `<button class="fold" data-show-short>${esc(plural(short.length, 'short pause'))} under ${SHORT_PAUSE} s · Show</button>`
      : s.showShort && short.length >= 3 ? `<button class="fold" data-show-short>Hide the ${short.length} short pauses</button>` : '';
    const filters = `<div class="chips" role="group" aria-label="Show">${[['all', 'All'], ...Object.entries(REASONS).map(([k, [, n]]) => [k, n])].filter(([k]) => k === 'all' || counts[k]).map(([k, n]) => `<button aria-pressed="${s.filter === k}" data-filter="${k}">${esc(n)} ${counts[k] ?? 0}</button>`).join('')}</div>`;
    const list = shown.map((c) => {
      const reason = reasonOf(c);
      const said = c.text ? `<span class="words">${esc(c.text)}</span>` : `<span class="words silence">${(num(c.end) - num(c.start)).toFixed(1)}s of silence</span>`;
      const what = c.text ? `“${String(c.text).slice(0, 40)}”` : 'this pause';
      return `<div class="cut" ${c.back ? 'data-back' : ''}>
        <button class="seek" data-jump="${num(c.start)}" title="Play from here"><span class="when">${svg('play', 10)}${esc(mmss(this.filmTime(num(c.start), removed)))}<span class="tag ${reason}">${esc(REASONS[reason][0])}</span>${c.back ? '<span class="tag kept">kept</span>' : ''}</span>${said}</button>
        <button class="restore" data-restore="${num(c.start)}" data-end="${num(c.end)}" data-to="${c.back ? 'cut' : 'back'}" aria-label="${esc(c.back ? `Cut ${what} again` : `Keep ${what} in the video`)}">${c.back ? 'Cut again' : `${svg('undo', 13)} Keep`}</button>
      </div>`;
    }).join('');
    const saved = Math.max(0, Math.round(num(r?.duration_before) - num(r?.duration_after)));
    return `<div class="steps review">
      <div class="rv-head"><button class="back" data-review-back aria-label="Back to all steps">${svg('back', 16)} Cuts</button><span class="count">${esc(plural(removed.length, 'cut'))} · −${saved}s</span></div>
      <div class="${s.busy ? 'locked' : ''}" ${s.busy ? 'inert' : ''}>
        <div class="rv-top"><p class="hint">Click a cut to hear it. Keep puts it back in your video.</p>${map}${filters}${order}</div>
        <div class="cutlist">${list}${fold}</div>
      </div>
    </div>`;
  }

  lookBody(m) {
    const s = this.state;
    const preset = presetOf(m.look);
    const strength = Math.max(0, Math.min(100, Math.round(num(m.look?.strength, 100))));
    const ids = ['original', ...this.lookOrder];
    const tiles = ids.map((id) => {
      const on = id === 'original' ? !m.look?.on : Boolean(m.look?.on) && preset === id;
      const img = s.stills?.[id];
      const name = id === 'original' ? 'Original' : (this.lookNames[id] ?? id);
      const pending = on && s.busy && s.intent === 'Applying your look';
      return `<button class="look" data-look="${esc(id)}" aria-pressed="${on}"${pending ? ' data-pending aria-busy="true"' : ''} title="${esc(name)}">${img ? `<img src="${img}" alt="" decoding="async">` : (s.stillsError ? '' : '<div class="shimmer"></div>')}<span>${esc(name)}</span><b class="tick">${svg('check', 11)}</b></button>`;
    }).join('');
    return `<div class="label">On your footage</div>
      ${s.reading ? '<p class="hint reading" role="status"><span class="spin"></span>Reading your footage…</p>' : ''}
      <div class="looks">${tiles}</div>
      ${s.stillsError ? '<p class="hint">Couldn\u2019t show the looks on your footage.</p>' : ''}
      <label class="strength needs-on">Strength <input type="range" min="0" max="100" step="5" value="${strength}" data-strength aria-label="Look strength"><output>${strength}%</output></label>
      ${s.applied ? `<label class="opt needs-on"><span><b>Fix face color</b><small>Grades your skin apart from the room</small></span><input type="checkbox" class="vh" role="switch" data-face-color ${m.look?.faceColor ? 'checked' : ''}><span class="sw-vis" aria-hidden="true"></span></label>` : ''}`;
  }

  captionsBody(m) {
    const s = this.state;
    const frame = s.stills?.[m.look?.on ? presetOf(m.look) ?? 'original' : 'original'] ?? s.stills?.original;
    const bg = frame ? `style="background-image:url('${frame}')"` : '';
    const sample = { quiet: 'this is how it works', bold: 'this is <em>how</em> it works', boxed: 'this is how it works' };
    return `<div class="caps needs-on">${[['quiet', 'Quiet'], ['bold', 'Bold'], ['boxed', 'Boxed']].map(([id, n]) => `<button class="cap" data-cap="${id}" aria-pressed="${m.captions?.style === id}" ${bg}><q class="${id}">${sample[id]}</q><span>${n}</span></button>`).join('')}</div>`;
  }

  brollBody(m) {
    const sources = Array.isArray(m.broll?.sources) ? m.broll.sources : [];
    return `<div class="label">How much</div>
      <div class="seg needs-on">${[['few', 'A few'], ['lots', 'Lots']].map(([val, n]) => `<button aria-pressed="${m.broll?.amount === val}" data-amount="${val}">${n}</button>`).join('')}</div>
      <div class="label">From</div>
      <div class="chips needs-on">${[['folder', 'Your clips'], ['web', 'The web'], ['generated', 'Made for you']].map(([val, n]) => `<button aria-pressed="${sources.includes(val)}" data-src="${val}">${n}</button>`).join('')}</div>
      <button class="ask" data-ask>${svg('spark', 14)} Add B-roll now</button>`;
  }

  /* the Look panel open: the takes its looks are fitted to measured meanwhile (POST look-read, asked every second while
     it stays open; the server stops it once it is not asked, or at once when the panel closes), so a look picked is
     only fitted; said in the panel while it reads */
  syncReading() {
    const s = this.state;
    const want = this.isConnected && s.opened === 'look' && Boolean(s.draft) && !s.review && !s.transcript ? s.clipId ?? '' : null;
    if (want === this.readingFor) return;
    clearInterval(this.readTimer);
    this.readTimer = null;
    const was = this.readingFor;
    this.readingFor = want;
    /* each opening its own: what an earlier one is told late never touches this one */
    const opening = this.readingOpening = (this.readingOpening ?? 0) + 1;
    const mine = () => this.readingOpening === opening;
    if (s.reading) { s.reading = false; queueMicrotask(() => this.draw()); }
    if (want == null) {
      if (was != null) void this.api.post(`projects/${encodeURIComponent(this.projectId)}/look-read`, { stop: true }).catch(() => {});
      return;
    }
    const ask = () => void this.api.post(`projects/${encodeURIComponent(this.projectId)}/look-read`, want ? { clipId: want } : {}).then((got) => {
      if (!mine()) return;
      const now = Boolean(got?.reading);
      if (!now) { clearInterval(this.readTimer); this.readTimer = null; }
      if (now !== Boolean(s.reading)) { s.reading = now; this.draw(); }
    }, () => { if (mine()) { clearInterval(this.readTimer); this.readTimer = null; } });
    ask();
    this.readTimer = setInterval(ask, 1000);
  }

  draw() {
    this.syncReading();
    const s = this.state, m = s.draft, r = s.applied ? s.report : null;
    /* a reel that was not made says so, even with nothing on the timeline */
    const reelFailed = ['reel', 'launch'].includes(s.operation) && Boolean(s.error) && !s.busy;
    const launchFailed = s.operation === 'launch' && Boolean(s.error) && !s.busy;
    const empty = s.problem === 'empty' && !s.busy && !reelFailed;
    const unpicked = s.problem === 'ambiguous' && !s.clipId && !s.busy;
    /* made from a reel and not cut by Auto Cut since: the reel's summary leads, a clip can still be picked and cut */
    const reelMade = Boolean(s.reel) && !s.applied;
    const reelRun = s.busy && s.operation === 'reel';
    const launchRun = s.busy && s.operation === 'launch';
    const likeRun = s.busy && s.operation === 'like-video';
    let body;
    if (!s.loaded || !m) body = '<div class="empty"><span class="spin" style="display:inline-block"></span></div>';
    else if (empty) body = '<div class="empty"><b>No footage yet</b>Drop a clip on the timeline.</div>';
    else {
      const removed = Array.isArray(r?.removed) ? r.removed : [];
      const preset = presetOf(m.look);
      const pace = PACES.find(([val]) => val === m.cuts?.pace)?.[1] ?? 'Natural';
      const summaries = {
        /* a word or two each: the card above says how many cuts and how much shorter; the row opens for the rest */
        cuts: !m.cuts?.on ? 'Off' : r ? `${pace}` : `${pace} pace`,
        look: m.look?.on ? `${this.lookNames[preset] ?? 'Custom'}` : 'Off',
        captions: m.captions?.on ? `${({ quiet: 'Quiet', bold: 'Bold', boxed: 'Boxed' }[m.captions?.style] ?? 'On')}` : 'Off',
        mirror: m.mirror?.on ? 'Flipped' : 'Off',
        sound: m.sound?.on ? `Music ${(MUSIC.find(([val]) => val === m.sound.music)?.[1] ?? 'Medium').toLowerCase()}` : 'Off',
        sfx: m.sfx?.on ? 'A few, on the moments' : 'Off',
        broll: m.broll?.on ? (m.broll?.amount === 'lots' ? 'Lots' : 'A few') : 'Off',
        brollstyle: s.brollStyles?.find((x) => x.id === (s.brollStyle ?? 'notebook'))?.name ?? 'Notebook',
      };
      const mods = [
        ['cuts', 'Cuts', this.cutsBody(m, r)],
        ['look', 'Look', this.lookBody(m)],
        ['captions', 'Captions', this.captionsBody(m)],
        ['mirror', 'Mirror', ''],
        ['sound', 'Sound', `<p class="hint">Your voice is evened out and kept on top. Music sits under it at this level.</p><div class="label">Music volume</div><div class="seg needs-on" role="group" aria-label="Music volume">${MUSIC.map(([value, title]) => `<button data-music="${value}" aria-pressed="${m.sound?.music === value}">${title}</button>`).join('')}</div>`],
        ['sfx', 'Sound effects', ''],
        /* always on: no switch, only the look picked */
        ['brollstyle', 'B-roll style', this.brollStyleBody()],
      ].map(([key, title, inner]) => `<section class="mod" ${m[key]?.on || key === 'brollstyle' ? 'data-on' : ''} ${s.opened === key ? 'data-open' : ''}>
        <div class="row">
          ${inner ? `<button class="disc" data-open-row="${key}" aria-expanded="${s.opened === key}">` : '<div class="disc">'}
            <span class="ico">${svg(key, 16)}</span>
            <span class="t"><b>${esc(title)}</b><small>${esc(summaries[key])}</small></span>
            <span class="caret" ${inner ? '' : 'style="visibility:hidden"'}>${svg('chev', 14)}</span>
          ${inner ? '</button>' : '</div>'}
          ${key === 'brollstyle' ? '' : `<button class="sw" role="switch" aria-label="${esc(title)}" title="${m[key]?.on ? 'Turn off' : 'Turn on'}" aria-checked="${Boolean(m[key]?.on)}" data-sw="${key}"></button>`}
        </div>
        <div class="body">${inner}</div>
      </section>`).join('');
      const pick = s.clips.length > 1 && !reelRun && !launchRun && !likeRun && !reelFailed ? `<label class="pick clip-pick"><span>Clip</span><select data-clip aria-label="Clip to cut"><option value="">Choose…</option>${s.clips.map((c) => `<option value="${esc(c.id)}" ${c.id === s.clipId ? 'selected' : ''}>${esc(String(c.src ?? c.id).split('/').pop())}</option>`).join('')}</select>${svg('chev', 12)}</label>` : '';
      /* the review opens in place of the steps, while there is a cut to review */
      const reviewing = s.review && !unpicked && this.allCuts(r).length > 0;
      if (!reviewing) s.review = false;
      const reading = s.transcript && !unpicked && Boolean(r);
      if (!reading) s.transcript = false;
      /* a reel not made on an empty timeline: only what went wrong, nothing to cut yet */
      const steps = reelFailed && s.problem === 'empty' ? '' : reading ? this.transcriptHtml(r) : reviewing ? this.reviewHtml(r) : `<div class="steps${s.busy ? ' locked' : ''}" ${s.busy ? 'inert' : ''}>${mods}</div>`;
      const pickNote = !unpicked ? '' : reelMade ? '<p class="locked-note">To cut one clip on its own, pick it above.</p>' : '<div class="empty"><b>Pick a clip above</b></div>';
      if ((s.busy || !s.music) && this.listening) this.stopListening();
      body = `${this.headHtml()}${s.busy ? '' : this.musicHtml()}${pick}${pickNote}${s.busy ? `<p class="locked-note">${reelRun ? 'Available when your reel is made' : launchRun ? 'Available when your launch film is made' : likeRun ? 'Available when your video is made' : 'Available when the cut finishes'}</p>` : ''}${steps}`;
    }
    const canRun = Boolean(m) && !s.busy && !empty && !unpicked;
    let foot = '';
    if (m && !empty) {
      if (s.error && !s.busy && (!r || launchFailed)) foot = '';
      /* the cut's clips changed by hand on the timeline: a choice, not a dead end */
      else if (s.error && !s.busy && /changed this cut on the timeline/i.test(s.error)) foot = `<span class="state err">You edited this cut on the timeline</span><button class="go" data-replace>Apply anyway</button>`;
      else if (s.error && !s.busy) foot = `<span class="state err">${esc(s.error)}</span><button class="quiet-btn" data-go>${svg('refresh', 14)} Try again</button>`;
      else if (s.busy) foot = `<span class="state"><span class="spin"></span>${reelRun ? 'Making your reel…' : launchRun ? 'Making your launch film…' : likeRun ? 'Making your video…' : s.applied ? 'Updating…' : 'Cutting…'}</span><button class="quiet-btn" data-stop title="Stop the AI edit. What it finished is kept">Stop</button>`;
      else if (s.stopped && !s.applied && !reelMade) foot = `<span class="state">Stopped</span><button class="go" data-go ${canRun ? '' : 'disabled'}>${svg('cuts', 15)} Pick up where it stopped</button>`;
      else if (reelMade) foot = `<span class="state ok">${svg('check', 14)} Reel made</span>${canRun ? `<button class="quiet-btn" data-go title="Cut ums and pauses from this clip">${svg('cuts', 14)} Cut this clip</button>` : ''}`;
      else if (!s.applied) foot = `<button class="go wide" data-go ${canRun ? '' : 'disabled'}>${svg('cuts', 15)} Cut my video</button>`;
      else if (s.edited) foot = '<span class="state"><span class="spin"></span>Applying…</span>';
      else foot = `<span class="state ok">${svg('check', 14)} Up to date</span><button class="quiet-btn" data-go title="Cut the video again from the start">${svg('refresh', 14)} Cut again</button>`;
    }
    const keep = this.toTop ? 0 : this.root.querySelector('.scroll')?.scrollTop ?? 0;
    this.toTop = false;
    /* keyboard focus kept across the redraw (a mouse click leaves no ring behind) */
    const focused = this.root.activeElement?.matches?.(':focus-visible') ? this.root.activeElement : null;
    const focusKey = focused ? [...focused.attributes].filter((a) => a.name.startsWith('data-')).map((a) => `[${a.name}="${window.CSS.escape(a.value)}"]`).join('') : '';
    /* and where the caret was, typing in the search */
    const caret = focused?.tagName === 'INPUT' ? [focused.selectionStart, focused.selectionEnd] : null;
    this.root.innerHTML = `<style>${CSS}</style><div class="wrap"><div class="scroll">${body}</div>${foot ? `<div class="foot">${foot}</div>` : ''}</div>`;
    const scroll = this.root.querySelector('.scroll');
    if (scroll) scroll.scrollTop = keep;
    this.wire();
    if (focusKey) {
      const el = this.root.querySelector(focusKey);
      el?.focus({ preventScroll: true });
      if (caret && el?.tagName === 'INPUT') { try { el.setSelectionRange(caret[0], caret[1]); } catch { /* not a text field */ } }
    }
    /* the search lit again in the words drawn anew */
    if (s.transcript) this.find();
  }

  wire() {
    const s = this.state;
    const $$ = (q) => [...this.root.querySelectorAll(q)];
    const removed = () => (Array.isArray(s.report?.removed) ? s.report.removed : []);
    $$('[data-go]').forEach((b) => b.addEventListener('click', () => { s.stopped = false; void this.run(s.applied ? null : 'Cut done'); }));
    $$('[data-stop]').forEach((b) => b.addEventListener('click', () => {
      b.disabled = true;
      this.forgetStopped();
      void this.api.post(`projects/${encodeURIComponent(this.projectId)}/stop`, {}).catch(() => { b.disabled = false; });
    }));
    this.root.querySelector('[data-reel-again]')?.addEventListener('click', () => this.reelAgain());
    $$('[data-mplay]').forEach((b) => b.addEventListener('click', () => this.listen(b.dataset.mplay)));
    $$('[data-muse]').forEach((b) => b.addEventListener('click', () => void this.useMusic(b.dataset.muse)));
    this.root.querySelector('[data-launch-again]')?.addEventListener('click', () => this.launchAgain());
    $$('[data-replace]').forEach((b) => b.addEventListener('click', () => { this.replaceEdits = true; s.error = null; void this.run(null); }));
    this.root.querySelector('[data-save]')?.addEventListener('click', () => this.saveRecipe());
    this.root.querySelector('[data-recipe]')?.addEventListener('change', (e) => this.pickRecipe(e.target.value));
    this.root.querySelector('[data-clip]')?.addEventListener('change', (e) => {
      clearTimeout(this.timer); clearTimeout(this.previewTimer); this.pending = false;
      Object.assign(s, { clipId: e.target.value || null, applied: false, report: null, stillsKey: null, edited: false, draft: null, error: null });
      void this.load();
    });
    this.root.querySelector('[data-ask]')?.addEventListener('click', () => this.askBroll());
    this.root.querySelector('[data-setup]')?.addEventListener('click', () => openSettings('models'));
    $$('[data-open-row]').forEach((row) => row.addEventListener('click', () => {
      s.opened = s.opened === row.dataset.openRow ? null : row.dataset.openRow; writeSession(OPENED, s.opened ?? ''); this.draw();
    }));
    $$('[data-review]').forEach((b) => b.addEventListener('click', () => this.openReview()));
    this.root.querySelector('[data-review-back]')?.addEventListener('click', (e) => this.closeReview(e.detail === 0));
    $$('[data-transcript]').forEach((b) => b.addEventListener('click', () => this.openTranscript()));
    this.root.querySelector('[data-tx-back]')?.addEventListener('click', (e) => this.closeTranscript(e.detail === 0));
    this.root.querySelector('[data-tx-retry]')?.addEventListener('click', () => void this.loadWords(true));
    /* the transcript's search: lit as it is typed, Enter goes to the next match and plays it, Esc empties it */
    const search = this.root.querySelector('[data-tx-search]');
    const clearSearch = () => { s.txQuery = ''; s.txHit = -1; if (search) search.value = ''; this.find(); };
    search?.addEventListener('input', () => { s.txQuery = search.value; s.txHit = -1; this.find(true); });
    search?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); this.findStep(e.shiftKey); }
      /* Esc empties the search first; an empty one leaves the transcript (the panel's own Esc) */
      else if (e.key === 'Escape' && search.value) { e.preventDefault(); e.stopPropagation(); clearSearch(); }
    });
    this.root.querySelector('[data-tx-clear]')?.addEventListener('click', (e) => { e.preventDefault(); clearSearch(); search?.focus(); });
    /* the transcript: one listener for all its words (a long take has thousands) */
    const tx = this.root.querySelector('[data-tx]');
    if (tx) {
      if (s.txAt != null) tx.querySelector(`[data-t="${s.txAt}"]`)?.classList.add('at');
      const act = (target) => {
        /* a paragraph's time: played from */
        const time = target.closest('[data-tx-time]');
        if (time) { this.seek(Number(time.dataset.txTime)); return; }
        const cut = target.closest('[data-cut]');
        if (cut) { this.restore(Number(cut.dataset.cut), Number(cut.dataset.end), !cut.classList.contains('putback')); return; }
        const word = target.closest('[data-t]');
        if (!word) return;
        tx.querySelector('.w.at')?.classList.remove('at');
        word.classList.add('at');
        s.txAt = word.dataset.t;
        this.seek(this.filmTime(Number(word.dataset.t), removed()));
      };
      tx.addEventListener('click', (e) => { if (e.target instanceof Element) act(e.target); });
      tx.addEventListener('keydown', (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target instanceof Element && e.target.matches('[data-cut]')) { e.preventDefault(); act(e.target); }
      });
    }
    $$('[data-spot]').forEach((b) => b.addEventListener('click', () => this.seek(Number(b.dataset.spot))));
    this.root.querySelector('[data-custom-open]')?.addEventListener('click', () => { this.state.customOpen = !this.state.customOpen; this.draw(); });
    this.root.querySelector('[data-custom-cancel]')?.addEventListener('click', () => { this.state.customOpen = false; this.draw(); });
    const keepDraft = () => {
      const d = (this.state.customDraft ??= {});
      d.prompt = this.root.querySelector('[data-custom-words]')?.value ?? d.prompt;
      d.link = this.root.querySelector('[data-custom-link]')?.value ?? d.link;
    };
    this.root.querySelector('[data-custom-words]')?.addEventListener('input', keepDraft);
    this.root.querySelector('[data-custom-link]')?.addEventListener('input', keepDraft);
    this.root.querySelector('[data-custom-image]')?.addEventListener('click', () => this.root.querySelector('[data-custom-file]')?.click());
    this.root.querySelector('[data-custom-file]')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      keepDraft();
      this.state.customDraft.image = file;
      this.state.customDraft.imageName = file.name;
      this.draw();
    });
    this.root.querySelector('[data-custom-form]')?.addEventListener('submit', (e) => { e.preventDefault(); keepDraft(); void this.makeCustomStyle(); });
    $$('[data-broll-style]').forEach((b) => {
      b.addEventListener('click', () => void this.pickBrollStyle(b.dataset.brollStyle));
      b.addEventListener('pointerenter', () => this.showStyle(b));
      b.addEventListener('pointerleave', () => this.showStyle(null));
      b.addEventListener('focus', () => this.showStyle(b));
      b.addEventListener('blur', () => this.showStyle(null));
    });
    $$('[data-sw]').forEach((b) => b.addEventListener('click', () => this.change(b.dataset.sw, { on: b.getAttribute('aria-checked') !== 'true' })));
    $$('[data-pace]').forEach((b) => b.addEventListener('click', () => { if (s.draft?.cuts?.pace !== b.dataset.pace || !s.draft?.cuts?.on) this.change('cuts', { pace: b.dataset.pace, on: true }); }));
    this.root.querySelector('[data-retakes]')?.addEventListener('change', (e) => this.change('cuts', { retakes: e.target.checked }));
    $$('[data-filter]').forEach((b) => b.addEventListener('click', () => { s.filter = b.dataset.filter; this.draw(); }));
    $$('[data-next]').forEach((b) => b.addEventListener('click', () => {
      const key = b.dataset.next;
      if (key === 'export') { window.dispatchEvent(new CustomEvent('promptcut:ask-export', { detail: { projectId: this.projectId } })); return; }
      s.opened = key; writeSession(OPENED, key);
      const m = s.draft ?? {};
      /* turned on as the recipe would have it, when the draft never had one (a look file of the person's own kept) */
      const first = {
        look: m.look?.path ? {} : { preset: m.look?.preset ?? 'clean-natural' },
        captions: { style: m.captions?.style ?? 'quiet' },
      }[key] ?? {};
      this.change(key, { ...first, on: true });
    }));
    $$('[data-skip]').forEach((b) => b.addEventListener('click', () => { s.skipped = [...s.skipped, b.dataset.skip]; this.draw(); }));
    $$('[data-sort]').forEach((b) => b.addEventListener('click', () => { s.sort = b.dataset.sort; this.draw(); }));
    $$('[data-show-short]').forEach((b) => b.addEventListener('click', () => { s.showShort = !s.showShort; this.draw(); }));
    /* a cut's join heard from a moment before it; one brought back is shown where it plays again */
    $$('[data-jump]').forEach((b) => b.addEventListener('click', () => {
      const at = this.filmTime(Number(b.dataset.jump), removed());
      this.seek(at - 1.5);
    }));
    $$('[data-restore]').forEach((b) => b.addEventListener('click', () => this.restore(Number(b.dataset.restore), Number(b.dataset.end), b.dataset.to === 'back')));
    $$('[data-look]').forEach((tile) => {
      const id = tile.dataset.look;
      tile.addEventListener('click', () => {
        if (id === 'original') this.change('look', { on: false }, true);
        else this.change('look', { on: true, preset: id, path: null, strength: presetOf(s.draft?.look) === id ? num(s.draft.look.strength, DEFAULT_STRENGTH[id] ?? 85) : DEFAULT_STRENGTH[id] ?? 85 }, true);
      });
      tile.addEventListener('pointerenter', () => { if (s.stills) void this.hoverLook(tile, id); });
      tile.addEventListener('pointerleave', () => this.leaveLook(tile));
    });
    const strength = this.root.querySelector('[data-strength]');
    /* dragged: the look's own LUT drawn at that share of its strength on the picture as it goes (nothing made); let go
       of: the look fitted at that strength put on, at once */
    const amount = (value) => window.dispatchEvent(new CustomEvent('promptcut:look-amount', { detail: { projectId: this.projectId, owner: s.clipId, amount: value } }));
    strength?.addEventListener('input', () => {
      strength.nextElementSibling.textContent = `${strength.value}%`;
      const was = num(this.filmModules?.look?.strength, 0);
      if (s.applied && this.filmModules?.look?.on && was > 0) amount(Number(strength.value) / was);
    });
    strength?.addEventListener('change', () => {
      const p = presetOf(s.draft?.look);
      this.change('look', { strength: Number(strength.value), ...(p && this.lookNames[p] ? { preset: p } : {}) }, true);
    });
    this.root.querySelector('[data-face-color]')?.addEventListener('change', (e) => this.change('look', { on: true, faceColor: e.target.checked }, true));
    $$('[data-music]').forEach((b) => b.addEventListener('click', () => this.change('sound', { music: b.dataset.music })));
    $$('[data-cap]').forEach((b) => b.addEventListener('click', () => this.change('captions', { style: b.dataset.cap, on: true })));
    $$('[data-amount]').forEach((b) => b.addEventListener('click', () => this.change('broll', { amount: b.dataset.amount, on: true })));
    $$('[data-src]').forEach((b) => b.addEventListener('click', () => {
      const now = Array.isArray(s.draft?.broll?.sources) ? s.draft.broll.sources : [];
      const id = b.dataset.src;
      this.change('broll', { sources: now.includes(id) ? now.filter((x) => x !== id) : [...now, id] });
    }));
  }
}
