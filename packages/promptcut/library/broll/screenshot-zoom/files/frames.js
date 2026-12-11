import { isAnimatedStill } from './still-media.mjs';

// The artwork and every pose are local to this page. CC0-1.0, except Lilita One (see OFL.txt).
const main = document.querySelector('main');
const root = document.documentElement;
const media = [...document.querySelectorAll('.media')].map((element) => ({
  element, img: element.querySelector('img'), video: element.querySelector('video'), key: null, loaded: null,
}));
const pops = [...document.querySelectorAll('[data-pop]')];
const zooming = document.querySelector('.screenshot-zoom .plate');
const arrow = document.querySelector('.arrow');
const highlight = document.querySelector('.highlight, .focus');
const value = document.querySelector('.stat-value');
const arrows = arrow ? [...arrow.querySelectorAll('path')] : [];
const clamp = (value) => Math.max(0, Math.min(1, value));
const ease = (value, power = 3) => 1 - (1 - clamp(value)) ** power;
const seconds = (style, key, fallback) => {
  const value = parseFloat(style.getPropertyValue(key));
  return Number.isFinite(value) ? Math.max(0, value) : fallback;
};

function picture(element) {
  const css = getComputedStyle(element);
  const url = (css.getPropertyValue('--motion').trim() || css.backgroundImage).match(/^url\(["']?(.*?)["']?\)$/)?.[1];
  return url || null;
}

function load(part) {
  const { element, img, video } = part;
  const url = picture(element);
  if (part.key === url && part.loaded) return part.loaded;
  part.key = url;
  element.hidden = !url && element.matches('.icon');
  if (!url) {
    img?.removeAttribute('src');
    video?.removeAttribute('src');
    return (part.loaded = Promise.resolve());
  }
  const moving = video && /\.(mp4|webm|mov|m4v)(?:$|\?)/i.test(url);
  const active = moving ? video : img;
  (moving ? img : video)?.removeAttribute('src');
  part.loaded = (async () => {
    if (!moving) {
      const response = await fetch(url);
      if (!response.ok) throw new Error('Could not load the B-roll image');
      if (isAnimatedStill(new Uint8Array(await response.arrayBuffer()))) {
        throw new Error('Animated B-roll images need a seekable MP4 or WebM');
      }
    }
    await new Promise((resolve, reject) => {
      const event = moving ? 'loadeddata' : 'load';
      const clean = () => {
        active.removeEventListener(event, done);
        active.removeEventListener('error', failed);
      };
      const done = () => {
        clean();
        const width = moving ? video.videoWidth : img.naturalWidth;
        const height = moving ? video.videoHeight : img.naturalHeight;
        if (element.matches('.shot')) element.style.setProperty('--ratio', width / height);
        resolve();
      };
      const failed = () => {
        clean();
        part.loaded = null;
        reject(new Error('Could not load the B-roll asset'));
      };
      active.addEventListener(event, done);
      active.addEventListener('error', failed);
      active.src = url;
    });
  })();
  return part.loaded;
}

async function frame(t) {
  const style = getComputedStyle(root);
  const enter = seconds(style, '--enter', 0);
  const accent = seconds(style, '--accent-at', .55);
  const local = t - enter;
  const emphasis = t - accent;
  await Promise.all(media.map(load));
  const geometry = (name) => parseFloat(style.getPropertyValue(name)) || 0;
  for (const element of pops) {
    if (element.matches('.sticker')) element.style.setProperty('--chars', String(Math.max(1, [...element.textContent].length)));
    const delay = Math.min(seconds(style, '--last-entry', .3), Number(element.dataset.pop) * .09);
    const phase = element.hasAttribute('data-accent') ? emphasis : local - delay;
    const p = ease(phase / .22, 4);
    // Independent CSS scale preserves the artwork's hand-set rotation.
    element.style.opacity = phase < 0 ? 0 : Math.min(1, .55 + p);
    element.style.scale = String(1 + .65 * (1 - p));
  }
  if (highlight) {
    const p = geometry('--w') && geometry('--h') ? ease(emphasis / .35) : 0;
    highlight.style.opacity = p > 0 ? 1 : 0;
    highlight.style.scale = highlight.matches('.highlight') ? `${p} 1` : '1';
  }
  if (zooming) {
    const x = geometry('--x'), y = geometry('--y'), w = geometry('--w'), h = geometry('--h');
    /* in only as far as the whole region still fits, a margin round it: a big region is barely zoomed */
    const most = w > 0 && h > 0 ? Math.max(1, Math.min(geometry('--zoom') || 1.55, .9 * 100 / w, .9 * 100 / h)) : 1;
    /* where the zoom is centred, on each side: the region kept in the frame (moved in from an edge as little as it
       needs), the picture always covering the frame */
    const origin = (from, size) => {
      const c = from + size / 2;
      if (most <= 1.0001) return c;
      const coverLo = 100 - most * (100 - c), coverHi = most * c;
      const lo = Math.max(coverLo, most * size / 2 + 3), hi = Math.min(coverHi, 100 - most * size / 2 - 3);
      const m = lo <= hi ? Math.min(hi, Math.max(lo, c)) : Math.min(coverHi, Math.max(coverLo, c));
      return (most * c - m) / (most - 1);
    };
    zooming.style.transformOrigin = `${origin(x, w)}% ${origin(y, h)}%`;
    zooming.style.scale = String(1 + (most - 1) * ease(emphasis / .45));
  }
  if (arrow) {
    const turn = main.matches('.screenshot-zoom') ? emphasis : local - .19;
    const target = main.matches('.screenshot-zoom') ? highlight : media.findLast((part) => part.key)?.img;
    arrow.style.visibility = target && (target !== highlight || geometry('--w') > 0) ? 'visible' : 'hidden';
    if (target) {
      const size = Math.min(innerWidth, innerHeight) * .27;
      const rect = target.getBoundingClientRect();
      const fromLeft = rect.right > innerWidth * .76;
      const left = fromLeft ? rect.left - size * .72 : rect.right - size * .10;
      const top = Math.max(innerHeight * .05, rect.top + rect.height * .18 - size * .51);
      arrow.style.width = `${size}px`;
      arrow.style.left = `${left}px`;
      arrow.style.top = `${top}px`;
      arrow.style.transform = fromLeft ? 'scaleX(-1)' : 'none';
    }
    for (const line of arrows) {
      if (line.classList.contains('shaft')) line.style.strokeDashoffset = String(1 - ease(turn / .32));
      else line.style.opacity = Number(turn >= .29);
    }
  }
  if (value) {
    const target = Number(style.getPropertyValue('--value').trim());
    const suffix = getComputedStyle(value).getPropertyValue('--suffix').trim();
    const next = Number.isFinite(target) ? `${new Intl.NumberFormat('en', { maximumFractionDigits: 2 }).format(target * ease(local / .5))}${suffix}` : '';
    if (value.textContent !== next) value.textContent = next;
  }
  for (const { video } of media) {
    if (!video?.hasAttribute('src') || !Number.isFinite(video.duration) || video.duration <= 0) continue;
    const second = Math.max(0, local);
    const time = main.matches('.gif-reaction') ? second % video.duration : Math.min(second, Math.max(0, video.duration - .034));
    if ('filmHost' in window) video.currentTime = time;
    else if (Math.abs(video.currentTime - time) > .045 && !video.seeking) video.currentTime = time;
  }
}

const previewDuration = Number(main.dataset.duration);
// The library preview loops at its sample length. A placed page runs for the clip's whole source span.
window.film = { ready: document.fonts.ready, frame, frameReadsOverrides: true };
if (!window.filmHost) {
  const begin = performance.now();
  async function draw() {
    await frame(((performance.now() - begin) / 1000) % previewDuration);
    requestAnimationFrame(draw);
  }
  film.ready.then(draw).catch(console.error);
}
