/**
 * Settings, opened from the app menu at the top left: a search and the sections in groups on the left, the section on the
 * right as a page of titled groups. General (the account, the theme and the language), Agents (in an app with a chat: the agents
 * it can use), Services (which model makes each kind of media, and the services connected for it), the keyboard
 * shortcuts, Advanced and Developer; the search finds a section by any phrase on it. At the
 * foot of the nav, links to Promptcut's code and website.
 */
import React from 'react';
import { Settings2, Sun, Moon, Monitor, Bot, SquareTerminal, Loader2, ChevronLeft, CircleHelp } from 'lucide-react';
import { phrasesUnder, useLanguage, useT } from '@/i18n';
import { studioHost, type HostDeveloper, type HostUpdateState } from '@/lib/host';
import { showWhatsNew } from '@/lib/whats-new';

import { hasNotes } from '../WhatsNew';
import { showUpdate, DESKTOP_RELEASE } from '@/lib/desktop-release';
import { api, type StudioVersion } from '@/api';
import { AgentsSection } from './AgentsSection';
import { Onboarding, useSpeechSetup } from '../onboarding/Onboarding';
import { DiagnosticsGroup } from './DiagnosticsGroup';
import { SettingsButton, SettingsGroup, SettingsItem, SettingsPage, SettingsSegmented, SettingsSwitch } from './ui';
import { useThemeMode, type ThemeMode } from './theme';
import { StorageGroup, StorageEntry } from './StorageGroup';
import { sizeText } from '@/lib/local-models';
import { LargeDialog, LargeDialogGroup, LargeDialogPage, LargeDialogPlace, LargeDialogSearch } from '../LargeDialog';

/**
 * A page of Settings: Promptcut's own only. A plugin's settings, its keyboard shortcuts among them, are its own, opened
 * from its toolbar at the top bar's right (components/settings/PluginSettings), never mixed in here.
 */
export type SettingsSection = 'general' | 'agents' | 'developer' | 'setup' | 'speech';
type OwnSection = Exclude<SettingsSection, 'setup' | 'speech'>;

/* the nav, in groups: Promptcut's own, then help (Agents only inside an app with a chat: lib/host.ts `agents`;
   Developer always, for its diagnostics). Read as it is shown: the app may give Studio its host after this module
   has run (a build split into several files) */
const ownNav = (): Array<{ group: 'settings' | 'help'; sections: OwnSection[] }> => [
  { group: 'settings', sections: ['general', ...(studioHost?.agents ? ['agents' as const] : [])] },
  { group: 'help', sections: ['developer'] },
];


const SECTION_ICON: Record<OwnSection, React.ReactNode> = {
  general: <Settings2 size={18} strokeWidth={1.75} />,
  agents: <Bot size={18} strokeWidth={1.75} />,
  developer: <SquareTerminal size={18} strokeWidth={1.75} />,
};

/** what a search through each section reads: its name and every phrase it shows (Notifications only where it shows:
    inside an app that offers them, lib/host.ts `notifications`) */
const SECTION_WORDS: Record<OwnSection, string | string[]> = {
  general: ['settings.appearance', 'settings.storage', ...(studioHost?.notifications ? ['settings.notifications'] : [])],
  agents: 'settings.agents',
  developer: ['settings.developer', 'settings.report'],
};

export interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  /** Where it opens (General when not given). */
  section?: SettingsSection;
}

/** Opens on General each time, or on the section asked for. */
export function SettingsModal({ open, onClose, section: opening }: SettingsModalProps) {
  const t = useT();
  const language = useLanguage();
  const [section, setSectionNow] = React.useState<SettingsSection>(opening ?? 'general');
  const [resumeSetup, setResumeSetup] = React.useState(false);
  const onboarding = studioHost?.onboarding;
  // The dedicated dialog opens directly, without briefly mounting the previous Settings page.
  const speechSetup = useSpeechSetup(open && opening === 'speech', onClose);
  /* a page under General (Storage), opened from its row; any other section shown leaves it */
  const [sub, setSub] = React.useState<'storage' | null>(null);
  const setSection = (id: SettingsSection) => { setSectionNow(id); setSub(null); };
  const [query, setQuery] = React.useState('');
  const search = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => { if (open) { setSectionNow(opening ?? 'general'); setSub(null); setQuery(''); setResumeSetup(false); } }, [open, opening]);

  const nameOf = (id: SettingsSection) => t(`settings.sections.${id}`);

  /* the sections a search finds: by their names and by every phrase on them */
  const words = React.useMemo(() => Object.fromEntries((Object.keys(SECTION_WORDS) as OwnSection[]).map((id) => [
    id, [t(`settings.sections.${id}`), ...[SECTION_WORDS[id]].flat().flatMap((under) => phrasesUnder(under, language))].join('\n').toLowerCase(),
  ])) as Record<OwnSection, string>, [t, language]);
  const needle = query.trim().toLowerCase();
  const setupFound = onboarding && 'setup'.includes(needle);
  const nav = ownNav().map((group) => ({ ...group, sections: group.sections.filter((id) => !needle || words[id].includes(needle)) }))
    .filter((group) => group.sections.length > 0 || (group.group === 'help' && setupFound));
  const found = nav.flatMap((group) => group.sections);
  const showing = section !== 'setup' && section !== 'speech' && found.includes(section) ? section : found[0] ?? null;
  const iconOf = (id: OwnSection) => SECTION_ICON[id];

  if (!open) return null;
  if (opening === 'speech') return speechSetup;
  if (section === 'setup' && onboarding) {
    return <Onboarding host={onboarding} resume={resumeSetup} onClose={onClose}
      onAgents={() => { setResumeSetup(true); setQuery(''); setSection('agents'); }} />;
  }
  const close = () => { if (resumeSetup) setSection('setup'); else onClose(); };

  return (
    <LargeDialog labelledBy="settings-title" label={t('settings.title')} closeLabel={t('settings.done')} onClose={close} focusFirst={search}
      side={(
        <>
          <LargeDialogSearch ref={search} value={query} onChange={setQuery} placeholder={t('settings.search')} />
          {nav.map((group) => (
            <LargeDialogGroup key={group.group} title={t(group.group === 'help' ? 'settings.groups.help' : 'settings.title')}>
              {group.sections.map((id) => (
                <LargeDialogPlace key={id} active={showing === id} onClick={() => setSection(id)} icon={iconOf(id)}>
                  {nameOf(id)}
                </LargeDialogPlace>
              ))}
              {group.group === 'help' && setupFound && <LargeDialogPlace active={false} onClick={() => setSection('setup')} icon={<CircleHelp size={18} />}>Setup</LargeDialogPlace>}
            </LargeDialogGroup>
          ))}
          {found.length === 0 && !setupFound ? <p className="px-2.5 pt-4 text-[14px] text-[var(--text-faint)]">{t('settings.noResults')}</p> : null}
        </>
      )}>
      {/* one column in the middle of whatever room the window gives */}
      <LargeDialogPage pageKey={`${showing ?? 'none'}${showing === 'general' && sub ? `/${sub}` : ''}`} titleId="settings-title"
        title={showing === 'general' && sub ? (
          /* a page under General: the way back to it, then its own name */
          <span className="flex items-center gap-1.5">
            <button type="button" onClick={() => setSub(null)} data-settings-back=""
              className="-ml-2 flex items-center gap-0.5 rounded-[8px] px-2 py-0.5 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text)]">
              <ChevronLeft size={20} aria-hidden />{t('settings.sections.general')}
            </button>
            <span className="text-[var(--text-faint)]">/</span>
            {t('settings.storage.group')}
          </span>
        ) : showing ? nameOf(showing) : undefined}>
        {showing === 'general' && (sub === 'storage' ? <StorageGroup titled={false} /> : <GeneralSection onStorage={() => setSub('storage')} />)}
        {showing === 'agents' && <AgentsSection />}
        {showing === 'developer' && <DeveloperSection />}
      </LargeDialogPage>
    </LargeDialog>
  );
}

function GeneralSection({ onStorage }: { onStorage: () => void }) {
  const t = useT();
  const [mode, setMode] = useThemeMode();

  return (
    <SettingsPage>
      <SettingsGroup title={t('settings.appearance.group')}>
        <SettingsItem
          title={t('settings.appearance.theme')}
          description={t('settings.appearance.themeHint')}
          control={(
            <SettingsSegmented<ThemeMode>
              label={t('settings.appearance.theme')}
              value={mode}
              onChange={setMode}
              options={[
                { value: 'system', label: t('settings.appearance.system'), icon: <Monitor size={15} /> },
                { value: 'light', label: t('settings.appearance.light'), icon: <Sun size={15} /> },
                { value: 'dark', label: t('settings.appearance.dark'), icon: <Moon size={15} /> },
              ]}
            />
          )}
        />
      </SettingsGroup>
      {/* what Promptcut takes on this computer, and where its projects live: one row, its page a click away */}
      <SettingsGroup title={t('settings.storage.group')}>
        <StorageEntry onOpen={onStorage} />
      </SettingsGroup>
      <VoiceOverGroup />
      <CopyVideoGroup />
      {studioHost?.notifications ? <NotificationsGroup /> : null}
      {studioHost?.update?.onState ? <AppAboutGroup /> : <AboutGroup />}
    </SettingsPage>
  );
}

type DownloadModel = { name: string; bytes: number; ready: boolean; received?: number; error?: string };

/**
 * A model downloaded only when the person asks (studio/server/voice-setup.mjs, music-split-setup.mjs): its progress
 * asked again every second while it comes; Remove throws it away.
 */
function ModelDownloadItem({ endpoint, title, ready, idle, label }: { endpoint: string; title: string; ready: string; idle: string; label: string }) {
  const [model, setModel] = React.useState<DownloadModel | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  const ask = React.useCallback((method: 'GET' | 'POST' | 'DELETE' = 'GET') =>
    fetch(endpoint, { method, cache: 'no-store' })
      .then(async (res) => { const body = await res.json(); if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`); return body as DownloadModel; })
      .then((next) => { setModel(next); setProblem(null); }, (e: Error) => setProblem(e.message)), [endpoint]);
  React.useEffect(() => { void ask(); }, [ask]);
  const coming = model?.received !== undefined;
  React.useEffect(() => {
    if (!coming) return undefined;
    const timer = window.setInterval(() => { void ask(); }, 1000);
    return () => window.clearInterval(timer);
  }, [coming, ask]);
  const size = model ? sizeText(model.bytes) : '';
  return (
    <SettingsItem
      title={title}
      description={model?.ready
        ? ready
        : coming
          ? `Downloading… ${sizeText(model?.received ?? 0)} of ${size}`
          : problem ?? model?.error ?? `${idle} ${size ? `${size} download.` : ''}`}
      control={!model ? null : model.ready
        ? <SettingsButton onClick={() => void ask('DELETE')}>Remove</SettingsButton>
        : coming
          ? <SettingsButton onClick={() => void ask('DELETE')}>Cancel</SettingsButton>
          : <SettingsButton onClick={() => void ask('POST')}>{model.error ? 'Try again' : 'Download'}</SettingsButton>}
    >
      {coming && model ? <progress aria-label={label} className="mt-2 w-full" value={model.received} max={model.bytes} /> : null}
    </SettingsItem>
  );
}

/** The voice model: once here, the agent can voice a script on this computer. */
function VoiceOverGroup() {
  return (
    <SettingsGroup title="Voice-over">
      <ModelDownloadItem endpoint="/api/voice-setup" title="Voice model" label="Voice model download"
        ready="Kokoro. The agent can voice your scripts on this Mac, in 28 English voices. Free, and it works offline."
        idle="Lets the agent voice a script on this Mac: 28 English voices, free, works offline." />
    </SettingsGroup>
  );
}

/** The music model: once here, copying a video of someone talking over a song puts that song under your voice. */
function CopyVideoGroup() {
  return (
    <SettingsGroup title="Copying videos">
      <ModelDownloadItem endpoint="/api/music-split-setup" title="Music from a video" label="Music model download"
        ready="When you copy a video of someone talking over music, its music goes under your voice (their voice taken out). Works offline."
        idle="When you copy a video of someone talking over music, this takes their voice out so its music can go under yours. Works offline." />
    </SettingsGroup>
  );
}

/** In the app: the system's notification of a chat's turn done, stopped or waiting, while its window is not in front. */
function NotificationsGroup() {
  const t = useT();
  const notifications = studioHost?.notifications;
  const [on, setOn] = React.useState<boolean | null>(null);
  React.useEffect(() => {
    if (!notifications) return undefined;
    void notifications.get().then(setOn);
    return notifications.onChange(setOn);
  }, [notifications]);
  return (
    <SettingsGroup title={t('settings.notifications.group')}>
      <SettingsItem
        title={t('settings.notifications.turns')}
        description={t('settings.notifications.turnsHint')}
        /* drawn once the app has said whether they are on: no switch slid on each time the page opens */
        control={on === null ? null : <SettingsSwitch checked={on} label={t('settings.notifications.turns')} onChange={(next) => { setOn(next); void notifications?.set(next); }} />}
      />
    </SettingsGroup>
  );
}

function AboutGroup() {
  const t = useT();
  const [info, setInfo] = React.useState<StudioVersion | null>(null);
  React.useEffect(() => { void api.version().then(setInfo).catch(() => {}); }, []);
  return (
    <SettingsGroup title={t('settings.about.group')}>
      <SettingsItem title={info ? `Promptcut ${info.version}` : 'Promptcut'} description={t('settings.about.off')}>
        {hasNotes(info?.version) ? <WhatsNewLink /> : null}
      </SettingsItem>
    </SettingsGroup>
  );
}

/** This release's notes again (components/WhatsNew). */
function WhatsNewLink() {
  const t = useT();
  return (
    <button type="button" onClick={() => showWhatsNew()}
      className="mb-2 text-[13.5px] text-[var(--text-muted)] underline underline-offset-2 transition hover:text-[var(--text)]">
      {t('settings.about.whatsNew')}
    </button>
  );
}

/** A check that answered this long ago is still news: opening About within it looks again only on a click. */
const CHECKED_FRESH_MS = 10 * 60_000;

/**
 * The app's version and its update (lib/host.ts `update`), as an app's About shows them: looked for on opening (unless
 * a check answered a few minutes ago), downloaded by itself with its progress, Restart when it is ready (it installs at
 * the next quit too). The menu's Check for Updates… stays.
 */
function AppAboutGroup() {
  const t = useT();
  const language = useLanguage();
  const update = studioHost?.update;
  const [state, setState] = React.useState<HostUpdateState | null>(null);
  const [refused, setRefused] = React.useState<string | null>(null);
  React.useEffect(() => update?.onState?.(setState), [update]);
  /* looked for once on opening, when the last answer is old or there is none */
  const looked = React.useRef(false);
  React.useEffect(() => {
    if (!state || looked.current) return;
    looked.current = true;
    const stale = state.checkedAt == null || Date.now() - state.checkedAt > CHECKED_FRESH_MS;
    if (stale && ['idle', 'current', 'error'].includes(state.status)) void update?.check?.();
  }, [state, update]);
  const check = () => { setRefused(null); void update?.check?.(); };
  const restart = () => {
    setRefused(null);
    void update?.restart().then((r) => { if (!r.ok && r.error) setRefused(r.error); });
  };
  const ago = (at: number) => {
    const minutes = Math.round((Date.now() - at) / 60_000);
    const rtf = new Intl.RelativeTimeFormat(language, { numeric: 'auto' });
    return minutes < 60 ? rtf.format(-minutes, 'minute') : minutes < 48 * 60 ? rtf.format(-Math.round(minutes / 60), 'hour') : rtf.format(-Math.round(minutes / 1440), 'day');
  };
  const s = state;
  const next = s?.availableVersion ?? '';
  const waiting = refused ?? (s?.status === 'ready' ? s.error : null);
  const why = waiting === 'agent-busy' ? t('update.agentBusy') : waiting === 'exporting' ? t('update.exporting')
    : waiting === 'install-failed' ? t('update.installFailed').replace('{version}', next) : waiting === 'unsure' ? t('update.unsure') : null;
  const errorText = s?.error === 'paused' ? t('update.paused') : s?.error === 'offline' ? t('settings.about.appOffline') : s?.error === 'unavailable' ? t('settings.about.appUnavailable') : t('settings.about.appFailed');
  const busy = (text: string) => <span className="inline-flex items-center gap-1.5"><Loader2 size={13} className="animate-spin" aria-hidden />{text}</span>;
  const description = !s ? null
    : s.status === 'off' ? t('settings.about.appOff')
    : s.status === 'idle' || s.status === 'checking' ? busy(t('settings.about.checking'))
    : s.status === 'current' ? `${t('settings.about.upToDate')}${s.checkedAt ? ` ${t('settings.about.appChecked').replace('{time}', ago(s.checkedAt))}` : ''}`
    : s.ask && s.error === 'unsure' ? t('update.unsure')
    : s.ask && (s.failed || s.error === 'install-failed') ? (s.error === 'paused' ? t('update.paused') : t('update.failed'))
    : s.ask && s.status === 'available' ? t('update.available').replace('{version}', next)
    : s.ask && (s.status === 'ready' || s.status === 'installing') ? busy(waiting === 'agent-busy' ? t('update.waitAgent') : waiting === 'exporting' ? t('update.waitExport') : t('update.installing'))
    : s.status === 'available' || s.status === 'downloading' ? busy(`${t('settings.about.appDownloading').replace('{version}', next)}${s.status === 'downloading' ? ` ${Math.round(s.progress)}%` : ''}`)
    : s.status === 'staging' ? busy(t('settings.about.appStaging').replace('{version}', next))
    : s.status === 'ready' ? (why ?? t('update.ready').replace('{version}', next))
    : s.status === 'installing' ? busy(t('update.installing'))
    : errorText;
  const control = !s ? null
    : s.status === 'current' ? <SettingsButton onClick={check}>{t('settings.about.check')}</SettingsButton>
    : s.ask && s.availableVersion && (s.status === 'available' || s.failed || s.error === 'install-failed' || s.error === 'unsure') ? <SettingsButton variant="primary" onClick={showUpdate}>{t('update.update')}</SettingsButton>
    : s.status === 'error' ? <SettingsButton onClick={check}>{t('settings.about.appRetry')}</SettingsButton>
    : s.status === 'ready' ? <SettingsButton variant="primary" onClick={restart}>{t('update.restart')}</SettingsButton>
    : null;
  return (
    <SettingsGroup title={t('settings.about.group')}>
      <SettingsItem
        title={`Promptcut ${s?.version ?? ''}`.trim()}
        badge={s?.channel === 'beta' ? <span className="rounded-full bg-[var(--bg-field)] px-2 py-0.5 text-[11.5px] text-[var(--text-muted)]">beta</span> : null}
        description={description}
        control={control}
      >
        {s?.version === DESKTOP_RELEASE.version ? <WhatsNewLink /> : null}
        {s?.status === 'downloading' ? (
          <div className="h-1 overflow-hidden rounded-full bg-[var(--bg-field)]" role="progressbar" aria-valuenow={Math.round(s.progress)} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full rounded-full bg-[var(--accent)] transition-[width]" style={{ width: `${Math.max(2, s.progress)}%` }} />
          </div>
        ) : null}
      </SettingsItem>
    </SettingsGroup>
  );
}

/**
 * Diagnostics (DiagnosticsGroup), for when something does not work; in the app, what its chat shows of each turn:
 * what it changed in the files, and its full log (lib/host.ts `developer`). A plugin's own (the film's playback
 * stats) are on its page.
 */
function DeveloperSection() {
  const t = useT();
  const developer = studioHost?.developer;
  const [prefs, setPrefs] = React.useState<HostDeveloper | null>(null);
  React.useEffect(() => {
    if (!developer) return undefined;
    void developer.get().then(setPrefs);
    return developer.onChange(setPrefs);
  }, [developer]);
  const change = (next: Partial<HostDeveloper>) => {
    setPrefs((was) => (was ? { ...was, ...next } : was));
    void developer?.set(next);
  };
  return (
    <SettingsPage note={t('settings.developer.intro')}>
      <DiagnosticsGroup />
      {developer ? (
        <SettingsGroup title={t('settings.developer.group')} footnote={t('settings.developer.where')}>
          {/* drawn once the app has said whether each is on: drawn off first, a switch slid on each time the page opened */}
          <SettingsItem
            title={t('settings.developer.changes')}
            description={t('settings.developer.changesHint')}
            control={prefs ? <SettingsSwitch checked={prefs.changes} label={t('settings.developer.changes')} onChange={(on) => change({ changes: on })} /> : null}
          />
          <SettingsItem
            title={t('settings.developer.logs')}
            description={t('settings.developer.logsHint')}
            control={prefs ? <SettingsSwitch checked={prefs.logs} label={t('settings.developer.logs')} onChange={(on) => change({ logs: on })} /> : null}
          />
        </SettingsGroup>
      ) : null}
    </SettingsPage>
  );
}
