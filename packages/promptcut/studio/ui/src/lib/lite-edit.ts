/**
 * An edit saved in Promptcut Lite ("Continue in the Mac app": a small `.promptcut` JSON file), dropped on the app with
 * its video (DropStart): the Auto edit starts from the person's Lite choices, over the recipe's.
 */
export const LITE_EDIT = /\.promptcut$/i;
/* Lite's looks and caption styles, by the app's nearest */
const LITE_LOOKS: Record<string, string> = { warm: 'golden-room', airy: 'bright-airy', film: 'portra-film', mono: 'classic-chrome' };
const LITE_CAPTIONS: Record<string, string> = { clean: 'bold', box: 'boxed', quiet: 'quiet' };

/** The Auto edit's settings a Lite edit asks for, over the recipe's (the server's `overrides`); null: not a Lite edit. */
export async function liteOverrides(file: Blob): Promise<Record<string, Record<string, unknown>> | null> {
  let edit: { promptcut?: unknown; cuts?: { on?: unknown; keep?: unknown }; look?: unknown; captions?: unknown; flip?: unknown };
  try { edit = JSON.parse(await file.text()); } catch { return null; }
  if (!edit || edit.promptcut !== 'lite-edit') return null;
  const keep = Array.isArray(edit.cuts?.keep)
    ? edit.cuts.keep.filter((k): k is [number, number] => Array.isArray(k) && k.length === 2 && k.every((n) => Number.isFinite(n)) && k[0] >= 0 && k[1] > k[0]).slice(0, 500)
    : [];
  const look = typeof edit.look === 'string' && Object.hasOwn(LITE_LOOKS, edit.look) ? LITE_LOOKS[edit.look] : undefined;
  const style = typeof edit.captions === 'string' && Object.hasOwn(LITE_CAPTIONS, edit.captions) ? LITE_CAPTIONS[edit.captions] : undefined;
  return {
    cuts: { on: edit.cuts?.on !== false, ...(keep.length ? { keep } : {}) },
    look: look ? { on: true, preset: look } : { on: false },
    captions: style ? { on: true, style } : { on: false },
    mirror: { on: edit.flip === true },
  };
}
