/** A creator's request for the normal project chat. Paths point at the completed
 * imports, including any renames. Never infer the edit from a URL or aspect ratio. */
export interface StyleRequest {
  reference: string;
  localReference?: string;
  clips: string[];
  edit: 'auto' | 'voice' | 'music';
  soundtrack: 'match' | 'original' | 'none';
  brief?: string;
  briefPath?: string;
  length?: number;
}

const quote = (value: string) => JSON.stringify(value);
function sources(label: string, paths: string[], directory: string) {
  const list = paths.map(quote).join(', ');
  // Desktop IPC limits a message to 100k characters. Never truncate a brief or a path.
  return label + ': ' + (list.length < 50000 ? list : `all ${paths.length} files directly in ${directory}/`);
}

export function styleRequest(input: StyleRequest): string {
  const sound = input.edit === 'music'
    ? input.soundtrack === 'original' ? 'Mute my clips and use the reference audio.'
      : input.soundtrack === 'none' ? 'Mute my clips. No music.'
        : 'Mute my clips and choose a fitting track from my library.'
    : input.edit === 'voice' ? 'Keep my voice clear.' : 'Choose the sound to suit my footage.';
  return [
    'Adapt this reference to my footage. Keep the timeline editable.',
    'Reference: ' + quote(input.reference),
    sources('My material', input.clips, 'assets'),
    sound + (input.edit !== 'music' ? ' If music fits, use my material or the library. Leave out the reference audio.' : ''),
    'Study the shot breakdown and storyboard if available. Adapt the timing and layers to my footage and brief.',
    input.length && `Target length: ${input.length} seconds.`,
    input.briefPath && 'Read my creative brief: ' + quote(input.briefPath),
    input.localReference && 'Downloaded reference for analysis: ' + quote(input.localReference),
    input.brief?.trim(),
  ].filter(Boolean).join('\n');
}

export function launchRequest(source: string, recordings: string[], product: string, logo?: string): string {
  return [
    'Edit a launch film from my product story and keep it editable on the timeline.',
    'My talk: ' + quote(source),
    product && 'Product name: ' + quote(product),
    recordings.length && sources('Product demos', recordings, 'assets/screens'),
    logo && 'Logo: ' + quote(logo),
  ].filter(Boolean).join('\n');
}

export type EditRequest = { projectId: string; message: string; firstSource?: string };
type OpenChat = (id: string, text: string) => Promise<boolean>;

/** Opening a tab may succeed even if its response is lost. Never auto-retry,
 * delete a populated project, or send the same request to another editor. */
export async function handOffEdit(open: OpenChat | undefined, request: EditRequest, timeoutMs = 15000) {
  if (!open || request.message.length > 100000) return false;
  // Home and Studio can be separate windows. Pass a single bounded hint,
  // never the brief, absolute paths, or an edit to the project.
  if (request.firstSource && /^assets\/[^/]+$/i.test(request.firstSource)) {
    try {
      localStorage.setItem('promptcut.firstImport', JSON.stringify({
        project: request.projectId, path: request.firstSource, at: Date.now(),
      }));
    } catch { /* A blocked store does not block opening the editor. */ }
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      open(request.projectId, request.message),
      new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); }),
    ]) === true;
  } catch { return false; }
  finally { clearTimeout(timer); }
}
