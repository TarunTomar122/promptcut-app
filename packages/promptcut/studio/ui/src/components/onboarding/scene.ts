/**
 * The first run's little editor: the sample take playing in a monitor over a timeline, edited in front of the person.
 * It is a show, not the app's pipeline: the cut it makes is the one the app made of this take (take.ts), played by
 * skipping what was cut. Onboarding.tsx renders its skeleton once (EditorFrame, never re-rendered) and this drives it.
 */
import { CUTS, LAST_SENTENCE as LAST, LINES, TAKE_SECONDS, WORDS, fmt, type Cut } from './take';

type Styles = Record<string, string>;
export type Overlay = { start: number; end: number; image?: string; card?: string; el?: HTMLElement };
export type Phase = 'cuts' | 'voice' | 'look' | 'captions' | 'music';
const sleep = (ms: number) => new Promise<void>((done) => { window.setTimeout(done, ms); });
const LABEL = 76;

export class Scene {
  private q = <T extends HTMLElement>(name: string) => this.root.querySelector<T>(`[data-x="${name}"]`)!;
  private video: HTMLVideoElement;
  private segs: { start: number; end: number; el: HTMLElement }[] = [];
  private cuts: Cut[] = [];
  private overlays: Overlay[] = [];
  private mode: 'raw' | 'cut' = 'raw';
  private captions = false;
  private frame = 0;
  private run = 0;
  private pps = 20;
  private resize: ResizeObserver;
  private durShown = TAKE_SECONDS;
  private sel: { a: number; b: number } | null = null;
  playing = false;

  constructor(private root: HTMLElement, private s: Styles, poster: string) {
    this.video = this.q<HTMLVideoElement>('video');
    const clip = this.q('clip');
    const edges = [...new Set([0, TAKE_SECONDS, ...[...CUTS, LAST].flatMap((c) => [c.start, c.end])])].sort((a, b) => a - b);
    for (let i = 0; i + 1 < edges.length; i++) {
      const el = document.createElement('i');
      el.className = s.seg!;
      el.style.backgroundImage = `url(${poster})`;
      clip.append(el);
      this.segs.push({ start: edges[i]!, end: edges[i + 1]!, el });
    }
    this.resize = new ResizeObserver(() => this.layout());
    this.resize.observe(this.q('videoLane'));
    this.layout();
  }

  /* ---------- time ---------- */
  private gone = (start: number, end: number) => this.cuts.some((c) => c.start <= start + 1e-3 && c.end >= end - 1e-3);
  private inCut = (t: number) => this.cuts.find((c) => t >= c.start && t < c.end - 0.02);
  /** Seconds of the cut before raw time `t`. */
  private cutTime = (t: number) => t - this.cuts.reduce((sum, c) => sum + Math.max(0, Math.min(t, c.end) - c.start), 0);
  total = () => this.cutTime(TAKE_SECONDS);
  private rawTime(t: number) {
    let left = t;
    for (const seg of this.segs) {
      if (this.gone(seg.start, seg.end)) continue;
      const len = seg.end - seg.start;
      if (left <= len) return seg.start + left;
      left -= len;
    }
    return TAKE_SECONDS;
  }
  private x = (t: number) => (this.mode === 'cut' ? this.cutTime(t) : t) * this.pps;

  /* ---------- drawing ---------- */
  private layout() {
    const lane = this.q('videoLane');
    this.pps = Math.max(8, lane.clientWidth / TAKE_SECONDS);
    this.sync();
  }
  private sync() {
    let at = 0;
    for (const seg of this.segs) {
      const shown = this.mode === 'raw' || !this.gone(seg.start, seg.end);
      seg.el.style.width = `${shown ? (seg.end - seg.start) * this.pps : 0}px`;
      seg.el.style.backgroundPosition = `${-at}px center`;
      if (shown) at += (seg.end - seg.start) * this.pps;
    }
    const width = `${(this.mode === 'cut' ? this.total() : TAKE_SECONDS) * this.pps}px`;
    this.root.querySelectorAll<HTMLElement>('[data-fit]').forEach((el) => { el.style.width = width; });
    for (const o of this.overlays) {
      if (!o.el) continue;
      o.el.style.left = `${this.x(o.start)}px`;
      o.el.style.width = `${Math.max(6, this.x(o.end) - this.x(o.start))}px`;
    }
    if (this.sel) this.drawSel();
  }
  show(track: 'video' | 'voice' | 'captions' | 'broll' | 'music') {
    this.root.querySelector(`[data-t="${track}"]`)?.classList.add(this.s.in!);
  }
  status(text: string, state: 'work' | 'done' | 'idle' = 'work') {
    const el = this.q('status');
    el.dataset.state = state;
    el.querySelector('b')!.textContent = text;
  }
  private duration(to: number, ms = 0) {
    const el = this.q('dur');
    const from = this.durShown;
    this.durShown = to;
    if (!ms) { el.textContent = fmt(to); return; }
    const t0 = performance.now();
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / ms);
      el.textContent = fmt(from + (to - from) * p);
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /* ---------- playback ---------- */
  play(from = 0) {
    this.playing = true;
    this.video.currentTime = this.mode === 'cut' ? this.rawTime(from) : from;
    void this.video.play().catch(() => {});
    cancelAnimationFrame(this.frame);
    const tick = () => {
      this.tick();
      this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }
  setMuted(muted: boolean) { this.video.muted = muted; }
  pause() {
    this.playing = false;
    cancelAnimationFrame(this.frame);
    this.video.pause();
  }
  private tick() {
    const v = this.video;
    let t = v.currentTime;
    if (this.mode === 'cut') {
      const end = this.rawTime(this.total() - 0.05);
      if (t >= end || v.ended) { t = this.rawTime(0); v.currentTime = t; }
      for (let skip = this.inCut(t); skip; skip = this.inCut(t)) { t = skip.end; v.currentTime = t; }
    } else if (v.ended || t >= TAKE_SECONDS - 0.05) { t = 0; v.currentTime = 0; void v.play().catch(() => {}); }
    const head = this.q('playhead');
    head.classList.add(this.s.in!);
    head.style.left = `${LABEL + this.x(t)}px`;
    this.drawCaption(t);
    this.drawOverlay(t);
  }
  private drawCaption(t: number) {
    const el = this.q('caption');
    if (!this.captions || this.overlays.some((o) => o.card && t >= o.start && t < o.end)) { el.textContent = ''; return; }
    const line = LINES.find(([a, b], i) => t >= WORDS[a]![1] - 0.1 && (t < WORDS[b]![2] + 0.3 || (LINES[i + 1] ? t < WORDS[LINES[i + 1]![0]]![1] - 0.1 : true)));
    if (!line) { el.textContent = ''; return; }
    const words = WORDS.slice(line[0], line[1] + 1).filter(([, a, b]) => !this.gone(a, b));
    el.innerHTML = words.map(([w, a]) => `<span class="${a <= t ? this.s.said : ''}">${w}</span>`).join(' ');
  }
  private drawOverlay(t: number) {
    const on = this.overlays.find((o) => t >= o.start && t < o.end);
    const img = this.q<HTMLImageElement>('overlay');
    const card = this.q('card');
    if (on?.image) { if (!img.src.endsWith(on.image)) img.src = on.image; img.dataset.on = ''; } else delete img.dataset.on;
    if (on?.card) { card.textContent = on.card; card.dataset.on = ''; } else delete card.dataset.on;
  }

  /* ---------- the first cut ---------- */
  /** The cut, step by step, as the app makes one. `phase` ticks the checklist. Ends early if stopped. */
  async cut(phase: (p: Phase, state: 'work' | 'ok') => void, transcript: HTMLElement): Promise<boolean> {
    const id = ++this.run;
    const live = () => id === this.run;
    this.reset();
    transcript.textContent = '';
    const words = WORDS.map(([w, a, b]) => {
      const span = document.createElement('span');
      span.textContent = w;
      const cut = CUTS.find((c) => a >= c.start - 0.05 && b <= c.end + 0.05);
      if (cut) span.className = this.s.cutWord!;
      transcript.append(span, ' ');
      return { span, cut };
    });
    this.show('video');
    this.status('Listening to the take');
    this.play(0);
    const scan = this.q('scan');
    scan.dataset.on = '';
    words.forEach(({ span }, i) => window.setTimeout(() => live() && span.classList.add(this.s.heard!), (i / words.length) * 2400));
    await sleep(2600); if (!live()) return false;
    delete scan.dataset.on;
    this.status('Finding ums and retakes');
    phase('cuts', 'work');
    for (const [i, cut] of CUTS.entries()) {
      for (const seg of this.segs) if (seg.start >= cut.start - 1e-3 && seg.end <= cut.end + 1e-3) seg.el.classList.add(this.s.marked!);
      for (const w of words) if (w.cut === cut) w.span.classList.add(this.s.struck!);
      this.q('found').textContent = `${i + 1} found`;
      await sleep(420); if (!live()) return false;
    }
    await sleep(500); if (!live()) return false;
    this.status('Cutting');
    const t = this.cutTime(this.video.currentTime);
    this.cuts = [...CUTS];
    this.mode = 'cut';
    this.sync();
    this.video.currentTime = this.rawTime(Math.min(t, this.total() - 1));
    for (const w of words) if (w.cut) w.span.classList.add(this.s.gone!);
    this.duration(this.total(), 800);
    this.q('found').textContent = `${(TAKE_SECONDS - this.total()).toFixed(1)} s out`;
    await sleep(1100); if (!live()) return false;
    phase('cuts', 'ok');
    this.status('Cleaning your voice'); phase('voice', 'work'); this.show('voice');
    await sleep(700); if (!live()) return false;
    this.q('voiceWave').dataset.clean = '';
    await sleep(600); if (!live()) return false;
    phase('voice', 'ok');
    this.status('Grading the colour'); phase('look', 'work');
    await sleep(400); if (!live()) return false;
    this.q('monitor').dataset.graded = '';
    await sleep(700); if (!live()) return false;
    phase('look', 'ok');
    this.status('Writing captions'); phase('captions', 'work'); this.show('captions');
    this.captions = true;
    await sleep(1000); if (!live()) return false;
    phase('captions', 'ok');
    this.status('Mixing music'); phase('music', 'work'); this.show('music');
    await sleep(900); if (!live()) return false;
    phase('music', 'ok');
    this.status('First cut ready', 'done');
    return true;
  }

  /** Straight to the finished first cut (the chat step starts here). */
  finished() {
    this.run++;
    this.root.dataset.instant = '';
    this.cuts = [...CUTS];
    this.mode = 'cut';
    this.captions = true;
    (['video', 'voice', 'captions', 'broll', 'music'] as const).forEach((t) => this.show(t));
    this.q('voiceWave').dataset.clean = '';
    this.q('monitor').dataset.graded = '';
    this.sync();
    this.duration(this.total());
    this.status('First cut', 'done');
    void this.root.offsetWidth;
    delete this.root.dataset.instant;
    this.play(0);
  }

  private reset() {
    this.cuts = [];
    this.mode = 'raw';
    this.captions = false;
    this.overlays.forEach((o) => o.el?.remove());
    this.overlays = [];
    this.root.querySelectorAll(`.${this.s.in}`).forEach((el) => el.classList.remove(this.s.in!));
    this.segs.forEach((seg) => seg.el.classList.remove(this.s.marked!));
    delete this.q('voiceWave').dataset.clean;
    delete this.q('monitor').dataset.graded;
    this.durShown = TAKE_SECONDS;
    this.duration(TAKE_SECONDS);
    this.q('found').textContent = '';
    this.sync();
  }

  /* ---------- the chat's edits ---------- */
  /** Drag across the timeline to mark a moment (cut time, seconds). */
  selectable(onSelect: (range: { a: number; b: number }) => void) {
    const hit = this.q('hit');
    hit.dataset.on = '';
    let from: number | null = null;
    const at = (e: PointerEvent) => Math.max(0, Math.min(this.total(), (e.clientX - hit.getBoundingClientRect().left) / this.pps));
    hit.onpointerdown = (e) => {
      from = at(e);
      hit.setPointerCapture(e.pointerId);
      this.q('ghost').dataset.off = '';
      this.select(from, from);
    };
    hit.onpointermove = (e) => {
      if (from === null) return;
      const to = at(e);
      this.select(Math.min(from, to), Math.max(from, to));
      this.video.currentTime = this.rawTime(to);
    };
    hit.onpointerup = () => {
      if (from === null || !this.sel) return;
      from = null;
      /* a click: a few seconds around it */
      if (this.sel.b - this.sel.a < 1) this.select(Math.max(0, this.sel.a - 2), Math.min(this.total(), this.sel.a + 2));
      onSelect(this.sel!);
    };
  }
  select(a: number, b: number) { this.sel = { a, b }; this.drawSel(); }
  selection() { return this.sel; }
  clearSelection() {
    this.sel = null;
    this.q('ghost').dataset.off = '';
    delete this.q('selbox').dataset.on;
  }
  private drawSel() {
    const box = this.q('selbox');
    const { a, b } = this.sel!;
    box.dataset.on = '';
    box.style.left = `${a * this.pps}px`;
    box.style.width = `${(b - a) * this.pps}px`;
    box.querySelector('span')!.textContent = `${fmt(a)} to ${fmt(b)}`;
  }

  /** Something laid over the picture for the selection (cut time), shown on the B-roll track. */
  place(range: { a: number; b: number }, what: { image?: string; card?: string }) {
    const start = this.rawTime(range.a);
    const end = this.rawTime(range.b);
    this.overlays = this.overlays.filter((o) => { const hit = o.start < end && o.end > start; if (hit) o.el?.remove(); return !hit; });
    const el = document.createElement('div');
    el.className = what.card ? `${this.s.item} ${this.s.cardItem}` : this.s.item!;
    if (what.image) el.style.backgroundImage = `url(${what.image})`;
    if (what.card) el.textContent = 'T';
    this.q('brollLane').append(el);
    const overlay: Overlay = { start, end, ...what, el };
    this.overlays.push(overlay);
    this.sync();
    void el.offsetWidth;
    el.classList.add(this.s.in!);
    this.play(Math.max(0, range.a - 0.3));
  }
  /** The last sentence cut: returns the length before and after. */
  async cutLast() {
    const before = this.total();
    for (const seg of this.segs) if (seg.start >= LAST.start - 1e-3) seg.el.classList.add(this.s.marked!);
    this.play(Math.max(0, this.cutTime(LAST.start) - 2));
    await sleep(1400);
    this.cuts = [...this.cuts, LAST];
    this.overlays = this.overlays.filter((o) => { const out = o.start >= LAST.start; if (out) o.el?.remove(); return !out; });
    this.sync();
    this.duration(this.total(), 600);
    this.play(Math.max(0, this.total() - 4));
    return { before, after: this.total() };
  }
  dispose() {
    this.run++;
    this.pause();
    this.resize.disconnect();
  }
}
