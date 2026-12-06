import React from 'react';
import { createPortal } from 'react-dom';
import { Upload } from 'lucide-react';
import { useT } from '@/i18n';
import { studioHost } from '@/lib/host';
import type { Plugin } from '@/lib/plugins';
import { sideHistory } from '@/lib/side-history';
import { useSidePageHost } from '@/lib/side-page';
import { closePlugins, openPlugins, showPluginsPage, usePluginsWindow } from '@/lib/plugins-window';
import { LargeDialog, LargeDialogSearch } from './LargeDialog';
import { PluginsPane } from './library/PluginsPane';

export function PluginsWindow({ projectId, onWorkbenchOn, onShowWorkbench }: {
  projectId: string | null;
  onWorkbenchOn?: (plugin: Plugin) => void;
  onShowWorkbench?: (plugin: Plugin) => void;
}) {
  const t = useT();
  const { open, page, query: asked, sub } = usePluginsWindow();
  const host = useSidePageHost();
  const [query, setQuery] = React.useState('');
  const search = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => { if (open) setQuery(asked ?? ''); }, [open, asked]);
  React.useEffect(() => {
    if (open && host) sideHistory.here({ page: 'plugins', item: page, sub: sub ?? null });
  }, [open, host, page, sub]);
  React.useEffect(() => sideHistory.register('plugins', (spot) => {
    if (spot.page === 'plugins') openPlugins({ page: spot.item, sub: spot.sub });
  }), []);
  if (!open) return null;
  const title = t('desktopNavigation.libTools');
  const dialog = (
    <LargeDialog embedded={Boolean(host)} label={title} closeLabel={t('assetDrawer.closePlugins')} onClose={closePlugins} focusFirst={search}
      onEscape={() => { if (!page) return false; showPluginsPage(null); return true; }}>
      <div className="flex items-center gap-3 px-6 py-4">
        {page ? <button type="button" className="side-page-quiet" onClick={() => showPluginsPage(null)}>{t('gallery.back')}</button> :
          <LargeDialogSearch ref={search} value={query} placeholder={t('desktopNavigation.libSearchPlugins')} onChange={setQuery} />}
        {studioHost?.skills?.add ? <button type="button" className="side-page-primary" onClick={() => studioHost?.skills?.add?.()}>
          <Upload size={14} aria-hidden />{t('assetDrawer.importAny')}
        </button> : null}
      </div>
      <PluginsPane sub={sub ?? null} query={query} projectId={projectId} opened={page} onOpen={showPluginsPage}
        {...(onWorkbenchOn ? { onWorkbenchOn } : {})} onShowWorkbench={onShowWorkbench} />
    </LargeDialog>
  );
  return host ? createPortal(dialog, host) : dialog;
}
