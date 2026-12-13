// Local, optional analysis of the contact sheets we already made. Vision runs
// on macOS without a developer toolchain. Only file arguments cross into the
// constant script. No project text is evaluated or returned as on-screen copy.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ffmpegBytes } from './reel/media.mjs';

const exec = promisify(execFile);
const script = `
ObjC.import('Vision')
function run(args) {
  const handler = $.VNImageRequestHandler.alloc.initWithURLOptions($.NSURL.fileURLWithPath(args[0]), $({}))
  const req = $.NSMutableArray.alloc.init
  const face = $.VNDetectFaceRectanglesRequest.alloc.init
  req.addObject(face)
  if (args[1] === 'text') {
    const text = $.VNRecognizeTextRequest.alloc.init
    text.usesLanguageCorrection = false
    req.addObject(text)
  }
  if (args[1] === 'subjects') {
    const requests = $.NSMutableArray.alloc.init
    const rows = Number(args[2])
    for (let i=0; i<rows; i++) {
      const classifier = $.VNClassifyImageRequest.alloc.init
      classifier.regionOfInterest = $.NSMakeRect(.25, (rows-1-i+.04)/rows, .25, .92/rows)
      requests.addObject(classifier)
    }
    if (!handler.performRequestsError(requests, Ref())) return 'null'
    return JSON.stringify(ObjC.unwrap(requests).map(function(request) {
      return ObjC.unwrap(request.results).slice(0,15).filter(function(hit) {
        return hit.confidence > .34
      }).map(function(hit) { return ObjC.unwrap(hit.identifier) })
    }))
  }
  const error = Ref()
  if (!handler.performRequestsError(req, error)) return 'null'
  return JSON.stringify(ObjC.unwrap(req).map(function(request, i) {
    return ObjC.unwrap(request.results).map(function(hit) {
      const b = hit.boundingBox
      return [b.origin.x, 1-b.origin.y-b.size.height, b.size.width, b.size.height,
        i ? ObjC.unwrap(hit.topCandidates(1).firstObject.string) : '']
    })
  }))
}`;

export async function readSheet(file, cols, rows, signal, facesOnly = false) {
  signal?.throwIfAborted();
  if (process.platform !== 'darwin' || !file) return null;
  try {
    const { stdout } = await exec('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, '--', file, facesOnly ? 'faces' : 'text'],
      { signal, timeout: 5000, maxBuffer: 256 * 1024 });
    const [faces, text = []] = JSON.parse(stdout);
    return { faces: cells(faces, cols, rows), text: cells(text, cols, rows) };
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

// Normalize boxes to percentages within one frame. Discard cross-cell merges
// and the small numbers in the corner that label our own frame sheets.
export function cells(boxes, cols, rows) {
  return boxes.flatMap(([left, top, width, height, text]) => {
    const cx = (left + width / 2) * cols, cy = (top + height / 2) * rows;
    const frame = Math.floor(cx) + cols * Math.floor(cy);
    const x = (cx % 1) * 100, y = (cy % 1) * 100, w = 100 * width * cols, h = 100 * height * rows;
    if (w > 100 || h > 100 || (x < 12 && y < 12) || (text && text.trim().length < 2)) return [];
    return [{ frame, x, y, w, h, text }];
  });
}

const median = values => [...values].sort((a,b) => a-b)[Math.floor(values.length / 2)];
const distinct = boxes => new Set(boxes.map(b => b.frame)).size;

// Use persistent location and changing words. Exclude watermarks, persistent
// headlines and dense screenshots that otherwise swamp a small sample.
function speechCandidates(text) {
  return text.filter(t => t.y > 10 && t.y < 94 && Math.abs(t.x - 50) < 30 && !timeOfDay.test(t.text) &&
    t.w >= 13 && t.h >= 1.4 && t.h < 10 && text.filter(other => other.frame === t.frame).length <= 18);
}
export function speechBands({ text }) {
  const candidates = speechCandidates(text);
  const groups = candidates.map(t => candidates.filter(b => Math.abs(b.y - t.y) < 2 && Math.abs(b.x - t.x) < 7))
    .filter(g => distinct(g) >= (Math.abs(median(g.map(t => t.x)) - 50) > 10 ? 4 : 3) &&
      new Set(g.map(t => t.text.toLowerCase().replace(/[^\p{L}]+/gu, ''))).size >= 3);
  const band = groups.sort((a,b) => distinct(b) - distinct(a))[0];
  if (!band) return null;
  const h = median(band.map(t => t.h)), line = Math.round(median(band.map(t => t.y)));
  const headline = text.filter(t => t.frame === 0 && t.y < Math.min(line - 13, 40) && t.y > 9 && t.h >= 3 && t.w > 24 && Math.abs(t.x - 50) < 17);
  const title = headline.length && (headline.some(t => t.h > h * 1.7) ||
    headline.some(t => distinct(text.filter(b => b.text === t.text && Math.abs(t.y - b.y) < 2)) >= 3));
  return { band, line, h, x: Math.round(median(band.map(t => t.x))), opening: title ? Math.round(headline.reduce((n,t) => n+t.y,0)/headline.length) : null };
}

// Estimate the foreground from saturated, bright stroke pixels inside OCR
// bounds. Compare against the surrounding scene and require agreement across
// different frames to avoid picking up a shirt or a single coloured slide.
export function accentOf(pixels, band) {
  const votes = new Map();
  for (const b of band) {
    const cx = (b.frame % 3) * 240 + b.x * 2.4, cy = Math.floor(b.frame / 3) * 400 + b.y * 4;
    const clusters = new Map();
    let count = 0;
    for (let dy = -Math.ceil(b.h); dy <= b.h; dy++) for (let dx = -Math.ceil(b.w); dx <= b.w; dx++) {
      const x = Math.round(cx+dx), y = Math.round(cy+dy);
      const i = (y * 720 + x) * 3;
      count++;
      const r = pixels[i], g = pixels[i+1], blue = pixels[i+2];
      const high = Math.max(r, g, blue), low = Math.min(r, g, blue);
      if (high < 180 || high-low < 75) continue;
      const near = i - Math.round(b.h*3)*720*3;
      if (near >= 0 && Math.abs(r-pixels[near])+Math.abs(g-pixels[near+1])+Math.abs(blue-pixels[near+2]) < 105) continue;
      const color = [r,g,blue];
      const key = color.map(c => Math.round(3*(c-low)/(high-low))).join('');
      if (!clusters.has(key)) clusters.set(key, []);
      clusters.get(key).push(color);
    }
    for (const [key, samples] of clusters) {
      if (samples.length < count * .035) continue;
      if (!votes.has(key)) votes.set(key, new Map());
      votes.get(key).set(b.frame, samples);
    }
  }
  const winner = [...votes.values()].sort((a,b) => b.size-a.size)[0];
  if (!winner || winner.size < 2) return null;
  const samples = [...winner.values()].flat();
  return '#' + [0,1,2].map(i => median(samples.map(s => s[i])).toString(16).padStart(2,'0')).join('');
}

async function sheetInk(file, band, signal) {
  const pixels = await ffmpegBytes(['-i', file, '-frames:v', '1', '-vf', 'scale=720:800',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { signal, max: 2 << 20 });
  return accentOf(pixels, band);
}

export async function localStyle(study, fallback, signal) {
  const file = study.pictures.close;
  const seen = await readSheet(file, 3, 2, signal);
  if (!seen) return null;
  const measured = speechBands(seen);
  // Text-heavy screens without a presenter count as evidence for inserts.
  // Do not treat their interface text as the speaker’s subtitles.
  const screens = Array.from({ length: 6 }, (_, i) => i).filter(i =>
    !seen.faces.some(f => f.frame === i && f.h > 12) &&
    seen.text.filter(t => t.frame === i && t.h < 5 && t.text.length > 3).length >= 5);
  const screenShare = screens.length >= 2 ? screens.length / 6 : null;
  if (!measured) {
    // Successful reads of bare frames, static logos or clocks are evidence
    // against running captions. Leave ambiguous, changing text to the rules.
    const changing = speechCandidates(seen.text).filter(t =>
      distinct(seen.text.filter(other => other.text === t.text)) < 3);
    if (screenShare == null && distinct(changing) >= 3) return null;
    return { ...fallback, screenShare, captions: { style: 'none' } };
  }
  const { band, line, h, x, opening } = measured;
  const bold = h > 5;
  const color = bold && await sheetInk(file, band, signal).catch(() => { signal?.throwIfAborted(); return false; });
  return { ...fallback, screenShare, captions: { style: bold ? 'bold' : 'boxed', line: Math.min(line, 90),
    position: line > 68 ? 'bottom' : line < 34 ? 'top' : 'middle', ...(Math.abs(x-50) > 7 ? { center: x } : {}), height: bold ? 5.4 : Math.max(2.8, Math.min(4,h)),
    ...(color ? { color } : {}), ...(bold && median(band.map(b => b.text.trim().split(/\s+/).length)) <= 2 ? { perWord: true } : {}),
    ...(opening ? { opening: { line: opening, font: 'serif', color: '#ffebcd' } } : {}) } };
}

// Read the first talking take, not the reference face. Clip rows are fitted to
// square cells. Move a display title away from the eyes on tighter framing.
export async function speakerFraming(captions, sheet, id, signal) {
  if (!sheet) return;
  const seen = await readSheet(sheet.file, 4, sheet.ids.length, signal, true);
  const faces = seen?.faces.filter(f => sheet.ids[Math.floor(f.frame/4)] === id && f.h > 18)
    .sort((a,b) => a.frame - b.frame);
  const first = faces?.[0];
  if (!first) return;
  const eyes = first.y - first.h * .14;
  if (captions.opening && Math.abs(eyes - captions.opening.line) < 19) captions.opening.line = eyes > 29 ? 12 : 68;
  // For vertical takes the square fit retains the full height. Leave the
  // lower part of the face clear across all four sampled poses.
  return Math.max(...faces.map(f => f.y + f.h * .38)) / 100;
}

const timeOfDay = /\b(?:[01]?\d|2[0-3])(?::[0-5]\d(?:\s*[ap]\.?m\.?)?|\.[0-5]\d\s*[ap]\.?m\.?)\b/i;
export function reelBands({ text }, defaults) {
  const first = text.filter(t => !t.frame && !timeOfDay.test(t.text) && t.h >= 3.5 && t.w > 14 && t.y > 9 && t.y < 77);
  const clocks = text.filter(t => t.frame && timeOfDay.test(t.text) && t.y > 14 && t.y < 85);
  const display = first.length === 1 && first[0].w > 40 && first[0].h > 6 && first[0].y < 65;
  const title = display || (first.length >= 2 && first.some(t => t.w > 30) && first.length <= 6);
  if (!title && distinct(clocks) < 2) return null;
  // Do not turn a title on a screenshot, menu, or document into a diary.
  if (title && !clocks.length && (text.filter(t => t.frame === 0).length > 10 ||
    first.some(t => text.some(b => b.frame && b.text === t.text)))) return null;
  const line = clocks.length ? Math.round(median(clocks.map(t => t.y))) : 50;
  const sides = clocks.some(t => Math.abs(t.x-50) > 15);
  const activity = clocks.some(t => text.some(b => b.frame === t.frame && b !== t && !timeOfDay.test(b.text) &&
    Math.abs(b.y-t.y) < (sides ? 5 : 10) && Math.abs(b.x - (sides ? 100-t.x : t.x)) < 12));
  const left = median(first.map(t => t.x)) < 39;
  const upper = first.length && first.every(t => t.text === t.text.toUpperCase());
  const displayRows = first.filter(t => t.h > 6).map(t => t.y).sort((a,b) => a-b)
    .filter((y,i,ys) => !i || y - ys[i-1] > 4);
  const large = displayRows.length > 0;
  const recipe = structuredClone(defaults);
  if (title) Object.assign(recipe.title, {
    shots: 1, line: Math.round((first[0].y + first.at(-1).y) / 2), size: large ? 'large' : 'small',
    align: left ? 'left' : 'center', font: left ? 'serif' : 'sans', color: left || first.length > 3 ? '#fff1bd' : '#ffffff',
    case: upper ? 'as-is' : 'lower', stacked: large, rows: Math.min(4, displayRows.length), measured: true, uppercase: Boolean(upper),
  });
  if (clocks.length) Object.assign(recipe.labels, { left: 'time', right: activity ? 'activity' : 'none',
    line, layout: sides ? 'sides' : 'stacked', elapsedIfUnknown: true });
  return recipe;
}

// Only neutral, concrete subjects. Do not use personal descriptors or guess
// what someone is doing or where they live from their photo.
const subjects = new Set(('coffee tea espresso breakfast lunch dinner food baking cooking bread fruit dessert flowers flower tree ' +
  'garden forest park ocean beach water sky sunset mountain snow rain city street building bridge train airplane ' +
  'bicycle car dog cat bird horse guitar piano music book notebook drawing painting camera keyboard computer ' +
  'computer_keyboard computer_monitor consumer_electronics laptop desk workshop tools sports running swimming hiking').split(' '));

export async function labelSubjects(sheet, signal) {
  signal?.throwIfAborted();
  if (process.platform !== 'darwin') return [];
  try {
    const { stdout } = await exec('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, '--', sheet.file, 'subjects', String(sheet.ids.length)],
      { signal, timeout: 4000, maxBuffer: 16384 });
    return JSON.parse(stdout).map(row => row.find(s => subjects.has(s))?.replaceAll('_',' '));
  } catch {
    signal?.throwIfAborted();
    return [];
  }
}
