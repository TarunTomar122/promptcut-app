/** Native releases have a different version from the standalone Studio package. */
export const DESKTOP_RELEASE = {
  version: '0.5.19',
  title: 'Faster exports and easier clip controls',
  features: [
    { name: 'Faster Mac exports', detail: 'Export supported 1080p H.264 edits faster on Apple Silicon. After a caption fix, reuse unchanged sections.' },
    { name: 'Linked clip controls', detail: 'Resize, crop or adjust the color of a video while its audio stays linked.' },
    { name: 'Preview your footage', detail: 'Browse your original clips while the first edit is being made.' },
  ],
};

export const OFFER_EVENT = 'promptcut:show-update';
export const LATER_KEY = 'promptcut.update.later';
export function showUpdate() {
  window.dispatchEvent(new Event(OFFER_EVENT));
}

/** Feed notes stay readable on older native prompts. Optional heading followed by one feature per line. */
export function highlights(notes: string | undefined, fallback: string) {
  const lines = (notes ?? '').slice(0, 2000).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const title = lines.length > 1 && lines[0].length <= 70 && !/^[•*-]/.test(lines[0]) ? lines.shift()! : fallback;
  const features = lines.map(line => {
    const text = line.replace(/^[•*-]\s+/, '');
    const at = text.indexOf(' — ');
    return at > 0 && at < 60 ? { name: text.slice(0, at), detail: text.slice(at + 3) } : { name: '', detail: text };
  });
  return { title, features };
}
