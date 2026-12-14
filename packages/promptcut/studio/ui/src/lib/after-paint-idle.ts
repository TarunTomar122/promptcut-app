/**
 * Optional work after the first paint, once the page has gone quiet; cancelled when its page/project goes away.
 *
 * Quiet is a stretch with nothing fetched and nothing run for long, then an idle moment. A page that is opening a
 * project is idle between the answers it waits for, a few milliseconds at a time: work begun in the first of those
 * (another workbench's code run, its element drawn, its own reads asked of Studio) was done in the middle of the
 * opening, ahead of the project's first picture. A page that never goes quiet does the work all the same, after a
 * few seconds; so does one whose browser does not say what it fetches.
 */
const QUIET_MS = 300;
const LATEST_MS = 4000;

export function afterPaintIdle(work: () => void): () => void {
  let idle: number | undefined;
  let timer: number | undefined;
  let watch: PerformanceObserver | undefined;
  const stop = () => { watch?.disconnect(); watch = undefined; };
  const frame = requestAnimationFrame(() => {
    if (!window.requestIdleCallback) { timer = window.setTimeout(work, 200); return; }
    const began = performance.now();
    /* when something last arrived (a module, an answer of Studio's, a picture) or ran long */
    let busy = began;
    try {
      watch = new PerformanceObserver((list) => { for (const entry of list.getEntries()) busy = Math.max(busy, entry.startTime + entry.duration); });
      for (const type of ['resource', 'longtask']) { try { watch.observe({ type }); } catch { /* not told of these: quiet by the clock alone */ } }
    } catch { watch = undefined; }
    const wait = () => {
      timer = undefined;
      idle = window.requestIdleCallback(() => {
        idle = undefined;
        const now = performance.now();
        const left = Math.min(busy + QUIET_MS, began + LATEST_MS) - now;
        if (left <= 0) { stop(); work(); } else timer = window.setTimeout(wait, Math.min(left, QUIET_MS));
      }, { timeout: 1500 });
    };
    wait();
  });
  return () => {
    cancelAnimationFrame(frame);
    stop();
    if (idle !== undefined) window.cancelIdleCallback(idle);
    if (timer !== undefined) window.clearTimeout(timer);
  };
}
