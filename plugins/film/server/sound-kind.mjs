// What a sound dropped on the timeline is, heard rather than read from its name: an effect, music or a voice.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const RATE = 16_000;
const FRAME = 800; // 50 ms

/**
 * Its features over the first 90 seconds: how long it is, how much of it is a real pause (300 ms or more well under
 * its loud parts: phrases), and how much of its power is deep bass (under 120 Hz: a kick, a bass line). Speech pauses
 * often and has little bass; music, even a staccato one, plays on and carries a bass.
 * @param {Int16Array} pcm mono at 16 kHz @param {number} duration seconds
 */
export function soundFeatures(pcm, duration) {
  const levels = [];
  for (let i = 0; i + FRAME <= pcm.length; i += FRAME) {
    let sum = 0;
    for (let j = i; j < i + FRAME; j++) sum += (pcm[j] / 32768) ** 2;
    levels.push(10 * Math.log10(sum / FRAME + 1e-12));
  }
  const sorted = levels.toSorted((a, b) => a - b);
  const loud = sorted[Math.floor(sorted.length * 0.9)] ?? -120;
  /* the sound itself: the silence before it starts and after it ends left out, every pause inside it kept (a studio
     voice-over's pauses can be digital silence) */
  const first = levels.findIndex((db) => db > loud - 45);
  const last = levels.findLastIndex((db) => db > loud - 45);
  const active = first < 0 ? [] : levels.slice(first, last + 1);
  let run = 0, paused = 0;
  for (const db of [...active, Infinity]) {
    if (db < loud - 18) { run++; continue; }
    if (run >= 6) paused += run;
    run = 0;
  }
  /* two one-pole lowpass stages at 120 Hz */
  const a = Math.exp(-2 * Math.PI * 120 / RATE);
  let y1 = 0, y2 = 0, all = 0, low = 0;
  for (const sample of pcm) {
    const x = sample / 32768;
    y1 = (1 - a) * x + a * y1;
    y2 = (1 - a) * y1 + a * y2;
    all += x * x;
    low += y2 * y2;
  }
  return {
    duration,
    pause: active.length ? paused / active.length : 0,
    bass: all > 0 ? 10 * Math.log10(low / all + 1e-12) : -120,
  };
}

/**
 * The role from the features (and a song's tags): a short sound is an effect; a track tagged as a song, or one that
 * plays on with a bass, is music; one that pauses like talking, without much bass, is a voice.
 * @param {{ duration: number, pause: number, bass: number }} features @param {boolean} [song]
 * @returns {'sfx' | 'music' | 'voice'}
 */
export function roleFrom({ duration, pause, bass }, song = false) {
  if (duration < 6) return 'sfx';
  if (song) return 'music';
  return pause >= 0.15 && bass <= -9 ? 'voice' : 'music';
}

const heard = new Map();

/**
 * The role of an audio file, heard once per version of it (`version` changes when the file does).
 * @param {string} file @param {unknown} version @returns {Promise<'sfx' | 'music' | 'voice'>}
 */
export function hearRole(file, version) {
  const key = JSON.stringify([file, version]);
  if (!heard.has(key)) {
    const task = listen(file);
    heard.set(key, task);
    void task.catch(() => heard.delete(key));
    if (heard.size > 2048) heard.delete(heard.keys().next().value);
  }
  return /** @type {Promise<'sfx' | 'music' | 'voice'>} */ (heard.get(key));
}

async function listen(file) {
  const { stdout: probe } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:format_tags', '-of', 'json', file],
    { windowsHide: true, maxBuffer: 4 << 20 });
  const format = JSON.parse(probe).format ?? {};
  const duration = Number(format.duration);
  const song = Object.keys(format.tags ?? {}).some((tag) => /^(artist|album|album_artist|genre)$/i.test(tag));
  if (Number.isFinite(duration) && duration < 6) return 'sfx';
  const { stdout } = await run('ffmpeg', ['-nostdin', '-v', 'error', '-t', '90', '-i', file, '-vn', '-ac', '1', '-ar', String(RATE), '-f', 's16le', '-'],
    { windowsHide: true, encoding: 'buffer', maxBuffer: 8 << 20, timeout: 120_000 });
  const pcm = new Int16Array(stdout.buffer, stdout.byteOffset, stdout.length >> 1);
  return roleFrom(soundFeatures(pcm, Number.isFinite(duration) ? duration : pcm.length / RATE), song);
}
