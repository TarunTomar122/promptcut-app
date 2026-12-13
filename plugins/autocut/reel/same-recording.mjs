// Compare short windows of energy so an excerpt still matches after gain changes
// and AAC re-encoding. This is a duplicate check, never a licence decision.
export function envelope(pcm, sr) {
  const hop = Math.round(sr / 40);
  const levels = new Float32Array(Math.floor(pcm.length / hop));
  for (let i = 0; i < levels.length; i++) {
    let sum = 0;
    for (let j = i * hop; j < (i + 1) * hop; j++) sum += pcm[j] ** 2;
    levels[i] = Math.sqrt(sum / hop);
  }
  return levels;
}

export function sameRecording(sample, track) {
  const n = Math.min(400, sample.length, track.length);
  if (n < 60) return false;
  let x = 0, xx = 0;
  for (let i = 0; i < n; i++) { x += sample[i]; xx += sample[i] ** 2; }
  const variance = xx - x * x / n;
  if (variance < 1e-8) return false;
  for (let at = 0; at <= track.length - n; at++) {
    let y = 0, yy = 0, xy = 0;
    for (let i = 0; i < n; i++) {
      const v = track[at + i];
      y += v; yy += v * v; xy += sample[i] * v;
    }
    if (xy - x * y / n > 0.9 * Math.sqrt(variance * Math.max(1e-8, yy - y * y / n))) return true;
  }
  return false;
}
