/** Native releases have a different version from the standalone Studio package. */
export const DESKTOP_RELEASE = {
  version: '0.6.0',
  title: 'Promptcut is free and open source',
  features: [
    { name: 'Free for everyone', detail: 'No license key, no trial and no account. If you had a key, you no longer need it.' },
    { name: 'Open source', detail: 'The code is public under the MIT license. Read it, change it, or send a fix.' },
    { name: 'Built on OpenFilm', detail: 'Promptcut started from the open source OpenFilm project. Thank you to everyone who made it.' },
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
