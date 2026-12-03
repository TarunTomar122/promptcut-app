/**
 * What this release brings, shown as new, improved and fixed after an update.
 *
 * Written when a release is made (the "Version packages" pull request), in place of the release before's: the
 * changesets say everything that changed, for the changelog; these say every change a person would notice, in their
 * words, one line each (at most 24). A version without them fails the tests (whats-new.test.ts), so that pull request
 * cannot be merged until they are written.
 *
 * After an update they appear once (Studio's prefs keep `seenVersion`). A new install shows none: there is nothing it
 * was updated from.
 */
import type { Language } from '@/i18n';

export type NoteKind = 'new' | 'improved' | 'fixed';
export interface ReleaseNote { kind: NoteKind; text: string }
export interface ReleaseNotes { version: string; date: string; notes: Record<'en', ReleaseNote[]> & Partial<Record<Language, ReleaseNote[]>> }

export const RELEASE: ReleaseNotes = {
  "version": "0.5.1",
  "date": "2026-11-30",
  "notes": {
    "en": [
      {
        "kind": "fixed",
        "text": "Exports work again in the desktop app: videos, GIFs, image sequences, Premiere Pro XML and CapCut drafts no longer fail with \"child_process.fork() is not supported\"."
      },
      {
        "kind": "improved",
        "text": "Promptcut's menus, templates and sample text are in English. You can still use any language in your projects."
      },
      {
        "kind": "improved",
        "text": "Find media services and their models in Settings › Services."
      },
      {
        "kind": "new",
        "text": "Import plugins, connectors and skills into the Library from a folder or a GitHub address."
      }
    ],
  }
};

/** -1, 0 or 1 as `a` is older than, the same as or newer than `b` (x.y.z; a pre-release is older than its release). */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const at = v.indexOf('-');
    return { parts: (at < 0 ? v : v.slice(0, at)).split('.').map((n) => Number(n) || 0), pre: at < 0 ? '' : v.slice(at + 1) };
  };
  const x = parse(a), y = parse(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.parts[i] ?? 0) - (y.parts[i] ?? 0);
    if (d) return Math.sign(d);
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return Math.sign(x.pre.localeCompare(y.pre, 'en', { numeric: true }));
}

/** This release's notes when `version` is this release, else null. */
export function releaseNotes(version: string, release: ReleaseNotes = RELEASE): ReleaseNotes | null {
  return compareVersions(release.version, version) === 0 ? release : null;
}

/** Said on the window to show this release's notes again (Settings → About, Developer's preview). */
export const WHATS_NEW_EVENT = 'promptcut:whats-new';
export function showWhatsNew(): void {
  window.dispatchEvent(new CustomEvent(WHATS_NEW_EVENT));
}
