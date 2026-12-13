import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDownToLine, Check, Film, Layers, Scissors, X } from 'lucide-react';
import { api } from '@/api';
import { useT } from '@/i18n';
import { studioHost, useHostUpdate, type HostUpdateState } from '@/lib/host';
import { compareVersions, WHATS_NEW_EVENT } from '@/lib/whats-new';
import { DESKTOP_RELEASE, highlights, LATER_KEY, OFFER_EVENT } from '@/lib/desktop-release';
import artwork from './update-cover.svg';
import styles from './DesktopUpdates.module.css';

const icons = [Scissors, Film, Layers];

export function DesktopUpdates({ home }: { home: boolean }) {
  const t = useT();
  const host = useHostUpdate();
  const [state, setState] = useState<HostUpdateState>();
  const [open, setOpen] = useState<'offer' | 'installed' | null>(null);
  const [seen, setSeen] = useState<string | null>();
  const [hidden, setHidden] = useState(() => {
    try { return localStorage.getItem(LATER_KEY); } catch { return null; }
  });
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState(false);

  useEffect(() => {
    const off = studioHost?.update?.onState?.(s => {
      setState(s);
      if (s.showOffer) setOpen('offer');
    });
    const offer = () => setOpen('offer');
    const installed = () => setOpen('installed');
    window.addEventListener(OFFER_EVENT, offer);
    window.addEventListener(WHATS_NEW_EVENT, installed);
    let live = true;
    void api.prefs().then(p => { if (live) setSeen(p.seenVersion ?? null); })
      .catch(() => { if (live) setSeen(null); });
    return () => {
      live = false;
      off?.();
      window.removeEventListener(OFFER_EVENT, offer);
      window.removeEventListener(WHATS_NEW_EVENT, installed);
    };
  }, []);

  const current = state?.version;
  const update = host?.update;
  const next = update?.status === 'available' ? update.version : null;
  const installed = open === 'installed';
  const version = installed ? current : update?.version;
  useEffect(() => {
    if (seen === undefined || !current || current === '0.0.0') return;
    if (!seen || (current !== DESKTOP_RELEASE.version && compareVersions(seen, current) < 0)) {
      setSeen(current);
      void api.setPrefs({ seenVersion: current }).catch(() => {});
      return;
    }
    // Never interrupt a project, a draft, another dialog or a background window.
    if (!home || open) return;
    const show = () => {
      if (!document.hasFocus() || document.querySelector('dialog[open],[aria-modal="true"]')) return;
      const field = document.activeElement;
      if (field?.matches('textarea,input,[contenteditable="true"]') &&
          (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field.value : field.textContent)) return;
      if (next && next !== hidden && !update?.waiting) setOpen('offer');
      else if (!next && !update && current === DESKTOP_RELEASE.version && compareVersions(seen, current) < 0) setOpen('installed');
    };
    const timer = window.setTimeout(show, 650);
    window.addEventListener('focus', show);
    return () => { window.clearTimeout(timer); window.removeEventListener('focus', show); };
  }, [current, home, open, seen, next, hidden, update]);

  const close = () => {
    if (installed && current && (!seen || compareVersions(seen, current) < 0)) {
      setSeen(current);
      void api.setPrefs({ seenVersion: current }).catch(() => {});
    } else if (!installed && next) {
      setHidden(next);
      try { localStorage.setItem(LATER_KEY, next); } catch { /* remembered in this window */ }
    }
    setOpen(null);
    setProblem(false);
  };

  const dialog = useRef<HTMLDialogElement>(null);
  const visible = !!open && !!version;
  // An offer withdrawn by a later feed check must not reopen on a different project.
  useEffect(() => {
    if (open === 'offer' && state?.status === 'current') setOpen(null);
  }, [open, state?.status]);
  useEffect(() => {
    const el = dialog.current;
    if (!visible || !el) return;
    el.showModal();
    return () => el.close();
  }, [visible]);

  if (!visible || !version) return null;
  const { title, features } = installed ? DESKTOP_RELEASE : highlights(state?.notes, t('update.newTitle'));
  const busy = !installed && (starting || !next);
  const progress = update?.status === 'downloading' ? Math.round(Math.min(100, Math.max(0, update.progress ?? 0))) : null;
  const waiting = update?.waiting;
  const error = waiting === 'paused' ? t('update.paused') : waiting === 'unsure' ? t('update.unsure')
    : problem || waiting === 'failed' ? t('update.failed') : null;
  const message = progress !== null ? t('update.downloadProgress').replace('{percent}', String(progress))
    : waiting === 'agent-busy' ? t('update.waitAgent') : waiting === 'exporting' ? t('update.waitExport')
    : starting && next ? t('update.starting') : t('update.installing');
  const install = async () => {
    if (!host || busy || !next) return;
    setStarting(true);
    setProblem(false);
    try {
      const result = await host.restart();
      if (!result.ok && result.error !== 'move') setProblem(true);
    } catch { setProblem(true); }
    finally { setStarting(false); }
  };

  return createPortal(
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="release-title"
      onCancel={e => { e.preventDefault(); close(); }}
      onKeyDown={e => e.stopPropagation()}>
      <div className={styles.cover}>
        <img src={artwork} alt="" />
        <span className={styles.version}>Promptcut {version}</span>
        <button className={styles.close} type="button" aria-label={t('whatsNew.close')} onClick={close}><X size={17} /></button>
      </div>
      <div className={styles.body}>
        <p className={styles.label}>{t(installed ? 'update.installedLabel' : 'update.offerLabel')}</p>
        <h2 id="release-title">{title}</h2>
        <ul>
          {features.map(({ name, detail }, index) => {
            const Icon = icons[index] ?? Check;
            return <li key={index}>
              <Icon size={18} strokeWidth={1.8} aria-hidden />
              <div>{name && <strong>{name}</strong>}<p>{detail}</p></div>
            </li>;
          })}
        </ul>
      </div>
      <footer>
        {installed ? <button type="button" className={styles.primary} onClick={close}>{t('update.done')}</button>
          : busy ? <>
            <div role="status" className={styles.status}>{message}
              {progress !== null && <progress aria-label={message} value={progress} max={100} />}
            </div>
            <button type="button" onClick={close}>{t('update.hide')}</button>
          </> : <>
            {error && <span className={styles.status} role="alert">{error}</span>}
            <button type="button" onClick={close}>{t('update.later')}</button>
            <button type="button" className={styles.primary} onClick={install}><ArrowDownToLine size={16} />{t('update.install')}</button>
          </>}
      </footer>
    </dialog>, document.body,
  );
}
