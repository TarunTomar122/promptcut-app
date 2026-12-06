/** Set up Cutout when a local model is already present. */
import React from 'react';
import { createPortal } from 'react-dom';
import { Cpu, Scissors, X } from 'lucide-react';
import { useLocalModels, useProviders, useT } from 'promptcut/studio/react';
import { sizeText } from 'promptcut/studio';

/** the model that cuts out on this computer */
const MODEL = 'birefnet-lite';

export function CutoutSetup({ onReady, onClose }: {
  /** the cut-out can be made now */
  onReady: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const local = useLocalModels();
  const providers = useProviders();
  const model = local.models?.find((m) => m.id === MODEL) ?? null;
  const [asked, setAsked] = React.useState(false);
  const done = React.useRef(false);
  const ready = Boolean(model?.installed && model.on && providers.state?.use.cutout);

  /* The model change can finish before the provider status updates. */
  React.useEffect(() => {
    if (!asked || !model?.installed) return;
    if (model.on && !providers.state?.use.cutout) { void providers.reload(); return; }
  }, [asked, model?.installed, model?.on, providers.state?.use.cutout]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => {
    if (!ready || !asked || done.current) return;
    done.current = true;
    onReady();
  }, [ready, asked]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.isComposing) { event.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [onClose]);

  const busy = asked && !local.problem;

  return createPortal(
    <div className="cv-fade fixed inset-0 z-[2010] flex items-center justify-center bg-black/45 p-6" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div role="dialog" aria-label={t('plugin.canvas.canvas.cutout.title')}
        className="cv-grow relative w-[min(440px,100%)] overflow-hidden rounded-[20px] border-[0.5px] !border-[var(--cv-float-line)] bg-[var(--cv-modal)] text-[var(--cv-ink)] shadow-[var(--cv-float-shadow)]">
        <button type="button" aria-label={t('plugin.canvas.canvas.outline.close')} onClick={onClose}
          className="absolute right-3 top-3 flex h-7 w-7 items-center justify-center rounded-[8px] text-[var(--cv-ink-3)] transition hover:bg-[var(--cv-float-hover)] hover:text-[var(--cv-ink)]"><X size={15} /></button>
        <div className="px-6 pb-5 pt-6">
          <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-[12px] bg-[linear-gradient(135deg,color-mix(in_srgb,var(--cv-edge-lit)_30%,var(--cv-chip)),var(--cv-chip))] text-[var(--cv-ink)]">
            <Scissors size={20} strokeWidth={1.75} />
          </div>
          <h2 className="text-[16px] font-semibold tracking-[-0.01em]">{t('plugin.canvas.canvas.cutout.title')}</h2>
          <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--cv-ink-2)]">
            {t(model?.installed ? 'plugin.canvas.canvas.cutout.body' : !local.models && !local.problem
              ? 'plugin.canvas.canvas.cutout.preparing' : 'plugin.canvas.canvas.cutout.unavailable')}
          </p>
          {model?.installed ? (
            <div className="mt-4 flex items-center gap-3 rounded-[12px] bg-[var(--cv-chip)] px-3.5 py-3">
              <Cpu size={16} className="shrink-0 text-[var(--cv-ink-3)]" />
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium">{model.name}</div>
                <div className="mt-0.5 truncate text-[11.5px] text-[var(--cv-ink-3)]">
                  {[model.bytes ? sizeText(model.bytes) : null, model.license, model.by].filter(Boolean).join(' · ')}
                </div>
              </div>
              <span className="shrink-0 text-[11.5px] text-[var(--cv-ink-3)]">{t('plugin.canvas.canvas.cutout.here')}</span>
            </div>
          ) : null}
          {local.problem ? <p role="alert" className="mt-3 text-[12px] text-[var(--err)]">{local.problem}</p> : null}
        </div>
        {model?.installed ? (
          <div className="flex items-center justify-end gap-2 border-t !border-[var(--cv-float-line)] px-5 py-3.5">
            <button type="button" disabled={busy} onClick={() => {
              setAsked(true);
              if (!model.on) void local.turn(MODEL, true);
            }}
              className="flex h-9 items-center gap-1.5 rounded-full bg-[var(--cv-invert)] px-4 text-[13px] font-medium text-[var(--cv-on-invert)] transition hover:opacity-90 disabled:opacity-40">
              <Scissors size={13} />{t(busy ? 'plugin.canvas.canvas.cutout.preparing' : 'plugin.canvas.canvas.cutout.go')}
            </button>
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
