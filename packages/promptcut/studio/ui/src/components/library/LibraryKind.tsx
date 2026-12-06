import { revealInLibrary } from '@/lib/library-reveal';
import { sideHistory } from '@/lib/side-history';

/** The Assets opened on this kind (a pack of it), the page put away: where it is put in the film. */
export function openInAssets(cat: string, group?: string, kind?: string): void {
  sideHistory.leave();
  const at = !group ? undefined : cat === 'text' ? `${kind === 'page' ? 'tpl' : 'art'}:${group}` : group;
  revealInLibrary(cat, at);
}
