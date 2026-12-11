/**
 * What the first run hands the home screen as it closes: footage to cut, the sample to fetch and cut, or a link to copy
 * the style of. Kept until the home screen is there to take it.
 */
export type HomeRequest = { kind: 'files'; files: File[] } | { kind: 'sample' } | { kind: 'link'; link: string };

let waiting: HomeRequest | null = null;
const takers = new Set<(request: HomeRequest) => void>();

export function askHome(request: HomeRequest) {
  const taker = [...takers].at(-1);
  if (taker) taker(request);
  else waiting = request;
}

export function onHomeRequest(take: (request: HomeRequest) => void) {
  takers.add(take);
  if (waiting) { const request = waiting; waiting = null; take(request); }
  return () => { takers.delete(take); };
}
