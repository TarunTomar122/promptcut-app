import type { Line } from './script-match';

export type Excerpt = Line & {
  cutaway?: { file: string; start: number; end: number; offset: number; voice?: true; fill?: boolean; bridge?: boolean; identity?: string; shape?: Stage };
};
export type Stage = { w: number; h: number };
// Every timing remains relative to its parent excerpt until the creator has chosen
// the order and insertion point. Moving one item therefore moves all its children.
export function sequenceAt(lines: readonly Excerpt[], startMs: number) {
  let ms = startMs;
  return lines.map(line => {
    const at = ms;
    ms += line.end - line.start;
    return { line, at };
  });
}

// A negative offset belongs to the incoming line. It is one continuous muted
// shot in the film, even though the audition player visits two source clips.
export function coverProblem(lines: readonly Excerpt[], picture: (path: string) => boolean) {
  for (const [i, line] of lines.entries()) {
    const shot = line.cutaway;
    if (!shot) continue;
    const prev = lines[i-1];
    const tail = shot.offset + shot.end - shot.start;
    if (shot.voice) {
      if (shot.offset !== 0 || tail !== line.end - line.start || picture(line.file))
        return 'The shot on line ' + (i+1) + ' must match the voiceover length. Turn it off or restore the take.';
      continue;
    }
    if (tail <= 0 || tail > line.end - line.start || !picture(line.file))
      return 'B-roll no longer fits line ' + (i+1) + '. Turn it off or change the take.';
    if (shot.offset >= 0) continue;
    const earlier = prev?.cutaway;
    const busy = earlier ? earlier.offset + earlier.end - earlier.start : 0;
    if (!prev || !picture(prev.file) || prev.end - prev.start + shot.offset < busy)
      return 'B-roll on line ' + (i+1) + ' needs ' + (-shot.offset/1000) + 's of clear video before it. Move that line or turn off its B-roll.';
  }
  return null;
}

export function coversAt(lines: readonly Excerpt[], i: number) {
  const line = lines[i];
  if (!line) return [];
  const shots = line.cutaway ? [line.cutaway] : [];
  const next = lines[i+1]?.cutaway;
  if (next && next.offset < 0)
    shots.push({ ...next, bridge:true, offset: line.end - line.start + next.offset, end: next.start - next.offset });
  return shots;
}
