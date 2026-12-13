/** A B-roll spot's stretch as a person reads it (the spot panel): `0:10 – 0:47 · 37s`, `1:02:05 – 1:03:10 · 1m 5s`. */
export function spotClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000 + 1e-6));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

export function spotLength(sec: number): string {
  if (sec > 0 && sec < 1) return `${Math.round(sec * 1000)} ms`;
  const n = Math.max(1, Math.round(sec));
  return n < 60 ? `${n}s` : `${Math.floor(n / 60)}m ${n % 60}s`;
}

export function spotRangeText(startMs: number, endMs: number): string {
  const stamp = (ms: number) => spotClock(ms) + (endMs - startMs < 1000 ? '.' + String(Math.round(ms) % 1000).padStart(3, '0') : '');
  return `${stamp(startMs)} – ${stamp(endMs)} · ${spotLength((endMs - startMs) / 1000)}`;
}
