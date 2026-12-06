// @ts-check
/**
 * The media library's action (its plugin.json `actions`, src/actions.mjs in promptcut): `get`, which an agent calls as a
 * tool and a person or a script runs as `promptcut get`: media for the project, the person's own and Promptcut's free
 * library first, else made by a service the person connected (which says what it costs, and makes it once told yes).
 */
import { getMedia, keptNote } from 'promptcut/plugin-command';
import { creditsMarkdown } from 'promptcut/kernel/server/asset-sources';
import { projectAround } from 'promptcut/kernel/project-folder';

/**
 * @param {Record<string, unknown>} input its `what` (the kind of media: music, image, voice…), and its options as the
 *   kind takes them (`prompt`, `seconds`…; `via` and `model` for one run; `yes` once the person agreed to what it costs)
 * @param {{ say: (line: string) => void, cwd: string }} context
 */
export async function get(input, { say, cwd }) {
  const { what, term, ...options } = input;
  if (term !== undefined) {
    const flag = ['web-shot', 'post-shot'].includes(String(what)) ? 'url'
      : ['image-search', 'video-search', 'gif-search', 'app-icon'].includes(String(what)) ? 'prompt' : null;
    if (!flag || options[flag] !== undefined) return { ok: false, usage: true, lines: ['Use one positional search term or URL for B-roll, or the corresponding --prompt or --url.'] };
    options[flag] = term;
  }
  const words = [...(typeof what === 'string' && what ? [what] : []),
    ...Object.entries(options).flatMap(([name, value]) => [value].flat().flatMap((one) => (one === true ? [`--${name}`] : one === false || one == null ? [] : [`--${name}`, String(one)])))];
  /* what the person changed in Studio meanwhile, said once first */
  const note = await keptNote(cwd).catch(() => null);
  if (note) { say(note.line); await note.said(); }
  const got = await getMedia(words, say);
  return { ok: got.code === 0, lines: got.lines, ...(got.code === 2 ? { usage: true } : {}) };
}

/** @param {unknown} _input @param {{ cwd: string }} context */
export async function credits(_input, { cwd }) {
  const root = projectAround(cwd);
  if (!root) return { ok: false, usage: true, lines: ['Run promptcut credits from a project folder.'] };
  return { ok: true, lines: [await creditsMarkdown(root)] };
}
