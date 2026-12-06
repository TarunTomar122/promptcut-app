import { Settings2 } from 'lucide-react';
import { useT } from '@/i18n';
import { BrandLogo } from './BrandLogo';
import type { SettingsSection } from './settings/SettingsModal';
import styles from './AppMenu.module.css';

export function AppMenu({ onSettings, sidebar = false }: { onSettings: (section: SettingsSection) => void; sidebar?: boolean }) {
  const t = useT();
  const label = t('settings.title');
  return (
    <button type="button" aria-label={label} title={label} onClick={() => onSettings('general')}
      className={sidebar ? styles.sidebarAccount : 'flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]'}>
      {sidebar ? <><Settings2 size={16} aria-hidden /><span className={styles.sidebarName}>{label}</span></> : <BrandLogo size={15} />}
    </button>
  );
}
