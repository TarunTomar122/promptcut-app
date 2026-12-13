// Whisper sometimes gives the last word of a sentence only its end time.
// At a shared edge it belongs with the preceding phrase, even if the next
// stretch of that recording is used much later in the edit. Keep the actual
// timestamps intact. Never invent a speech span or a safe place to trim.
const ends = /[.!?…。！？।؟]["'”’）)\]]*$/u;
export function pointInTrim(words, i, from, to) {
  const w = words[i], prev = words[i - 1];
  const at = w.start;
  if (at !== from && at !== to) return at > from && at < to;
  const closes = prev && prev.end <= at && at - prev.end <= 0.5 && prev.start < at &&
    !ends.test(prev.word ?? prev.text) && ends.test(w.word ?? w.text);
  return closes ? at === to : at === from;
}
