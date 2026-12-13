import * as React from 'react';
import { Lock, Sparkles } from 'lucide-react';
import { useT } from 'promptcut/studio/react';
import {
  inspectorActiveTab, inspectorTabForSection, inspectorTabs,
  type InspectorKind, type InspectorTab,
} from '../lib/inspector-sections';
import styles from './InspectorWorkspace.module.css';
import { InspectorTabBar } from './InspectorTabBar';

type WorkspaceContext = {
  /** The tab shown: one of the inspector's own, or the key of one a plugin added. */
  active: string;
  register: (id: string) => void;
  remove: (id: string) => void;
};

export const InspectorReadOnly = React.createContext(false);

/** A tab a plugin added to the inspector (extend/: `cut.inspector`), after the inspector's own: its key, its name, what it shows. */
export interface AddedTab { key: string; label: string; content: React.ReactNode }
/** The tabs plugins added for what is in hand now (ProjectView gives them). */
export const AddedTabs = React.createContext<readonly AddedTab[]>([]);
export const InspectorWorkspaceContext = React.createContext<WorkspaceContext | null>(null);

/** Navigation remains available on locked tracks; only controls that change the object are disabled. */
export function InspectorEditable({ children }: { children: React.ReactNode }) {
  const locked = React.useContext(InspectorReadOnly);
  return <fieldset disabled={locked} className="contents">{children}</fieldset>;
}

export function InspectorCategory({ tab, children }: { tab: InspectorTab; children: React.ReactNode }) {
  const workspace = React.useContext(InspectorWorkspaceContext);
  return <div hidden={Boolean(workspace && workspace.active !== tab)}>{children}</div>;
}

const rememberedTabs = new Map<InspectorKind, string>();
const sectionRequests = new Set<(id: string) => void>();
let pendingSection: string | null = null;

/** A mask command on the picture must reveal its category as well as unfold its controls. */
export function requestInspectorSection(id: string): void {
  pendingSection = id;
  for (const show of sectionRequests) show(id);
}

/** Categories sit directly above the selected object's property controls. */
/**
 * Asks the AI about what the inspector shows (the clips picked go to the chat as what the next message is about):
 * given by the editor where there is a chat, and drawn at the inspector's foot for a clip. None: no such button.
 */
export const InspectorAsk = React.createContext<{ ask: () => void; label: string } | null>(null);
/** The inspector's kinds that are clips of the timeline (the film itself, a layer inside a page and a transition are not). */
const CLIP_KINDS: ReadonlySet<string> = new Set(['video', 'image', 'audio', 'page', 'text', 'multiple']);

export function InspectorWorkspace({ kind, children, label, footer: ownFooter }: {
  kind: InspectorKind;
  children: React.ReactNode;
  label?: string;
  /** Pinned under what scrolls, always in view: the panel's own action (a B-roll spot's Make this B-roll). */
  footer?: React.ReactNode;
}) {
  const t = useT();
  const locked = React.useContext(InspectorReadOnly);
  const [preferred, setPreferred] = React.useState<string>(() => rememberedTabs.get(kind) ?? (kind === 'text' ? 'text' : kind === 'audio' ? 'sound' : 'properties'));
  const added = React.useContext(AddedTabs);
  const [sections, setSections] = React.useState<ReadonlySet<string>>(() => new Set());
  const scroll = React.useRef<HTMLDivElement>(null);
  const id = React.useId();
  const register = React.useCallback((key: string) => {
    setSections((before) => before.has(key) ? before : new Set(before).add(key));
  }, []);
  const remove = React.useCallback((key: string) => {
    setSections((before) => {
      if (!before.has(key)) return before;
      const next = new Set(before);
      next.delete(key);
      return next;
    });
  }, []);
  const own = inspectorTabs([...sections]);
  /* the inspector's own, then those plugins added */
  const tabs: string[] = [...own, ...added.map((a) => a.key)];
  const active = tabs.includes(preferred) ? preferred : own.length ? inspectorActiveTab(preferred as InspectorTab, own) : tabs[0] ?? 'properties';
  const labelOf = (tab: string) => added.find((a) => a.key === tab)?.label ?? t(`plugin.cut.inspector.workspace.tabs.${tab}`);
  const choose = (tab: string) => {
    setPreferred(tab);
    rememberedTabs.set(kind, tab);
    scroll.current?.scrollTo({ top: 0 });
  };
  React.useEffect(() => {
    const reveal = (section: string) => {
      if (!sections.has(section)) return;
      pendingSection = null;
      const category = inspectorTabForSection(section);
      setPreferred(category);
      rememberedTabs.set(kind, category);
      requestAnimationFrame(() => {
        [...(scroll.current?.querySelectorAll<HTMLElement>('[data-section]') ?? [])]
          .find((element) => element.dataset.section === section)?.scrollIntoView({ block: 'nearest' });
      });
    };
    sectionRequests.add(reveal);
    if (pendingSection) reveal(pendingSection);
    return () => { sectionRequests.delete(reveal); };
  }, [sections, kind]);
  const context = React.useMemo(() => ({ active, register, remove }), [active, register, remove]);
  const asking = React.useContext(InspectorAsk);
  const footer = ownFooter ?? (asking && CLIP_KINDS.has(kind) ? (
    <button type="button" data-inspector-ask="" onClick={asking.ask}
      className="flex h-8 w-full items-center justify-center gap-1.5 rounded-[var(--r-md)] bg-[var(--accent-soft)] px-3 text-[13px] font-medium text-[var(--accent)] outline-none transition hover:bg-[color-mix(in_srgb,var(--accent)_20%,transparent)] focus-visible:shadow-[var(--focus-ring),0_0_0_1px_var(--accent)]">
      <Sparkles size={14} aria-hidden /><span className="truncate">{asking.label}</span>
    </button>
  ) : null);

  return (
    <InspectorWorkspaceContext.Provider value={context}>
      <div className={`${styles.workspace} ${styles.controls}`} data-inspector-workspace role={label ? 'region' : undefined} aria-label={label}>
        {/* no categories (a B-roll spot): no empty bar over it */}
        {tabs.length ? <InspectorTabBar
          tabs={tabs.map((tab) => ({ id: tab, label: labelOf(tab), ...(added.some((a) => a.key === tab) ? { attrs: { 'data-plugin-tab': tab } } : {}) }))}
          active={active}
          onChoose={choose}
          label={t('plugin.cut.inspector.workspace.categories')}
          keyboard
          tabId={(tab) => `${id}-${tab}`}
          panelId={`${id}-content`}
        /> : null}
        {locked ? <div role="status" data-inspector-locked className={styles.locked}><Lock size={12} aria-hidden />{t('plugin.cut.inspector.trackLocked')}</div> : null}
        <div className={styles.scroll} ref={scroll} id={`${id}-content`}
          role={tabs.length ? 'tabpanel' : undefined}
          aria-labelledby={tabs.length ? `${id}-${active}` : undefined}>
          {children}
          {added.map((a) => <div key={a.key} hidden={active !== a.key} data-plugin-section={a.key}>{a.content}</div>)}
        </div>
        {footer ? <div className={styles.footer} data-inspector-footer="">{footer}</div> : null}
      </div>
    </InspectorWorkspaceContext.Provider>
  );
}

