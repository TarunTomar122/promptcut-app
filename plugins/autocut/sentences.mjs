/** Words read as sentences: an end mark, a long pause, or thirty words closes one. */
export function sentencesOf(words) {
  const sentences = [];
  let first = 0;
  words.forEach((word, last) => {
    const next = words[last + 1];
    if (next && next.start - word.end < 0.8 && last - first < 29 && !/[.!?]["')\]]*$/.test(word.text)) return;
    const line = words.slice(first, last + 1);
    sentences.push({ first, last, words: line, start: line[0].start, end: word.end, text: line.map((w) => w.text).join(' ') });
    first = last + 1;
  });
  return sentences;
}
