/**
 * The inspector's bar of categories (InspectorWorkspace, InspectorPanel): a word each, the one shown in the accent and
 * underlined. As many as fit the pane's width show (it can be 280 px); the rest are under More, a menu, and the one
 * shown is always on the bar. ← → (Home, End) go through all of them, those under More too.
 */
import * as React from 'react';
import { Check, Ellipsis } from 'lucide-react';
import { Popover } from 'promptcut/studio/ui';
import { shownTabs } from '../lib/tab-overflow';
import styles from './InspectorWorkspace.module.css';

export type TabBarItem = {
  id: string;
  label: string;
  /** Data attributes the tab carries (data-plugin-tab, data-inspector-tab). */
  attrs?: Record<string, string>;
};

/* the tabs that do not fit: named for a reader of the page, drawn as three dots (a clip has a tab called More) */
const MORE = 'More tabs';

export function InspectorTabBar({ tabs, active, onChoose, label, keyboard = false, tabId, panelId }: {
  tabs: readonly TabBarItem[];
  active: string | undefined;
  onChoose: (id: string) => void;
  label: string;
  /** Roving focus and the arrow keys (a tablist of its own panel). */
  keyboard?: boolean;
  /** The id of a tab's button, and of the panel they show: aria-controls / aria-labelledby. */
  tabId?: (id: string) => string;
  panelId?: string;
}) {
  const bar = React.useRef<HTMLDivElement>(null);
  const measure = React.useRef<HTMLDivElement>(null);
  const [fit, setFit] = React.useState<{ widths: number[]; room: number; more: number } | null>(null);
  const [menu, setMenu] = React.useState(false);
  const key = tabs.map((x) => `${x.id}\u0000${x.label}`).join('\u0001');

  React.useLayoutEffect(() => {
    const el = bar.current;
    const m = measure.current;
    if (!el || !m) return;
    const read = () => {
      const cells = [...m.children] as HTMLElement[];
      const widths = cells.slice(0, tabs.length).map((c) => c.getBoundingClientRect().width);
      const more = cells[tabs.length]?.getBoundingClientRect().width ?? 0;
      const style = getComputedStyle(el);
      const room = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      setFit((before) => before && before.room === room && before.more === more && before.widths.join() === widths.join() ? before : { widths, room, more });
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const activeIndex = tabs.findIndex((x) => x.id === active);
  const shown = fit && fit.widths.length === tabs.length && fit.room > 0
    ? shownTabs(fit.widths, fit.room, fit.more, activeIndex)
    : tabs.map((_, i) => i);
  const hidden = tabs.filter((_, i) => !shown.includes(i));

  const choose = (id: string, focus: boolean) => {
    onChoose(id);
    setMenu(false);
    if (focus) requestAnimationFrame(() => bar.current?.querySelector<HTMLElement>(`[data-tab-key="${CSS.escape(id)}"]`)?.focus());
  };

  return (
    <div className={styles.tabs} ref={bar} role="tablist" aria-label={label} onKeyDown={keyboard ? (event) => {
      if (!tabs.length || !(event.target as Element).closest('[role="tab"]')) return;
      const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (!delta && event.key !== 'Home' && event.key !== 'End') return;
      event.preventDefault();
      event.stopPropagation();
      const at = Math.max(0, activeIndex);
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (at + delta + tabs.length) % tabs.length;
      choose(tabs[index]!.id, true);
    } : undefined}>
      <div ref={measure} className={styles.measure} aria-hidden>
        {tabs.map((x) => <span key={x.id} className={styles.tab}>{x.label}</span>)}
        <span className={styles.tab}><Ellipsis size={16} /></span>
      </div>
      {shown.map((i) => {
        const x = tabs[i]!;
        const on = x.id === active;
        return (
          <button key={x.id} type="button" role="tab" data-tab-key={x.id} aria-selected={on}
            {...(tabId ? { id: tabId(x.id) } : {})}
            {...(panelId ? { 'aria-controls': panelId } : {})}
            {...(keyboard ? { tabIndex: on ? 0 : -1 } : {})}
            className={`${styles.tab} ${on ? styles.selectedTab : ''}`}
            onClick={() => choose(x.id, false)}
            {...x.attrs}>
            {x.label}
          </button>
        );
      })}
      {hidden.length ? (
        <Popover
          open={menu}
          onOpenChange={setMenu}
          placement="auto"
          align="end"
          trigger={(
            <button type="button" aria-haspopup="menu" aria-expanded={menu} aria-label={MORE} title={MORE} data-inspector-more-tabs=""
              className={styles.tab} onClick={() => setMenu(!menu)}>
              <Ellipsis size={16} aria-hidden />
            </button>
          )}
        >
          <div role="menu" aria-label={MORE} data-film-inspector="" className="pc-menu" style={{ minWidth: 160 }}>
            {hidden.map((x) => (
              <button key={x.id} type="button" role="menuitem" className="pc-menu-item" onClick={() => choose(x.id, false)} {...x.attrs}>
                <span className="min-w-0 flex-1 truncate">{x.label}</span>
                {x.id === active ? <Check aria-hidden /> : null}
              </button>
            ))}
          </div>
        </Popover>
      ) : null}
    </div>
  );
}
