/** Native releases have a different version from the standalone Studio package. */
export const DESKTOP_RELEASE = {
  version: '0.5.18',
  title: 'From recordings to a first cut',
  features: [
    { name: 'Edit multiple recordings', detail: 'Start with videos, photos and voiceovers together. Ask for a first cut you can play and change on the timeline.' },
    { name: 'Cut by line', detail: 'Find a take across recordings, trim pauses and balance voices.' },
    { name: 'Preview music', detail: 'Listen to a song without starting the timeline or moving the playhead.' },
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
