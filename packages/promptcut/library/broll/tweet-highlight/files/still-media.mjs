// These formats can carry an independent animation clock even when loaded into an <img>.
export function isAnimatedStill(bytes) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const is = (offset, text) => [...text].every((char, i) => bytes[offset + i] === char.charCodeAt(0));
  if (is(0, 'GIF87a') || is(0, 'GIF89a')) return true;
  if (is(0, 'RIFF') && is(8, 'WEBP')) {
    for (let at = 12; at + 8 <= bytes.length;) {
      if (is(at, 'ANIM') || is(at, 'ANMF') || (is(at, 'VP8X') && (bytes[at + 8] & 2))) return true;
      const length = data.getUint32(at + 4, true);
      at += 8 + length + (length % 2);
    }
  }
  if (bytes[0] === 137 && is(1, 'PNG')) {
    for (let at = 8; at + 8 <= bytes.length;) {
      if (is(at + 4, 'acTL')) return true;
      if (is(at + 4, 'IDAT')) break;
      at += 12 + data.getUint32(at);
    }
  }
  if (is(4, 'ftyp')) {
    const end = Math.min(bytes.length, data.getUint32(0));
    for (let at = 8; at + 4 <= end; at += 4) if (at !== 12 && is(at, 'avis')) return true;
  }
  // SVG's declarative SMIL and CSS can animate even in an image element with scripting disabled.
  if (bytes[0] === 60 || bytes[0] === 239 || bytes[0] <= 32 || bytes[0] >= 254) {
    const encoding = bytes[0] === 255 ? 'utf-16le' : bytes[0] === 254 ? 'utf-16be' : 'utf-8';
    const text = new TextDecoder(encoding).decode(bytes);
    if (/<(?:[\w-]+:)?svg\b/i.test(text)) {
      return /<(?:[\w-]+:)?(?:animate(?:Motion|Transform|Color)?|set)\b|@(?:-webkit-)?keyframes\b|\banimation(?:-[\w-]+)?\s*:/i.test(text);
    }
  }
  return false;
}
