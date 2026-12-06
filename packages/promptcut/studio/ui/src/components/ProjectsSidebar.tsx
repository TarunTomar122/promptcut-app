/**
 * Studio in a browser's projects window, its side bar: the person's account at the top; then the projects (the
 * window's home); ways to start a project on a workbench (the edit, the canvas); and at its foot the way to the desktop
 * app, the Community's news and this version, with what is new in it and an update when there is one. (The desktop app
 * has its own sidebar, components/DesktopNavigation.)
 */
import React from 'react';
import { House, MonitorDown, Shapes } from 'lucide-react';
import { api, type StudioVersion } from '@/api';
import { useLanguage, useT } from '@/i18n';
import { studioHost, useHostUpdate } from '@/lib/host';
import { usePlugins } from '@/lib/plugins';
import { markOf } from '@/lib/marks';
import { showWhatsNew } from '@/lib/whats-new';
import { BRAND_FILL, DesktopDialog } from './DesktopDialog';
import styles from './ProjectsSidebar.module.css';

const ICON = { size: 16, strokeWidth: 1.6, 'aria-hidden': true } as const;

export function ProjectsSidebar({ onPlace, onStart, starting }: {
  onPlace: () => void;
  /** a new project, opened on this workbench */
  onStart: (workbench: string) => void;
  starting: boolean;
}) {
  const t = useT();
  const language = useLanguage();
  /* the workbenches a project is shown in (the one it opens on, those kept beside it), each a way to start one */
  const starts = usePlugins().filter((p) => p.on && p.workbench && (p.start || p.kept));
  const row = (icon: React.ReactNode, label: string) => (
    <button type="button" className={styles.row} aria-current="page" data-projects-place="projects" onClick={onPlace}>
      {icon}<span>{label}</span>
    </button>
  );
  const start = (workbench: string, icon: React.ReactNode, label: string, note: string) => (
    <button type="button" className={styles.row} title={note} disabled={starting} data-projects-start={workbench} onClick={() => onStart(workbench)}>
      {icon}<span>{label}</span>
    </button>
  );
  return (
    <nav className={styles.side} aria-label={t('projects.sideProjects')}>
      <div className={styles.group}>
        {row(<House {...ICON} />, t('projects.sideProjects'))}
      </div>
      <div className={styles.heading}>{t('projects.sideStart')}</div>
      <div className={styles.group}>
        {starts.map((p) => {
          const Mark = markOf(p.icon) ?? Shapes;
          const title = p.title?.[language] ?? p.title?.en ?? p.id;
          return <React.Fragment key={p.id}>{start(p.workbench!, <Mark {...ICON} />, title, t('projects.sideStartOn').replace('{name}', title))}</React.Fragment>;
        })}
      </div>
      <div className={styles.foot}>
        {studioHost ? null : <DesktopCard />}
        <VersionCard />
      </div>
    </nav>
  );
}

function DesktopCard() {
  const t = useT();
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button type="button" data-projects-desktop="" onClick={() => setOpen(true)}
        className="promptcut-brand-button flex w-full flex-col items-start gap-1.5 rounded-[12px] p-3 text-left"
        style={{ ...BRAND_FILL, background: 'linear-gradient(135deg, var(--brand-wind-from), var(--brand-wind-to))' }}>
        <span className="flex items-center gap-1.5 text-[13px] font-semibold"><MonitorDown size={15} strokeWidth={2.1} aria-hidden />{t('nav.desktopGet')}</span>
        <span className="text-[11.5px] leading-[16px]" style={{ opacity: 0.8 }}>{t('desktop.webLimited')}</span>
      </button>
      <DesktopDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}

function VersionCard() {
  const t = useT();
  const [info, setInfo] = React.useState<StudioVersion | null>(null);
  React.useEffect(() => { void api.version().then(setInfo).catch(() => {}); }, []);
  const ready = useHostUpdate();
  if (!info) return null;
  /* nothing to restart for: the whole card is one button, to what is new in this version */
  if (!ready && !(info.newer && info.latest)) {
    return (
      <button type="button" className={`${styles.version} ${styles.versionButton}`} data-projects-version={info.version} onClick={showWhatsNew}>
        <strong>{t('projects.versionLine').replace('{version}', info.version)}</strong>
        <small>{t('projects.versionNotes')}</small>
      </button>
    );
  }
  return (
    <div className={styles.version} data-projects-version={info.version}>
      <strong>{t('projects.versionLine').replace('{version}', info.version)}</strong>
      {ready ? (
        <>
          <small>{t('projects.versionReady').replace('{version}', ready.update.version)}</small>
          <button type="button" className={styles.versionAction} disabled={ready.update.status === 'installing'} onClick={() => void ready.restart()}>{t('projects.versionRestart')}</button>
        </>
      ) : info.newer && info.latest ? (
        <small>{t('projects.versionNewer').replace('{version}', info.latest)}</small>
      ) : null}
    </div>
  );
}
