import React from 'react';
import { studioHost } from '../../lib/host';
import type { SettingsSection } from './SettingsModal';

/** Both editor and launcher follow the native Settings command; each page has its own dialog. */
export function useSettings(firstRun = false) {
  const [section, setSection] = React.useState<SettingsSection | null>(null);
  React.useEffect(() => studioHost?.settings?.onOpen(() => setSection('general')), []);
  React.useEffect(() => {
    if (!firstRun || !studioHost?.onboarding) return;
    let live = true;
    void studioHost.onboarding.done().then((done) => {
      if (live && !done) setSection((current) => current ?? 'setup');
    }).catch(() => {});
    return () => { live = false; };
  }, [firstRun]);
  return [section, setSection] as const;
}
