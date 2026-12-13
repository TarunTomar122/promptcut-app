// Usage: node scripts/bench-reference-study.mjs <video>... — time the scene pass,
// then storyboard frames by one whole pass vs parallel keyframe segments, and check
// the bytes are identical. Local only; writes nothing.
import { pickFrames, sceneStudy, segmentFrames } from '../reference-frames.mjs';
import { ffmpegBytes, mediaFacts } from '../reel/media.mjs';
import { sceneCuts } from '../reel/reference.mjs';

const ms = t => Math.round(performance.now() - t);
for (const file of process.argv.slice(2)) {
  const facts = await mediaFacts(file);
  let t = performance.now();
  const plain = await sceneCuts(file, { threshold: 0.12 });
  const scene = ms(t);
  t = performance.now();
  const { cuts, index } = await sceneStudy(file, { threshold: 0.12 });
  const study = ms(t);
  if (JSON.stringify(cuts) !== JSON.stringify(plain)) throw new Error('scene cuts differ');
  const targets = Array.from({ length: 16 }, (_, i) => (i * facts.duration) / 16);
  const w = facts.w < facts.h ? 216 : 320, h = Math.min(480, 2 * Math.round(w * facts.h / facts.w / 2));
  const chain = `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`;
  const pick = targets.map(x => `gte(t,${x.toFixed(6)})*lt(if(isnan(prev_selected_t),-1,prev_selected_t),${x.toFixed(6)})`).join('+');
  t = performance.now();
  const whole = await ffmpegBytes(['-i', file, '-an', '-vf', `setpts=PTS-STARTPTS,select='${pick}',${chain}`, '-fps_mode', 'passthrough', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1']);
  const wholeMs = ms(t);
  const row = { file: file.split('/').pop(), frames: index?.frames.length, keys: index?.frames.filter(f => f.key).length, scene, study, whole: wholeMs };
  for (const concurrency of [1, 2, 4, 8]) {
    t = performance.now();
    const got = await segmentFrames(file, index, pickFrames(index, targets), { chain, w, h, concurrency });
    row['seg' + concurrency] = ms(t);
    if (!got || Buffer.compare(Buffer.concat(got.map(f => f.data)), whole) !== 0) row['seg' + concurrency] += ' MISMATCH';
  }
  console.log(JSON.stringify(row));
}
