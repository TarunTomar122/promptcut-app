/**
 * The edit drawn on the timeline as Auto makes it (lib/live-edit), as if an editor were doing it by hand: a cursor
 * runs along the take as it is heard, the words dropping in under it; then goes to each cut it chose and snips it
 * (the part struck through in red, what it is: a pause, an "um", a take said twice); the captions are set down one
 * after another; the look washes across the picture; the sound is balanced; and when the film is written and the
 * timeline shows it, the cuts close up (a flash where each was) and the layer goes.
 *
 * Drawn in the timeline's content (film time across, rows down), over the rows of the clip being cut, never taking a
 * click (the timeline waits for the run as before). Times are mapped through the clip's pieces as the timeline has
 * them now, so the same cut sits over the part it takes out before the edit lands and on its seam after. Each part
 * plays at least as long as it needs to be seen; once the film is written, the rest quickly.
 */
import React from 'react';
import type { TimelineTrack } from '@promptcut/film/page';
import type { LiveCut, LiveEdit, LiveWord } from '../lib/live-edit';
import styles from './LiveEditLayer.module.css';

export type LiveRow = TimelineTrack & { top: number; height: number };

type Stage = 'listen' | 'cut' | 'captions' | 'look' | 'sound' | 'land';
/* in the order Auto takes them (the look, then the captions, then the sound) */
const ORDER: Stage[] = ['listen', 'cut', 'look', 'captions', 'sound', 'land'];
/** How long each part plays at least (ms); `cut` by its cuts, `listen` until the words are read. Written: quicker. */
const LEAST: Record<Stage, number> = { listen: 0, cut: 0, captions: 1700, look: 1400, sound: 1200, land: 0 };
const QUICK = 450;
/** The flash where each cut closed up, once the timeline shows the edit (ms). */
const FLASH = 900;
const LOOK_TINT: Record<string, string> = {
  'clean-natural': '#ffe2c4', 'golden-room': '#ff9a3c', 'teal-orange': '#1fb5b0', 'portra-film': '#ffc9a8', 'moody-night': '#3b5a8c',
  'bright-airy': '#fff3dc', 'seventies-faded': '#e0b060', 'classic-chrome': '#9fb3a8',
};

const LOOK_NAMES: Record<string, string> = {
  'clean-natural': 'Clean natural', 'golden-room': 'Golden room', 'teal-orange': 'Teal & orange', 'portra-film': 'Portra film', 'moody-night': 'Moody night', 'bright-airy': 'Bright & airy', 'seventies-faded': '70s faded', 'classic-chrome': 'Classic chrome',
};
const overlaps = (a: LiveCut, b: LiveCut) => a[0] < b[1] && b[0] < a[1];
const said = (cut: LiveCut): string => {
  const [start, end, reason, words] = cut;
  if (/retake|restart/.test(reason)) return 'Repeated take';
  if (/filler/.test(reason) && words.trim()) return `“${words.trim().replace(/[,.!?]+$/, '').split(/\s+/).slice(0, 3).join(' ')}”`;
  if (/filler/.test(reason)) return 'Filler word';
  if (/pause/.test(reason)) return `Pause ${Math.max(0.1, end - start).toFixed(1)}s`;
  return 'Cut';
};

/** The captions as a quick set of cues: words close together, up to four, never across a cut. */
function cuesOf(words: readonly LiveWord[], cuts: readonly LiveCut[]): { start: number; end: number; text: string }[] {
  const out: { start: number; end: number; text: string }[] = [];
  const cutAt = (t: number) => cuts.some((c) => t >= c[0] && t < c[1]);
  let cue: { start: number; end: number; words: string[] } | null = null;
  const flush = () => { if (cue) out.push({ start: cue.start, end: cue.end, text: cue.words.join(' ') }); cue = null; };
  for (const [start, end, text] of words) {
    if (!text || cutAt((start + end) / 2)) { flush(); continue; }
    if (cue && (start - cue.end > 0.5 || cue.words.length >= 4 || cuts.some((c) => c[0] >= cue!.end && c[0] < start))) flush();
    cue ??= { start, end, words: [] };
    cue.words.push(text);
    cue.end = end;
  }
  flush();
  return out;
}

export function LiveEditLayer({ live, rows, pxPerMs, onDone }: { live: LiveEdit; rows: readonly LiveRow[]; pxPerMs: number; onDone: () => void }) {
  /* the rows of the clip being cut: its picture and its sound */
  const targets = rows.filter((row) => row.blocks.some((b) => b.src === live.src));
  const picture = targets.find((row) => row.blocks.some((b) => b.src === live.src && b.kind === 'video')) ?? targets[0] ?? null;
  const sounds = targets.filter((row) => row.role === 'audio');
  const pieces = React.useMemo(() => (picture?.blocks ?? []).filter((b) => b.src === live.src).slice().sort((a, b) => a.startMs - b.startMs), [picture, live.src]);
  /* the clip's pieces as the timeline has them: a new set once the written edit is shown */
  const shape = pieces.map((b) => `${Math.round(b.startMs)}:${Math.round(b.endMs)}:${Math.round(b.inMs ?? 0)}`).join(',');
  /* a second of the clip (from its in point) on the film, in ms: inside one of its pieces, or the edge of the next */
  const at = React.useCallback((t: number): number => {
    const s = (live.from + t) * 1000;
    for (const b of pieces) {
      const from = b.inMs ?? 0, speed = b.speed && b.speed > 0 ? b.speed : 1;
      if (s >= from && s <= from + (b.endMs - b.startMs) * speed) return b.startMs + (s - from) / speed;
    }
    const next = pieces.find((b) => (b.inMs ?? 0) > s);
    return next ? next.startMs : pieces.at(-1)?.endMs ?? 0;
  }, [pieces, live.from]);
  const x = (t: number) => Math.round(at(t) * pxPerMs);

  const cuts = live.cuts ?? [];
  const final = live.checked ?? live.cuts ?? [];
  const pace = cuts.length ? Math.max(90, Math.min(380, 6000 / cuts.length)) : 0;
  const written = live.writtenAt != null || live.ended?.status === 'done';

  /* listening: how far the cursor has read (seconds). Before anything is heard it moves on as a guess, slowing as it
     goes; once words come, it reads them at a pace one can follow (the whole take in no less than about four seconds) */
  const [reading, setReading] = React.useState(0);
  const readRef = React.useRef(0);
  const liveRef = React.useRef(live);
  liveRef.current = live;
  const [stage, setStage] = React.useState<Stage>(live.heard == null ? 'cut' : 'listen');
  React.useEffect(() => {
    if (stage !== 'listen') return undefined;
    let raf = 0, last = performance.now();
    const tick = (time: number) => {
      const l = liveRef.current, dt = Math.min(100, time - last) / 1000;
      last = time;
      const now = Date.now();
      const heard = l.heard ?? l.length;
      const known = l.heard ? Math.min(l.length, heard + (l.stride || 0) * Math.min(1, (now - l.heardAt) / l.pace)) : 0;
      const guess = l.heard ? 0 : 0.85 * l.length * (1 - Math.exp(-(now - l.startedAt) / Math.max(8000, l.length * 200)));
      const target = Math.max(known, guess, l.cuts ? l.length : 0);
      const fastest = Math.max(4, l.length / 4);
      const next = Math.min(target, readRef.current + fastest * dt);
      if (Math.abs(next - readRef.current) > 0.02) { readRef.current = next; setReading(next); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [stage]);

  /* the written edit shown on the timeline: the clip's pieces changed since it was written. From then the rest plays quickly */
  const writtenShape = React.useRef<string | null>(null);
  if (written && writtenShape.current == null) writtenShape.current = shape;
  const shown = written && writtenShape.current !== shape;
  /* which part plays now: the next one told, once the one before has played long enough */
  const [since, setSince] = React.useState(() => Date.now());
  const [visited, setVisited] = React.useState(0);
  const ready = (s: Stage): boolean => s === 'cut' ? live.cuts != null : s === 'captions' ? live.captionsAt != null
    : s === 'look' ? live.lookAt != null : s === 'sound' ? live.soundAt != null : s === 'land' ? written : false;
  React.useEffect(() => {
    if (stage === 'land') return undefined;
    /* listening goes on until the words heard are read */
    if (stage === 'listen' && live.cuts == null) return undefined;
    if (stage === 'listen' && reading < live.length - 0.3 && !written) return undefined;
    const next = ORDER.slice(ORDER.indexOf(stage) + 1).find(ready);
    if (!next) return undefined;
    const least = stage === 'cut' ? Math.max(0, cuts.length - visited) * pace + 500 : LEAST[stage];
    const wait = Math.max(0, (shown ? Math.min(least, QUICK) : least) - (Date.now() - since));
    const timer = window.setTimeout(() => { setStage(next); setSince(Date.now()); }, wait);
    return () => window.clearTimeout(timer);
  }); // eslint-disable-line react-hooks/exhaustive-deps
  /* the cuts snipped one after another; all at once when the film is written */
  React.useEffect(() => {
    if (stage !== 'cut' || visited >= cuts.length) return undefined;
    const timer = window.setTimeout(() => setVisited((n) => (shown ? cuts.length : n + 1)), visited === 0 ? 250 : pace);
    return () => window.clearTimeout(timer);
  }, [stage, visited, cuts.length, pace, shown]);
  React.useEffect(() => { if (stage !== 'cut' && stage !== 'listen' && visited < cuts.length) setVisited(cuts.length); }, [stage, visited, cuts.length]);

  /* landed: once the timeline shows the written edit (the clip's pieces changed since it was written), a flash where
     each cut closed up, then the layer goes; never left longer than a few seconds over a film it may not match */
  const [flashing, setFlashing] = React.useState(false);
  React.useEffect(() => {
    if (stage !== 'land') return undefined;
    if (shown) { setFlashing(true); const t = window.setTimeout(onDone, FLASH); return () => window.clearTimeout(t); }
    const t = window.setTimeout(onDone, 4000);
    return () => window.clearTimeout(t);
  }, [stage, shown, onDone]);
  React.useEffect(() => {
    if (!live.ended) return undefined;
    const t = window.setTimeout(onDone, 8000);
    return () => window.clearTimeout(t);
  }, [live.ended, onDone]);

  /* the captions from their step on (the look comes before them) */
  const dressed = stage === 'captions' || stage === 'sound' || stage === 'land';
  const cues = React.useMemo(() => (dressed ? cuesOf(live.words, final).slice(0, 400) : []), [dressed, live.words, final]);
  if (!picture || !pieces.length) return null;

  const top = Math.min(...targets.map((r) => r.top));
  const bottom = Math.max(...targets.map((r) => r.top + r.height));
  const startX = x(0), endX = x(live.length);
  /* a caption row there already (the written edit shown): the captions are its; none drawn over the clip */
  const captionRow = rows.some((r) => r.captions);

  /* where the cursor is, what it says, how it moves */
  const mid = picture.top + picture.height * 0.5;
  let cursor: { left: number; top: number; label: string; ms: number; ease: string; tool?: 'cut' };
  const current = cuts[Math.min(visited, cuts.length) - 1];
  if (stage === 'listen') {
    cursor = { left: x(reading), top: picture.top + picture.height * 0.42, label: live.cuts == null && reading >= live.length - 0.5 ? 'Finding the cuts' : 'Listening', ms: 80, ease: 'linear' };
  } else if (stage === 'cut') {
    cursor = current
      ? { left: x(current[0]), top: mid, label: said(current), ms: Math.min(260, pace), ease: 'cubic-bezier(.3,.7,.2,1)', tool: 'cut' }
      : { left: startX, top: mid, label: live.cuts == null ? 'Finding the cuts' : cuts.length ? 'Cutting' : 'No cuts needed', ms: 300, ease: 'ease-out' };
  } else if (stage === 'captions') {
    cursor = { left: cues.length ? x(cues.at(-1)!.start) : endX, top: top + 6, label: 'Adding captions', ms: shown ? QUICK : LEAST.captions - 200, ease: 'cubic-bezier(.4,0,.2,1)' };
  } else if (stage === 'look') {
    cursor = { left: endX, top: picture.top + picture.height * 0.55, label: `Color · ${LOOK_NAMES[live.look ?? ''] ?? 'your look'}`, ms: shown ? QUICK : LEAST.look - 200, ease: 'cubic-bezier(.4,0,.2,1)' };
  } else {
    const row = sounds[0] ?? picture;
    cursor = { left: Math.round((startX + endX) / 2), top: row.top + row.height * 0.5, label: stage === 'land' ? 'Done' : 'Balancing the sound', ms: 600, ease: 'ease-in-out' };
  }

  const heardWords = stage === 'listen' ? live.words.filter((w) => w[0] <= reading).slice(-6) : [];
  const firstShown = stage === 'listen' ? live.words.filter((w) => w[0] <= reading).length - heardWords.length : 0;
  const tint = LOOK_TINT[live.look ?? ''] ?? '#ffb15c';
  const stagger = cues.length ? Math.min(28, (LEAST.captions - 300) / cues.length) : 0;
  const capH = Math.max(14, Math.min(20, (picture.height || 40) * 0.3));

  return (
    <div className={styles.layer} data-live-edit={stage} aria-hidden>
      {/* heard: the take lit up to where it has been read, its leading edge glowing */}
      {stage === 'listen' ? <span className={styles.heard} style={{ left: startX, top, height: bottom - top, width: Math.max(0, x(reading) - startX) }} /> : null}
      {heardWords.map((w, i) => (
        <span key={firstShown + i} className={styles.word} style={{ left: x(w[0]), top: picture.top + 4 }}>{w[2]}</span>
      ))}

      {/* the cuts: snipped as the cursor gets to each, struck through; one kept after listening again lets go; the edit
          shown, a flash on each seam */}
      {cuts.slice(0, stage === 'listen' ? 0 : visited).map((cut, i) => {
        const kept = live.checked != null && !final.some((f) => overlaps(f, cut));
        if (flashing && kept) return null;
        const left = x(cut[0]);
        return flashing
          ? <span key={`${cut[0]}:${i}`} className={styles.seam} style={{ left: left - 1, top: top - 3, height: bottom - top + 6 }} />
          : <span key={`${cut[0]}:${i}`} className={`${styles.cut} ${kept ? styles.kept : ''}`} style={{ left, top, height: bottom - top, width: Math.max(3, x(cut[1]) - left) }} />;
      })}

      {/* the captions set down one after another along the top of the clip, on a strip of their own */}
      {cues.length && !captionRow && !flashing ? (
        <>
          <span className={styles.capStrip} style={{ left: startX, top: picture.top, height: capH + 6, width: Math.max(0, endX - startX) }} />
          {cues.map((cue, i) => {
            const left = x(cue.start);
            return (
              <span key={`${cue.start}:${i}`} className={styles.cue}
                style={{ left, top: picture.top + 3, height: capH, width: Math.max(10, x(cue.end) - left - 1), animationDelay: stage === 'captions' ? `${Math.round(i * stagger)}ms` : '0ms' }}>
                <i>{cue.text}</i>
              </span>
            );
          })}
        </>
      ) : null}

      {/* the look washing across the picture */}
      {(stage === 'look' || ((stage === 'sound' || stage === 'land') && live.lookAt != null)) && !flashing ? (
        <span className={`${styles.wash} ${stage === 'look' ? styles.washIn : ''}`}
          style={{ left: startX, top: picture.top, height: picture.height, width: Math.max(0, endX - startX), ['--tint' as string]: tint }} />
      ) : null}

      {/* the sound: a light running along its rows */}
      {stage === 'sound' ? sounds.map((row) => (
        <span key={row.lane} className={styles.sound} style={{ left: startX, top: row.top, height: row.height, width: Math.max(0, endX - startX) }} />
      )) : null}

      {/* the editor's cursor, with what it is doing */}
      <span className={`${styles.cursor} ${flashing ? styles.fade : ''} ${cursor.left > endX - 150 && cursor.left - startX > 160 ? styles.flip : ''}`}
        style={{ transform: `translate(${cursor.left}px, ${cursor.top}px)`, transitionDuration: `${cursor.ms}ms`, transitionTimingFunction: cursor.ease }}>
        {cursor.tool === 'cut' ? (
          <svg key={visited} className={styles.snip} viewBox="0 0 20 20" width="18" height="18">
            <circle cx="5" cy="6" r="3" /><circle cx="5" cy="14" r="3" /><path d="M7.5 7.5 17 15M7.5 12.5 17 5" />
          </svg>
        ) : (
          <svg className={styles.arrow} viewBox="0 0 16 22" width="15" height="20"><path d="M1.5 1.5v16.2l4.3-4.1 2.8 6.4 2.6-1.1-2.8-6.3h6z" /></svg>
        )}
        <b key={cursor.label} className={styles.label}>{cursor.label}</b>
      </span>
    </div>
  );
}
