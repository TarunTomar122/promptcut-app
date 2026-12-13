import { CircleArrowDown, Loader2 } from 'lucide-react';

import { useT } from '@/i18n';
import { showUpdate } from '@/lib/desktop-release';
import { useHostUpdate } from '../lib/host';
import { Tooltip } from './Tooltip';

const WAITING = { 'agent-busy': 'update.agentBusy', exporting: 'update.exporting', 'install-failed': 'update.installFailed', unsure: 'update.unsure', failed: 'update.failed', paused: 'update.paused' } as const;
/* an update installing by itself once the agent or the export is done (the app's release server) */
const INSTALL_WAITING = { 'agent-busy': 'update.waitAgent', exporting: 'update.waitExport' } as const;

export function UpdateButton() {
  const t = useT();
  const host = useHostUpdate();
  if (!host) return null;
  const { update, restart } = host;
  const words = (key: string) => t(key).replace('{version}', update.version);
  const muted = 'min-w-0 truncate text-[12px] text-[var(--text-muted)]';
  if (update.status === 'downloading') {
    const progress = Math.round(update.progress ?? 0);
    return (
      <span role="status" className="flex h-[26px] shrink-0 items-center gap-2 px-2 text-[12px] text-[var(--text-muted)]">
        {words('update.downloading')}
        <span className="h-1 w-20 overflow-hidden rounded-full bg-[var(--bg-field)]" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
          <span className="block h-full rounded-full bg-[var(--accent)] transition-[width]" style={{ width: `${Math.max(2, progress)}%` }} />
        </span>
      </span>
    );
  }
  if (update.status === 'installing') {
    const waiting = update.waiting === 'agent-busy' || update.waiting === 'exporting' ? t(INSTALL_WAITING[update.waiting]) : null;
    return (
      <span role="status" className="flex h-[26px] shrink-0 items-center gap-1.5 rounded-md px-2 text-[12px] text-[var(--text-muted)]">
        <Loader2 size={13} className="animate-spin" />
        {waiting ?? t('update.installing')}
      </span>
    );
  }
  const waiting = update.waiting ? words(WAITING[update.waiting]) : null;
  const available = update.status === 'available';
  return (
    <>
      {available && !waiting ? <span className={muted}>{words('update.available')} ·</span> : null}
      <Tooltip label={waiting ?? words(available ? 'update.available' : 'update.ready')} side="bottom">
        <button type="button" onClick={available ? showUpdate : () => void restart()}
          className="flex h-[26px] shrink-0 items-center gap-1.5 rounded-md bg-[var(--accent-soft)] px-2 text-[12px] font-medium text-[var(--accent)] transition hover:brightness-110">
          <CircleArrowDown size={14} />
          {t(available ? 'update.update' : 'update.restart')}
        </button>
      </Tooltip>
      {waiting ? <span role="status" className={muted}>{waiting}</span> : null}
    </>
  );
}
