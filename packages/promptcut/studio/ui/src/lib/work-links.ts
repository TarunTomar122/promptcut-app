/**
 * A work's page on promptcut.pro, for its link and for sharing it: by the entry the Community lists it under. The
 * site keeps these addresses whatever else it changes (internal/community-contribution-lifecycle.md §11).
 */
export function workUrl(entry: string): string {
  const colon = entry.indexOf(':');
  const kind = entry.slice(0, colon);
  const path = entry.slice(colon + 1).split('/').map(encodeURIComponent).join('/');
  if (kind === 'example') return `https://promptcut.pro/films/${path}`;
  if (kind === 'pack') return `https://promptcut.pro/packs/${path}`;
  if (kind === 'tutorial') return `https://promptcut.pro/tutorials/${path}`;
  if (kind === 'skill') return `https://promptcut.pro/skills/${path}`;
  if (kind === 'user') return `https://promptcut.pro/@${path}`;
  return 'https://promptcut.pro/';
}
