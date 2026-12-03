import React from 'react';
import { Check, ChevronsUpDown, LogIn, LogOut, Plus, Settings2, UserRound, X } from 'lucide-react';
import { useT } from '@/i18n';
import { useClickOpen } from '@/lib/click-open';
import { menuStep } from '@/lib/menu-position';
import { openPlugins } from '@/lib/plugins-window';
import { accountOf } from '@/lib/account';
import { profilesSeen, useOwnCommunityProfile, useOwnProfileSeen } from '@/lib/community-profiles';
import { useCommunityService } from '@/lib/community-service';
import { usePromptcutAccount, useProviders } from '@/lib/providers';
import { BrandLogo } from './BrandLogo';
import { Popover } from './Popover';
import { Toast, useToast } from './Toast';
import { Avatar } from './settings/AccountGroup';
import type { SettingsSection } from './settings/SettingsModal';
import styles from './AppMenu.module.css';

// Match the composer's side menus, including time to cross the small gap.
const SIDE_GAP = 2;
/**
 * Who the person is, on the account menu's button: signed in with a Community page, that page's picture and name (its
 * @name is the menu's head's), drawn at once from what was kept and read again under it; else the Promptcut account's;
 * signed out, this computer's.
 */
function AccountMark({ sidebar }: { sidebar: boolean }) {
  const t = useT();
  const { own } = usePromptcutAccount();
  const profile = useOwnCommunityProfile(accountOf(own));
  const name = profile?.displayName || profile?.name || own?.profile?.name || own?.account;
  const picture = profile?.avatar ?? own?.profile?.avatar;
  const avatar = name || picture
    ? <Avatar src={picture} name={name ?? ''} size={sidebar ? 28 : 24} />
    : <UserRound size={sidebar ? 16 : 14} aria-hidden />;
  if (!sidebar) return avatar;
  return <>
    <span className={styles.sidebarAvatar}>{avatar}</span>
    <span className={styles.sidebarName}>{name || t('settings.account.local')}</span>
  </>;
}

export function AppMenu({ onSettings, account = false, sidebar = false }: { onSettings: (section: SettingsSection) => void; account?: boolean; sidebar?: boolean }) {
  const t = useT();
  const service = useCommunityService();
  const popup = useClickOpen();
  const toast = useToast();
  const [accountsOpen, setAccountsOpen] = React.useState(false);
  const [position, setPosition] = React.useState<{ left: number; top: number } | null>(null);
  const trigger = React.useRef<HTMLButtonElement>(null);
  const panel = React.useRef<HTMLDivElement>(null);
  const accountsTrigger = React.useRef<HTMLButtonElement>(null);
  const flyout = React.useRef<HTMLDivElement>(null);
  const focused = React.useRef(false);
  const id = React.useId();
  React.useEffect(() => {
    if (!popup.open) { setAccountsOpen(false); focused.current = false; }
  }, [popup.open]);

  const items = (inside: HTMLElement | null) => Array.from(inside?.querySelectorAll<HTMLElement>(':is([role="menuitem"], [role="menuitemradio"]):not([aria-disabled="true"])') ?? []);
  const focusItem = (row: HTMLElement | undefined) => { row?.focus({ preventScroll: true }); row?.scrollIntoView({ block: 'nearest' }); };
  const focus = (sub = false, last = false) => requestAnimationFrame(() => {
    const rows = items(sub ? flyout.current : panel.current);
    focusItem(rows[last ? rows.length - 1 : 0]);
  });
  const focusPanel = (sub = false) => requestAnimationFrame(() => (sub ? flyout.current : panel.current)?.focus({ preventScroll: true }));
  const dismiss = (restore = false) => {
    setAccountsOpen(false); popup.dismiss();
    if (restore) trigger.current?.focus({ preventScroll: true });
    focused.current = false;
  };
  /* the side put away, focus back on what opened it */
  const closeSide = (restore = false) => {
    setAccountsOpen(false);
    if (restore) accountsTrigger.current?.focus({ preventScroll: true });
  };
  const openAccounts = (enter = false) => {
    setAccountsOpen(enter || !accountsOpen);
    if (enter) focus(true);
  };

  React.useLayoutEffect(() => {
    if (!accountsOpen || !popup.open) { setPosition(null); return; }
    const place = () => {
      const parent = panel.current?.getBoundingClientRect();
      const row = accountsTrigger.current?.getBoundingClientRect();
      const child = flyout.current?.getBoundingClientRect();
      if (!parent || !row || !child) return;
      const edge = 8, gap = SIDE_GAP;
      let left = parent.right + gap;
      let top = row.top - 4;
      if (left + child.width > window.innerWidth - edge) {
        if (parent.left - gap - child.width >= edge) left = parent.left - gap - child.width;
        else { left = parent.left; top = parent.bottom + gap; }
      }
      left = Math.max(edge, Math.min(left, window.innerWidth - edge - child.width));
      top = Math.max(edge, Math.min(top, window.innerHeight - edge - child.height));
      setPosition({ left: left - parent.left, top: top - parent.top });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [accountsOpen, popup.open]);

  const onKeyDown = (event: React.KeyboardEvent, sub = false) => {
    if (event.key === 'Tab') { dismiss(); return; }
    if (sub && event.key === 'ArrowLeft') { event.preventDefault(); event.stopPropagation(); closeSide(true); return; }
    if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    if (event.key === 'ArrowRight' && !sub) return;
    event.preventDefault(); event.stopPropagation();
    const rows = items(sub ? flyout.current : panel.current);
    const current = rows.indexOf(document.activeElement as HTMLElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1
      : menuStep(current, event.key === 'ArrowUp' ? -1 : 1, rows.length);
    focusItem(rows[next]);
  };
  const onBlur = (event: React.FocusEvent) => {
    const next = event.relatedTarget as Node | null;
    if (next && !panel.current?.contains(next) && !flyout.current?.contains(next) && next !== trigger.current) dismiss();
  };
  const showsAccount = sidebar || account;
  const menuLabel = t(showsAccount ? 'settings.account.group' : 'project.appMenu');
  const row = (key: string, icon: React.ReactNode, label: string, run: () => void, end?: React.ReactNode) => (
    <button key={key} type="button" role="menuitem" tabIndex={-1} className={styles.row} data-account-row={key} onClick={() => { dismiss(true); run(); }}>
      <span className="pc-menu-icon" aria-hidden>{icon}</span><span className={styles.label}>{label}</span>{end}
    </button>
  );
  return <><Popover block={sidebar} placement={sidebar ? 'top' : account ? 'bottom' : 'auto'} clampToViewport={showsAccount} open={popup.open} onOpenChange={(next) => { if (next) popup.setOpen(true); else dismiss(focused.current); }} layer={10060}
    onEscapeKeyDown={(event) => { event.stopPropagation(); if (accountsOpen) closeSide(focused.current); else dismiss(focused.current); }}
    trigger={<button ref={trigger} data-account-trigger={showsAccount || undefined} data-sidebar-account={sidebar || undefined} type="button" aria-label={menuLabel} title={showsAccount ? menuLabel : undefined} aria-haspopup="menu" aria-expanded={popup.open} aria-controls={popup.open ? id : undefined}
      onClick={(event) => { event.stopPropagation(); popup.toggle(); if (!popup.open) { if (event.detail === 0) focus(); else focusPanel(); } }}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault(); event.stopPropagation(); popup.setOpen(true); focus(false, event.key === 'ArrowUp');
      }}
      className={sidebar ? styles.sidebarAccount : account ? styles.accountTrigger : `flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] outline-none transition hover:bg-[var(--bg-hover)] hover:text-[var(--text)] focus-visible:ring-1 focus-visible:ring-[var(--accent)] ${popup.open ? 'bg-[var(--bg-hover)] text-[var(--text)]' : ''}`}>
      {showsAccount ? <AccountMark sidebar={sidebar} /> : <BrandLogo size={15} />}
    </button>}>
    <div ref={panel} id={id} data-app-menu role="menu" tabIndex={-1} aria-label={menuLabel}
      onKeyDown={(event) => onKeyDown(event)} onFocusCapture={() => { focused.current = true; }} onBlur={onBlur} className={`${styles.menu} ${showsAccount ? styles.accountMenu : ''}`}>
      {showsAccount && service === 'available' && popup.open ? <AccountHead onPick={() => dismiss(true)}
        switcher={{ ref: accountsTrigger, open: accountsOpen, onOpen: openAccounts, controls: `${id}-accounts` }} /> : null}
      <button type="button" role="menuitem" tabIndex={-1} className={styles.row} onClick={() => { dismiss(true); onSettings('general'); }}>
        <span className="pc-menu-icon"><Settings2 aria-hidden /></span><span className={styles.label}>{t('settings.title')}</span>
      </button>
      {showsAccount ? <AccountFoot row={row} /> : null}
    </div>
    {accountsOpen ? <div ref={flyout} id={`${id}-accounts`} data-accounts-menu role="menu" tabIndex={-1} aria-label={t('appMenu.switchAccount')}
      className={styles.accountsFlyout} style={{ left: position?.left ?? `calc(100% + ${SIDE_GAP}px)`, top: position?.top ?? 0, visibility: position ? 'visible' : 'hidden' }}
      onFocusCapture={() => { focused.current = true; popup.setOpen(true); }} onKeyDown={(event) => onKeyDown(event, true)} onBlur={onBlur}>
      <AccountsList onPick={() => dismiss(true)} toast={toast} />
    </div> : null}
  </Popover><Toast toast={toast.current} /></>;
}

type Row = (key: string, icon: React.ReactNode, label: string, run: () => void, end?: React.ReactNode) => React.ReactNode;

/**
 * Who the person is, at the account menu's top: one panel, in the menu's own measures (its contents start where the
 * lines' icons do, its corners the menu's less its padding, its words the lines' size). Signed in, the account in use
 * (its picture, its name, its @name in the Community), a line of the panel that opens the accounts at the menu's side
 * (⇅ says so; a key from the environment is the one account, no ⇅), and under it their profile, a button of the panel's
 * own (to make one when they have none). Signed out (the app is used without an account too), the way to sign in.
 */
function AccountHead({ onPick, switcher }: {
  onPick: () => void;
  switcher: { ref: React.RefObject<HTMLButtonElement | null>; open: boolean; onOpen: (enter?: boolean) => void; controls: string };
}) {
  const t = useT();
  const service = useCommunityService();
  const { own } = usePromptcutAccount();
  const providers = useProviders();
  /* signed in, or a key from the environment (accountState) */
  const signedIn = Boolean(own?.source);
  /* their Community page as kept (the sidebar's button shows the same), read again under it at most once a minute */
  const profile = useOwnCommunityProfile(accountOf(own));
  if (!signedIn) {
    return (
      <>
        <div className={styles.panel} data-account-head="signed-out">
          <button type="button" role="menuitem" tabIndex={-1} className={`${styles.panelButton} ${styles.panelButtonMain}`} onClick={() => { onPick(); void providers.signIn('promptcut'); }}>
            <LogIn size={14} aria-hidden />{t('appMenu.signIn')}
          </button>
        </div>
        <div className="pc-menu-sep" role="separator" />
      </>
    );
  }
  const name = profile?.displayName || own?.profile?.name || own?.account || '';
  const canSwitch = own?.source === 'file';
  const words = <>
    <Avatar src={profile?.avatar ?? own?.profile?.avatar} name={name} size={32} />
    <span className={styles.whoWords}><b>{name}</b>{profile ? <small data-account-handle={profile.name}>@{profile.name}</small> : null}</span>
  </>;
  return (
    <>
      <div className={styles.panel} data-account-panel="">
        {canSwitch ? (
          <button ref={switcher.ref} type="button" role="menuitem" tabIndex={-1} className={styles.switch} data-account-head="switch"
            aria-haspopup="menu" aria-expanded={switcher.open} aria-controls={switcher.open ? switcher.controls : undefined} title={t('appMenu.switchAccount')}
            onClick={(event) => switcher.onOpen(event.detail === 0)}
            onKeyDown={(event) => { if (event.key === 'ArrowRight') { event.preventDefault(); event.stopPropagation(); switcher.onOpen(true); } }}>
            {words}<ChevronsUpDown className={styles.switchMark} aria-hidden />
          </button>
        ) : <div className={`${styles.switch} ${styles.switchStill}`} data-account-head="one">{words}</div>}
        {/* their profile in the Community, a button of the panel's own (none where the service has no Community) */}
        {service === 'unavailable' ? null : (
          <button type="button" role="menuitem" tabIndex={-1} className={styles.panelButton} data-account-row="profile"
            onClick={() => { onPick(); openPlugins({ line: 'me' }); }}>
            {t(profile ? 'communityHome.profile' : 'communityHome.makeProfile')}
          </button>
        )}
      </div>
      <div className="pc-menu-sep" role="separator" />
    </>
  );
}

/**
 * The accounts signed in on this computer, at the account menu's side (as Manus's): the one in use first, ticked; each
 * other its picture and name (its Community page's, as kept from when it was last in use; else the website's; else
 * its email), switched to with one press (studio/server/accounts.mjs); under a rule, adding one, which opens the website
 * in the browser, where the person says yes as the account to add (its "use another account" when the browser is
 * signed in as another).
 */
function AccountsList({ onPick, toast }: { onPick: () => void; toast: ReturnType<typeof useToast> }) {
  const t = useT();
  const hook = usePromptcutAccount();
  /* the kept Community pages, heard as they change */
  useOwnProfileSeen();
  const own = hook.own;
  const current = useOwnCommunityProfile(accountOf(own));
  const others = own?.others ?? [];
  const adding = hook.signingIn?.provider === 'promptcut' && hook.signingIn.adding === true;
  /* each its picture, its name and its @name in the Community (none: no page there yet) */
  const line = (key: string, picture: string | null | undefined, name: string, handle: string | null | undefined, on: boolean, run: () => void, title?: string) => (
    <button key={key} type="button" role="menuitemradio" aria-checked={on} tabIndex={-1} className={styles.accountRow} data-account-other={on ? undefined : key} title={title} onClick={run}>
      <Avatar src={picture} name={name} size={32} />
      <span className={styles.whoWords}><b>{name}</b>{handle ? <small>@{handle}</small> : null}</span>
      {on ? <Check className={styles.accountTick} aria-hidden /> : null}
    </button>
  );
  const currentName = current?.displayName || own?.profile?.name || own?.account || 'Promptcut';
  return (
    <>
      {line('current', current?.avatar ?? own?.profile?.avatar, currentName, current?.name, true, onPick)}
      {others.map((other) => {
        const page = other.account ? profilesSeen.ownOf(other.account) : null;
        const name = page?.displayName || page?.name || other.profile?.name || other.account || 'Promptcut';
        const signOut = t('appMenu.signOutOf').replace('{name}', name);
        return (
          <div key={other.id} className={styles.accountEntry} role="presentation">
            {line(other.account ?? other.id, page?.avatar ?? other.profile?.avatar, name, page?.name, false, async () => {
              onPick();
              if (await hook.switchAccount('promptcut', other.id)) toast.show(t('appMenu.switchedTo').replace('{name}', name));
              else toast.showError(t('appMenu.switchFailed'));
            }, t('appMenu.switchTo').replace('{name}', name))}
            <button type="button" role="menuitem" tabIndex={-1} aria-label={signOut} title={signOut} className={styles.accountSignOut}
              onClick={async () => {
                onPick();
                if (!(await hook.signOutAccount('promptcut', other.id))) toast.showError(t('appMenu.signOutFailed'));
              }}>
              <LogOut size={15} aria-hidden />
            </button>
          </div>
        );
      })}
      <div className="pc-menu-sep" role="separator" />
      <button type="button" role="menuitem" tabIndex={-1} className={styles.row} data-account-row={adding ? 'add-cancel' : 'add'}
        onClick={() => {
          onPick();
          if (adding) { void hook.cancelSignIn('promptcut'); return; }
          void hook.signIn('promptcut', { add: true });
          toast.show(t('appMenu.addAccountHint'));
        }}>
        <span className="pc-menu-icon" aria-hidden>{adding ? <X /> : <Plus />}</span>
        <span className={styles.label}>{t(adding ? 'appMenu.addAccountCancel' : 'appMenu.addAccount')}</span>
      </button>
    </>
  );
}

/** The account menu's foot: signing out, when signed in. */
function AccountFoot({ row }: { row: Row }) {
  const t = useT();
  const { own } = usePromptcutAccount();
  const providers = useProviders();
  /* a key from the environment is not signed out of here */
  if (own?.source !== 'file') return null;
  return (
    <>
      <div className="pc-menu-sep" role="separator" />
      {row('sign-out', <LogOut />, t('settings.account.signOut'), () => void providers.removeKey('promptcut'))}
    </>
  );
}
