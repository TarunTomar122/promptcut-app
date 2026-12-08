/**
 * The film's shape, a click away under the picture: Original, 9:16 and 1:1, the ones a video is turned into most. The
 * rest stay in the inspector's Shape menu (FilmInspector). Picking one changes the canvas as that menu does.
 */
import * as React from 'react';
import { useT } from 'promptcut/studio/react';
import { filmFrameRatio, type FilmFrameId } from '@promptcut/film/page';
import { originalShape, shaped } from '../lib/canvas-fit';

type Size = { w: number; h: number };
const OFFERED: FilmFrameId[] = ['9:16', '1:1'];

export function ShapeChips({ stage, original, onCanvas, disabled }: {
  stage: Size;
  original: Size | null;
  onCanvas: (id: FilmFrameId) => void;
  disabled?: boolean;
}) {
  const t = useT();
  const { frame: fit, current: isFit } = originalShape(stage, original);
  /* a ratio the footage already has is its Original: not offered twice */
  const ratios = OFFERED.filter((id) => !(fit && original && shaped(original, filmFrameRatio(id, original))));
  const chips: { id: FilmFrameId; label: string; on: boolean }[] = [
    ...(fit ? [{ id: fit, label: t('plugin.cut.viewer.ratioOriginal'), on: isFit }] : []),
    ...ratios.map((id) => ({ id, label: id, on: !isFit && shaped(stage, filmFrameRatio(id, stage)) })),
  ];
  if (chips.length < 2) return null;
  return (
    <div role="group" aria-label={t('plugin.cut.inspector.stage')} data-shape-chips="" className="flex h-7 items-center gap-0.5 rounded-[6px] bg-[var(--bg-raised)] p-0.5">
      {chips.map((chip) => (
        <button key={chip.label} type="button" aria-pressed={chip.on} disabled={disabled} data-shape={chip.id}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => { if (!chip.on) onCanvas(chip.id); }}
          className={`h-6 rounded-[5px] px-2 text-[12px] tabular-nums outline-none transition-colors focus-visible:shadow-[var(--focus-ring)] disabled:opacity-50 ${
            chip.on ? 'bg-[var(--bg-hover)] font-semibold text-[var(--text)]' : 'text-[var(--text-muted)] hover:text-[var(--text)]'
          }`}>
          {chip.label}
        </button>
      ))}
    </div>
  );
}
