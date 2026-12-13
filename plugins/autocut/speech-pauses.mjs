// Strip only the middle of long, very quiet pauses from the recognizer's input.
// Each retained sample still maps exactly to the original media. Do not use a
// relative room-noise threshold by itself: quiet dialogue can be below it.
const rate = 16000;
const round = t => Math.round(t * 1000) / 1000;
export function compactPauses(pcm, quiet, energy) {
  const duration = pcm.length / rate;
  const cuts = [];
  let removed = 0;
  for (const [a,b] of quiet) {
    if (!(b-a >= .9 && a > 0 && b < duration-.015)) continue;
    const first = Math.round((a+.22)*rate), last = Math.round((b-.22)*rate);
    let clear = true;
    for (let k = Math.floor(first/160); k < Math.ceil(last/160); k++) {
      if (!(energy[k] <= -55)) { clear = false; break; }
    }
    if (!clear) continue;
    cuts.push({ first,last, at:(first-removed)/rate, a,b });
    removed += last-first;
  }
  if (!removed) return null;
  const input = new Int16Array(pcm.length-removed);
  let left=0, pos=0;
  for (const {first,last} of cuts) {
    input.set(pcm.subarray(left,first),pos);
    pos+=first-left;
    left=last;
  }
  input.set(pcm.subarray(left),pos);
  let i=0, delta=0;
  const gaps=quiet.map(([a,b])=>{
    if (cuts[i]?.a===a) { delta+=(cuts[i].last-cuts[i].first)/rate; i++; return [round(b-delta-.44),round(b-delta)]; }
    return [round(a-delta),round(b-delta)];
  });
  function original(t) {
    let lo=0,hi=cuts.length;
    while(lo<hi) {const m=(lo+hi)>>1; if(cuts[m].at<=t)lo=m+1;else hi=m;}
    const c=cuts[lo-1];
    return c ? round(c.last/rate+t-c.at) : t;
  }
  function restore(words) {
    let k=0, shift=0;
    return words.map((w,i)=>{
      // A word timestamp can span a pause. Use the side with more
      // speech, then clamp the word to that side. Never stretch it
      // across the gap, which would hide the pause from Tighten.
      while (k<cuts.length) {
        const edge=cuts[k];
        if (w.end<=edge.at && w.start<edge.at) break;
        if (w.start<edge.at) {
          const before=Math.max(0,edge.at-.22-w.start), after=Math.max(0,w.end-edge.at-.22);
          // At a sentence boundary, speech-to-text often timestamps the
          // last word through the trailing quiet. A closing mark helps
          // choose a side only when the speech evidence is ambiguous.
          const ends = text => /[.?!。！？।…][’”"']?$/.test(text ?? '');
          const bias = Math.abs(before-after)<.16 ? Number(ends(w.text))-Number(ends(words[i-1]?.text)) : 0;
          if (bias>0 || (bias===0 && (before>after || (before===after && (w.start+w.end)/2<edge.at)))) break;
        }
        shift=edge.last/rate-edge.at; k++;
      }
      const start=Math.max(w.start,cuts[k-1]?.at??0);
      const end=Math.max(start,Math.min(w.end,cuts[k]?.at??duration));
      return {...w,start:round(start+shift),end:round(end+shift)};
    });
  }
  return {input, quiet:gaps, original, restore};
}
