/**
 * What is picked, set up over the app's chat column (apps/desktop: #pc-chat) instead of in the library's place, so the
 * tool open at the left (Effects, Text, Music…) stays open while the thing just put in is adjusted. Two tabs at the top:
 * Settings (this) and Chat (the conversation under it, the pick kept; only a small "Clip settings" pill stays).
 *
 * It lives in a layer of its own on the page, laid over the chat's pane, never inside the chat's element: in there the
 * chat would take its keys (Esc stops a turn) and Studio would leave them alone (typing-target `inHostPanel`), so Space
 * and undo would stop working after a setting is touched. Without a chat column (the web Studio, the chat hidden or too
 * narrow, the assets drawer filling it) the settings take the library's place as before.
 */
import * as React from 'react';
import { createPortal } from 'react-dom';
import { MessageSquare, SlidersHorizontal } from 'lucide-react';

/** Narrower than this, the column is no place for the settings. */
const CHAT_MIN = 300;
/** Over the chat's column (40), under menus, popovers and dialogs. */
const LAYER_Z = 41;

export type ChatSide = { host: HTMLElement; width: number };

/** The chat's column while it can hold the settings: shown, wide enough, and not lent to the assets drawer. */
export function useChatSide(): ChatSide | null {
  const [side, setSide] = React.useState<ChatSide | null>(null);
  React.useEffect(() => {
    const host = document.getElementById('pc-chat');
    if (!host) return undefined;
    const read = () => {
      const width = Math.round(paneOf(host).getBoundingClientRect().width);
      const ok = !host.hidden && !host.hasAttribute('data-assets-open') && width >= CHAT_MIN;
      setSide((was) => (!ok ? null : was && was.width === width ? was : { host, width }));
    };
    read();
    const sized = new ResizeObserver(read);
    sized.observe(host);
    const changed = new MutationObserver(read);
    changed.observe(host, { attributes: true, attributeFilter: ['hidden', 'data-assets-open', 'style'] });
    return () => { sized.disconnect(); changed.disconnect(); };
  }, []);
  return side;
}

/** The chat's pane: the column's first box (the column itself carries the gaps around it). */
function paneOf(host: HTMLElement): HTMLElement {
  return (host.firstElementChild as HTMLElement | null) ?? host;
}

type Box = { top: number; left: number; width: number; height: number };

/** Where the chat's pane is on the page, kept as it moves or resizes. */
function usePaneBox(host: HTMLElement): Box | null {
  const [box, setBox] = React.useState<Box | null>(null);
  React.useLayoutEffect(() => {
    let pane = paneOf(host);
    const read = () => {
      const r = pane.getBoundingClientRect();
      setBox((was) => (was && was.top === r.top && was.left === r.left && was.width === r.width && was.height === r.height
        ? was : { top: r.top, left: r.left, width: r.width, height: r.height }));
    };
    const sized = new ResizeObserver(read);
    sized.observe(host);
    sized.observe(pane);
    /* the chat may put its pane back (mountChat), and the column moves without resizing when its side changes */
    const changed = new MutationObserver(() => {
      const now = paneOf(host);
      if (now !== pane) { sized.unobserve(pane); pane = now; sized.observe(pane); }
      read();
    });
    changed.observe(host, { childList: true, attributes: true, attributeFilter: ['style', 'data-side', 'data-workspace-bounds', 'hidden'] });
    window.addEventListener('resize', read);
    read();
    return () => { sized.disconnect(); changed.disconnect(); window.removeEventListener('resize', read); };
  }, [host]);
  return box;
}

export function ChatSideSettings({ host, tab, onTab, title, children }: {
  host: HTMLElement;
  tab: 'settings' | 'chat';
  onTab: (tab: 'settings' | 'chat') => void;
  title?: string;
  children: React.ReactNode;
}) {
  const box = usePaneBox(host);
  if (!box) return null;
  const tabClass = (on: boolean) => `flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2.5 text-[12.5px] outline-none transition-colors focus-visible:shadow-[var(--focus-ring)] ${
    on ? 'bg-[var(--bg-hover)] font-semibold text-[var(--text)]' : 'text-[var(--text-muted)] hover:text-[var(--text)]'}`;
  /* the chat looked at: only a way back to the settings, in the pane's top corner */
  if (tab === 'chat') {
    return createPortal(
      <button type="button" onClick={() => onTab('settings')} data-chat-side-tab="settings" data-chat-side-pill=""
        style={{ position: 'fixed', zIndex: LAYER_Z, top: box.top + 8, left: box.left + box.width - 8, transform: 'translateX(-100%)' }}
        className="flex h-7 max-w-[220px] items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-panel)] px-3 text-[12px] font-medium text-[var(--text)] shadow-sm outline-none hover:bg-[var(--bg-hover)] focus-visible:shadow-[var(--focus-ring)]">
        <SlidersHorizontal size={12} aria-hidden className="shrink-0" /><span className="truncate">{title ? `${title} settings` : 'Clip settings'}</span>
      </button>, document.body,
    );
  }
  return createPortal(
    <div data-inspector-in-chat="" style={{ position: 'fixed', zIndex: LAYER_Z, top: box.top, left: box.left, width: box.width, height: box.height }}
      className="flex min-h-0 flex-col overflow-hidden rounded-[var(--r-lg)] bg-[var(--bg-panel)]">
      <div role="tablist" aria-label="Chat column" className="flex shrink-0 items-center gap-1 border-b border-[var(--border)] bg-[var(--bg-panel)] px-2 py-1.5" data-chat-side-tabs="">
        <button type="button" role="tab" aria-selected className={tabClass(true)} data-chat-side-tab="settings">
          <SlidersHorizontal size={13} aria-hidden className="shrink-0" /><span className="truncate">{title || 'Settings'}</span>
        </button>
        <button type="button" role="tab" aria-selected={false} className={tabClass(false)} onClick={() => onTab('chat')} data-chat-side-tab="chat">
          <MessageSquare size={13} aria-hidden className="shrink-0" />Chat
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </div>, document.body,
  );
}
