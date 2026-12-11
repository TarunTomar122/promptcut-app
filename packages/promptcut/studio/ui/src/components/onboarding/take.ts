/**
 * The take the first run shows being edited: 25 s of the sample video (assets/sample-take.mp4, 35.9 s to 61.1 s of the
 * 2:38 sample the home screen's "Try a sample video" fetches), with its words as the speech model heard them and the
 * spots the cut took out of it. Times are seconds into the clip.
 */
export const TAKE_SECONDS = 25.2;

/** [word, start, end] */
export const WORDS: readonly (readonly [string, number, number])[] = [
  ['And', 0.12, 0.45], ['then,', 0.51, 0.63], ['it’s', 0.71, 0.91], ['a', 0.93, 1.02], ['lot', 1.05, 1.16], ['of', 1.18, 1.27],
  ['repetitive', 1.44, 1.68], ['editing.', 1.91, 2.22], ['So,', 2.32, 2.5], ['things', 2.63, 2.94], ['like', 3.11, 3.36],
  ['cutting', 3.46, 3.8], ['up,', 4.04, 4.23], ['um,', 4.3, 4.54], ['uh,', 4.65, 4.9], ['the', 5.74, 6.08], ['long', 6.16, 6.32],
  ['pauses', 6.43, 6.73], ['that', 6.82, 6.98], ['I', 7, 7.09], ['take', 7.22, 7.41], ['in', 7.47, 7.59], ['between.', 7.69, 7.86],
  ['Sometimes', 8.54, 8.88], ['I', 8.92, 9.04], ['repeat', 9.13, 9.3], ['the', 9.34, 9.45], ['same', 9.52, 9.66], ['thing.', 9.73, 9.88],
  ['Sometimes', 10.01, 10.28], ['I', 10.35, 10.44], ['repeat', 10.52, 10.75], ['the', 10.78, 10.93], ['same', 10.97, 11.17],
  ['thing,', 11.18, 11.52], ['like', 11.66, 12], ['that.', 12.08, 12.23], ['And,', 12.6, 12.94], ['uh,', 13, 13.13], ['when', 13.22, 13.38],
  ['I', 13.39, 13.48], ['do', 13.53, 13.66], ['these', 13.72, 13.86], ['kind', 13.93, 14.08], ['of', 14.09, 14.18], ['things,', 14.26, 14.41],
  ['um,', 14.58, 14.82], ['I', 15.05, 15.36], ['don’t', 15.39, 15.5], ['want', 15.52, 15.6], ['to', 15.6, 15.66], ['go', 15.68, 15.77],
  ['into', 15.8, 15.9], ['the', 15.93, 16.04], ['Premiere', 16.13, 16.32], ['Pro', 16.37, 16.52], ['and', 16.56, 16.68], ['then', 16.73, 16.91],
  ['do', 16.91, 17.05], ['this', 17.21, 17.44], ['manual', 17.59, 17.82], ['editing,', 17.98, 18.22], ['and', 18.27, 18.4], ['then', 18.44, 18.58],
  ['after', 18.65, 18.82], ['that,', 18.97, 19.19], ['you', 19.25, 19.38], ['know,', 19.41, 19.66], ['do', 19.92, 20.26], ['the', 20.3, 20.41],
  ['B-rolls,', 20.48, 21.05], ['fix', 21.15, 21.32], ['the', 21.37, 21.5], ['colors.', 21.64, 21.86], ['I', 22.03, 22.27], ['also', 22.37, 22.54],
  ['prefer', 22.63, 22.8], ['to', 22.84, 22.95], ['flip', 23.03, 23.18], ['myself', 23.35, 23.59], ['horizontally.', 23.74, 24.05],
  ['Things', 24.13, 24.46], ['like', 24.58, 24.76], ['that.', 24.86, 25.02],
];

export type Cut = { start: number; end: number; why: 'filler' | 'pause' | 'retake' };

/** What the first cut takes out: the ums, and the first go at a line said twice. */
export const CUTS: readonly Cut[] = [
  { start: 4.27, end: 5.7, why: 'filler' },
  { start: 8.27, end: 9.95, why: 'retake' },
  { start: 12.97, end: 13.2, why: 'filler' },
  { start: 14.5, end: 14.84, why: 'filler' },
];

/** The last sentence, for the chat's "Cut the last sentence". */
export const LAST_SENTENCE: Cut = { start: 21.95, end: TAKE_SECONDS, why: 'retake' };

/** Caption lines: up to five words, broken after punctuation. Each is [first word, last word] (indexes into WORDS). */
export const LINES: readonly (readonly [number, number])[] = (() => {
  const lines: [number, number][] = [];
  let from = 0;
  WORDS.forEach(([word], i) => {
    const count = i - from + 1;
    if ((/[.,]$/.test(word) && count >= 2) || count >= 5 || i === WORDS.length - 1) {
      lines.push([from, i]);
      from = i + 1;
    }
  });
  return lines;
})();

export const fmt = (seconds: number) => {
  const t = Math.max(0, Math.round(seconds));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};
