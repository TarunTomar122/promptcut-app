import * as React from 'react';
import { Settings } from 'lucide-react';
import { ContextMenu, type ContextMenuEntry } from '../ContextMenu';
import detail from './DetailPage.module.css';

/** A page's button: the first thing to do filled, the others quiet, one that takes away in the warning's colour. */
export function PageButton({ kind = 'quiet', busy = false, children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'main' | 'quiet' | 'danger'; busy?: boolean }) {
  const look = kind === 'main' ? 'bg-[var(--primary)] text-[var(--on-primary)] hover:bg-[var(--primary-hover)] font-semibold px-5'
    : kind === 'danger' ? 'bg-[var(--bg-field)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--err)] px-4'
      : 'bg-[var(--bg-field)] text-[var(--text)] hover:bg-[var(--bg-hover)] px-4';
  return (
    <button type="button" {...props} disabled={props.disabled || busy}
      className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-full text-[13.5px] font-medium transition active:scale-[0.97] disabled:opacity-45 ${look}`}>
      {busy ? <span aria-hidden className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" /> : null}
      {children}
    </button>
  );
}

/** Manage: a gear opening what can be done with one of the person's own (Turn off, Remove, its page). */
export function ManageButton({ label, items }: { label: string; items: readonly ContextMenuEntry[] }) {
  const [at, setAt] = React.useState<{ x: number; y: number; top: number } | null>(null);
  const button = React.useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={button} type="button" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={Boolean(at)} data-manage=""
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setAt(at ? null : { x: r.right, y: r.bottom + 4, top: r.top - 4 }); }}
        className={`grid h-8 w-8 place-items-center rounded-[8px] transition hover:bg-[var(--bg-pressed)] hover:text-[var(--text)] ${at ? 'bg-[var(--bg-pressed)] text-[var(--text)]' : 'text-[var(--text-muted)]'}`}>
        <Settings size={16} strokeWidth={1.7} aria-hidden />
      </button>
      {at ? <ContextMenu x={at.x} y={at.y} align="end" flipTo={at.top} trigger={button} items={items} onClose={() => setAt(null)} /> : null}
    </>
  );
}

/**
 * A work page's parts as tabs, as Figma's resource pages have About | Comments: each its name and how many it holds
 * when that is counted; pressed, its part is shown under them. The one shown is bold with a line under it, and the
 * others keep their places (each keeps the width it has bold).
 */
export function WorkTabs<K extends string>({ tabs, at, onAt }: { tabs: ReadonlyArray<{ id: K; label: string; count?: number | null | undefined }>; at: K; onAt: (id: K) => void }) {
  return (
    <div role="tablist" className={detail.tabs} data-work-tabs="">
      {tabs.map((tab) => (
        <button key={tab.id} type="button" role="tab" aria-selected={tab.id === at} onClick={() => onAt(tab.id)} data-work-tab={tab.id}>
          <span data-label={tab.label}><b>{tab.label}</b></span>
          {tab.count ? <small>{tab.count.toLocaleString('en')}</small> : null}
        </button>
      ))}
    </div>
  );
}
