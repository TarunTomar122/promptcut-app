import type { Excerpt, Stage } from './excerpts';

export type Moment = { start:number; end:number; at:number; thumbnail:string };
export type Scan = Stage & {
  file:string; identity:string; duration:number; still?:boolean; samples:Moment[]; cached:boolean; note?:string;
};
export type Shot = NonNullable<Excerpt['cutaway']>;
export type Window = { length:number; lead:number; voice:boolean };

async function request(project:string, body:object, signal?:AbortSignal) {
  const res = await fetch('/api/plugins/autocut/projects/' + encodeURIComponent(project) + '/review-shots', {
    method:'POST', signal, headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
  });
  if (!res.ok) throw new Error('shots' in body
    ? 'A shot changed or is no longer available. Choose it again before inserting.'
    : 'Couldn’t read this picture. Check the original recording or choose another file.');
  return res.json();
}

export async function scanShots(project:string, file:string, signal:AbortSignal):Promise<Scan> {
  return request(project, {file}, signal);
}

export async function checkPickedShots(project:string, lines:readonly Excerpt[]) {
  const shots = lines.flatMap(({cutaway:c}) => c?.identity
    ? [{file:c.file, start:c.start, end:c.end, identity:c.identity}] : []);
  if (shots.length && !(await request(project, {shots})).checked)
    throw new Error('Couldn’t confirm the footage. Check your shots again.');
}

// Reserve the space used by both neighbours. A shot over a join needs
// enough clear picture on each side to cover the jump in the main footage.
export function shotWindow(lines:readonly Excerpt[], index:number, video:(file:string)=>boolean):Window {
  const line = lines[index]!, prev = lines[index-1], next = lines[index+1]?.cutaway;
  const voice = !video(line.file);
  const busy = prev?.cutaway;
  const room = prev && video(prev.file) ? prev.end - prev.start - (busy ? busy.offset + busy.end - busy.start : 0) : 0;
  const length = line.end - line.start + (voice ? 0 : Math.min(0, next?.offset ?? 0));
  return { length, voice, lead:!voice && room >= 100 && length >= 100 ? Math.min(350,room) : 0 };
}

export function fitMoment(scan:Scan, sample:Moment, window:Window, bridge:boolean):Shot | null {
  const lead = bridge ? window.lead : 0;
  if (scan.still) {
    const end = window.voice ? window.length : Math.min(window.length + lead, 3000);
    if (end < 40 || (lead && end < lead + 100)) return null;
    return { file:scan.file, start:0, end, offset:-lead, identity:scan.identity,
      ...(window.voice ? {voice:true} : {}), shape:{w:scan.w,h:scan.h} };
  }
  const available = Math.min(scan.duration, sample.end) - sample.start;
  const duration = window.voice ? window.length : Math.min(window.length + lead, available, 3000);
  if (duration < 40 || duration > scan.duration || (lead && duration < lead + 100)) return null;
  // A voiceover always gets a moving picture for its entire length. If it
  // straddles another shot, the picker says so and the user can audition it.
  const start = window.voice && duration > available
    ? Math.max(0, Math.min(scan.duration - duration, sample.at - Math.floor(duration / 2)))
    : Math.max(sample.start, Math.min(sample.end - duration, scan.duration - duration, sample.at - Math.floor(duration / 2)));
  return {file:scan.file, start, end:start+duration, offset:lead ? -lead : 0,
    ...(window.voice ? {voice:true} : {}), identity:scan.identity, shape:{w:scan.w,h:scan.h}};
}
