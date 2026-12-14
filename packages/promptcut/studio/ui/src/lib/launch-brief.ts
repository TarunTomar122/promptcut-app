import { isLocalHost } from '../../../../src/local-host.mjs';

/** A public product page is creative input. Never fetch the address from Home. */
export function productPage(value: string) {
  const text = value.trim();
  if (!text || text.length > 4096 || /[\s\\]/.test(text)) return null;
  try {
    const url = new URL(text.includes('://') ? text : 'https://' + text);
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      isLocalHost(url.hostname) ||
      url.port
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}

export function creativeLaunchRequest(
  page: string | null,
  note: string,
  reference: string | undefined,
  files: string[],
) {
  return [
    'Make an original, editable launch video. You direct the story, visuals, timing and music. Use the film and media skills.',
    page && 'Study this public product page first: ' + JSON.stringify(page),
    files.length && 'My assets: ' + JSON.stringify(files),
    reference &&
      'Study ' +
        JSON.stringify(reference) +
        ' with reference-shots for inspiration only. Leave its footage and audio out of my edit.',
    'Choose your own shots, including Destockd where useful. Use original or cleared music and keep credits.',
    note.trim() && 'My direction:\n' + note.trim(),
  ]
    .filter(Boolean)
    .join('\n');
}
