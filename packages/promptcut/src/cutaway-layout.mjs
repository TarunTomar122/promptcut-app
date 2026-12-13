// @ts-check
/** Share the actual stage geometry between draft, review and insert. Wide
 * demos over portrait footage sit below the speaker and above the captions.
 * @param {{w:number,h:number}} stage @param {{w:number,h:number}} media
 * @param {{fill?:boolean,bridge?:boolean,voice?:boolean,offset?:number}} [shot] */
export function cutawayLayout(stage, media, shot = {}) {
  if (shot.fill) return { style: 'object-fit: cover; background-color: black' };
  const fit = 'object-fit: contain; background-color: black';
  if (shot.voice || shot.bridge || (shot.offset ?? 0) < 0) return { style:fit };
  if (!(stage.h / stage.w >= 1.25 && media.w / media.h >= 1.35)) return { style: fit };
  const w = Math.round(stage.w * .94), h = Math.round(w * media.h / media.w);
  const x = Math.round((stage.w - w) / 2);
  const y = Math.round(Math.min(.54 * stage.h, .83 * stage.h - h));
  const radius = Math.max(1, Math.round(.024 * stage.w));
  return { box: { x, y, w, h }, style: fit + '; border-radius: ' + radius + 'px' };
}
