import React from 'react';
import { ArrowUpRight, Blocks, BookOpenText, Download, Gauge, Plug, Power, Puzzle, Sparkles, Trash2, Unplug, UsersRound } from 'lucide-react';
import { useLanguage, useT } from '@/i18n';
import { studioHost, type HostAgentId, type HostConnector } from '@/lib/host';
import { inPersonsOrder, isInstalled, removePlugin, setPluginOn, setWorkbenchOrder, usePlugins, useWorkbenchOrder, type Plugin } from '@/lib/plugins';
import { MAC, useActionName, useKeyHint } from '@/lib/keymap-store';
import { comboText } from '@/lib/keymap';
import { isPlugin, pluginOfSkill } from '@/lib/project-plugins';
import { forgetSeenSkills, makerOf, seenSkills, sourcesApi, watchSkills, type SkillEntry } from '@/lib/project-sources';
import type { ContextMenuEntry } from '../ContextMenu';
import { byOrder, inLanguage, SkillMark, SkillPage, useScriptsConsent, useSkillWords } from '../SkillPage';
import { CATEGORIES, categoryOfSkill, type Category } from '@/lib/plugin-profile';
import { Meter } from './PluginProfile';
import { DocAgent, DocHighlights, DocKeys, DocLines, DocOff, DocSection, DocSteps, sortDetails } from './DocSections';
import { SettingsSwitch } from '../settings/ui';
import { LARGE_DIALOG_COLUMN as PAGE_INSET } from '../dialog-chrome';
import { useInSidePage } from '../SidePage';
import { WorkbenchMark } from '../WorkbenchMark';
import { ConnectorActions, ConnectorBody, connectConnector, useConnectorStates } from './ConnectorPanel';
import { ManageButton } from './Store';
import { MediaGallery, MediaStage, PluginPoster, SideBlock, SideRows, WorkButton, WorkMore, WorkPage } from './WorkPage';
import { AddButton, Badge, BenchGrid, GroupList, FoldedGroup, Shelf, type BenchTileItem, type GroupItem } from './CommunityViews';

export { PLUGIN_ICONS } from '../WorkbenchMark';

/** A plugin as people see it: its title and summary in the language shown, else its id. */
export function usePluginWords() {
  const lang = useLanguage();
  return (plugin: Pick<Plugin, 'id' | 'title' | 'summary'>) => ({ title: inLanguage(plugin.title, lang) ?? plugin.id, summary: inLanguage(plugin.summary, lang) ?? '' });
}

const Beta = Badge;

/** What a plugin does (its `details`), a line each: when to use it, how, and so on, each line's lead a shade brighter, to find at a glance. */
export function PluginDetails({ text, className = '', small = false }: { text: string; className?: string; small?: boolean }) {
  return (
    <div className={className}>
      {text.split('\n').map((line) => {
        const lead = /^(.{1,24}?[：:])\s*(.+)$/.exec(line);
        return (
          <p key={line} className={small ? 'mt-1.5 text-[12.5px] leading-[19px] text-[var(--text-muted)]' : 'mt-2 text-[14px] leading-[21px] text-[var(--text-muted)]'}>
            {lead ? <><span className="font-medium text-[var(--text)]">{lead[1]}</span> {lead[2]}</> : line}
          </p>
        );
      })}
    </div>
  );
}


/** A page asked for of one of Promptcut's own plugins: `plugin:<id>` (anything else names a skill). */
export const PLUGIN_PAGE = 'plugin:';

/** One of Discover's not installed is there only; the person's own and a project's are installed already. */
const installedOf = (skill: SkillEntry) => skill.installed !== false;

/** One of an agent's own skills, and whether Promptcut lets it in. */
type AgentSkill = { name: string; description: string; allowed: boolean };
type AgentGroup = { id: HostAgentId; name: string; skills: AgentSkill[] };
/** An agent's connectors (its own MCP servers): `filtered` false, it cannot be told, and has them all. */
type McpGroup = { id: HostAgentId; name: string; filtered: boolean; servers: Array<{ name: string; detail: string; allowed: boolean }> };

export function PluginsPane({ sub = null, query, projectId, opened, onOpen, onWorkbenchOn, onShowWorkbench, bare = false, state = 'all', onPageTitle }: {
  sub?: string | null;
  query: string;
  projectId: string | null;
  opened: string | null;
  onOpen: (key: string | null) => void;
  onWorkbenchOn?: (plugin: Plugin) => void;
  onShowWorkbench?: ((plugin: Plugin) => void) | undefined;
  bare?: boolean;
  state?: 'all' | 'on' | 'off';
  onPageTitle?: (title: string | null) => void;
}) {
  const t = useT();
  const words = useSkillWords();
  const pluginWords = usePluginWords();
  const own = usePlugins();
  /* the connectors' sign-ins (the desktop app's; none in a browser) */
  const connectorStates = useConnectorStates();
  const [skills, setSkills] = React.useState<SkillEntry[]>(() => seenSkills(projectId) ?? []);
  React.useEffect(() => {
    let live = true;
    void sourcesApi.skills(projectId).then((list) => { if (live) setSkills(list); }, () => {});
    const stop = watchSkills(projectId, (list) => { if (live) setSkills(list); });
    return () => { live = false; stop(); };
  }, [projectId]);
  const [error, setError] = React.useState<string | null>(null);
  /* the plugin's page a skill's page was opened from, which its Back returns to */
  const [from, setFrom] = React.useState<string | null>(null);
  const open = (key: string | null) => { setError(null); setFrom(key && opened?.startsWith(PLUGIN_PAGE) && !key.startsWith(PLUGIN_PAGE) ? opened : null); onOpen(key); };

  const agents = useAgentExtras(true);
  /* the order the person put their workbenches in */
  const benchOrder = useWorkbenchOrder();
  const q = query.trim().toLowerCase();
  const matches = (...said: (string | undefined)[]) => !q || said.some((w) => w?.toLowerCase().includes(q));
  const found = skills
    .filter((k) => !k.core)
    .filter((k) => matches(words(k).title, words(k).summary, k.name, k.uid))
    .sort(byOrder);
  const ownMatched = own.filter((p) => matches(pluginWords(p).title, pluginWords(p).summary, p.id));
  const listed = found.filter((k) => installedOf(k));
  const agentsOwn = agents.groups
    .map((g) => ({ ...g, skills: g.skills.filter((k) => matches(k.name, k.description)) }))
    .filter((g) => g.skills.length);

  /* a plugin with a workbench turned on: where it now is said, with the way to show it */
  const workbenchOn = (plugin: Plugin) => { if (plugin.workbench) onWorkbenchOn?.(plugin); };
  /* one of Promptcut's own plugins: its skills go on and off with it, so what was last seen of them is let go and read again */
  const turnPlugin = (plugin: Plugin, on: boolean) => {
    setError(null);
    /* got here (not turned on again): where it now is, said once, with the way to it */
    const getting = on && !isInstalled(plugin) && !plugin.mcpServers;
    void setPluginOn(plugin.id, on).then(() => {
      if (getting) consent.told(t('assetDrawer.installedEditor').replace('{name}', pluginWords(plugin).title),
        plugin.workbench && onShowWorkbench ? { label: t('assetDrawer.workbenchOpen'), run: () => onShowWorkbench(plugin) } : undefined);
      else if (on) workbenchOn(plugin);
      forgetSeenSkills();
      return sourcesApi.skills(projectId).then(setSkills);
    }).catch((e: unknown) => setError(e instanceof Error && e.message !== 'failed' ? e.message : t('assetDrawer.pluginFailed')));
  };
  /* one of Promptcut's own the person got, removed: back in the store to get (one Promptcut comes with is only turned off) */
  const dropPlugin = (plugin: Plugin) => {
    setError(null);
    void removePlugin(plugin.id).then(() => { forgetSeenSkills(); return sourcesApi.skills(projectId).then(setSkills); })
      .catch((e: unknown) => setError(e instanceof Error && e.message !== 'failed' ? e.message : t('assetDrawer.pluginFailed')));
  };
  /* a skill (or a plugin someone made) removed: an official one back in the store, the person's own or a project's to the trash */
  const dropSkill = (skill: SkillEntry) => {
    setSkills((list) => (skill.source === 'official' ? list.map((k) => (k.uid === skill.uid ? { ...k, installed: false } : k)) : list.filter((k) => k.uid !== skill.uid)));
    const done = skill.source === 'official' ? sourcesApi.setSkillInstalled(skill.uid, false) : sourcesApi.removeSkill(skill.uid, projectId);
    void Promise.resolve(done).catch(() => {}).finally(() => { void sourcesApi.skills(projectId).then(setSkills); });
  };
  /* a connector's own lines in its gear: connect (again), or disconnect */
  const connectorItems = (p: Plugin): ContextMenuEntry[] => {
    const state = connectorStates?.get(p.id);
    return state?.connected
      ? [{ id: 'disconnect', label: t('assetDrawer.connectorDisconnect'), icon: <Unplug size={15} />, onSelect: () => { void studioHost?.connectors?.disconnect(p.id); } }, { id: 'sep-c', separator: true }]
      : [{ id: 'connect', label: t(state?.expired ? 'assetDrawer.connectorReconnect' : 'assetDrawer.connectorConnect'), icon: <Plug size={15} />, onSelect: () => { void connectConnector(p.id); } }, { id: 'sep-c', separator: true }];
  };
  /* what can be done with one of the person's own, from its gear: turn it off or on, remove it, see its page */
  const manageItems = (o: { on: boolean; title: string; onTurn: (on: boolean) => void; onRemove?: (() => void) | undefined; onOpen: () => void; trash?: boolean }): ContextMenuEntry[] => [
    { id: 'turn', label: t(o.on ? 'assetDrawer.manageOff' : 'assetDrawer.manageOn'), icon: <Power size={15} />, onSelect: () => o.onTurn(!o.on) },
    { id: 'page', label: t('assetDrawer.managePage'), icon: <ArrowUpRight size={15} />, onSelect: o.onOpen },
    ...(o.onRemove ? [{ id: 'sep', separator: true } as ContextMenuEntry, { id: 'remove', label: t(o.trash ? 'gallery.remove' : 'assetDrawer.manageRemove'), icon: <Trash2 size={15} />, danger: true, onSelect: o.onRemove }] : []),
  ];
  /* a skill, or a plugin someone made (turned as the skill it is) */
  const turnSkill = (skill: SkillEntry, on: boolean) => {
    setSkills((list) => list.map((k) => (k.uid === skill.uid ? (on ? { ...k, off: undefined, plugin: undefined } : { ...k, off: true as const }) : k)));
    void sourcesApi.setSkillOn(skill.uid, on).then(() => { if (on && isPlugin(skill)) workbenchOn(pluginOfSkill(skill)); },
      () => { void sourcesApi.skills(projectId).then(setSkills); });
  };
  /* named in the message as agents know it (`as`: another of its name is beside it) */
  const tryIt = (skill: SkillEntry) => studioHost?.useSkill?.({ name: skill.as ?? skill.uid.replace('/', '-'), description: skill.description, title: words(skill).title, newConversation: true });
  const consent = useScriptsConsent();
  const openedTitle = !opened ? null : opened.startsWith(PLUGIN_PAGE)
    ? (() => { const p = own.find((x) => x.id === opened.slice(PLUGIN_PAGE.length)); return p ? pluginWords(p).title : null; })()
    : (() => { const k = skills.find((x) => x.uid === opened) ?? skills.find((x) => x.uid.toLowerCase() === opened.toLowerCase()) ?? skills.find((x) => (x.as ?? x.name) === opened); return k ? words(k).title : null; })();
  React.useEffect(() => { onPageTitle?.(openedTitle); }, [openedTitle, onPageTitle]);
  /* a page: one of Promptcut's own plugins, or a skill asked for by uid or by the name agents know it by (the chat's) */
  const ownPage = opened?.startsWith(PLUGIN_PAGE) ? own.find((p) => p.id === opened.slice(PLUGIN_PAGE.length)) : undefined;
  if (ownPage) {
    return <>{consent.dialog}<PluginPage plugin={ownPage} error={error} onBack={() => open(null)}
      onShow={ownPage.workbench && onShowWorkbench ? () => onShowWorkbench(ownPage) : undefined}
      onTurn={ownPage.soon ? undefined : (on) => turnPlugin(ownPage, on)} onRemove={ownPage.builtIn || !isInstalled(ownPage) ? undefined : () => dropPlugin(ownPage)}
      {...(ownPage.mcpServers && connectorStates ? { connector: { state: isInstalled(ownPage) ? connectorStates.get(ownPage.id) : undefined, onGet: () => turnPlugin(ownPage, true) } } : {})} /></>;
  }
  /* (a Community entry names it in lowercase: `skill:webgrs/beat-cut` for WEBGRS/beat-cut) */
  const page = opened && !opened.startsWith(PLUGIN_PAGE) ? skills.find((k) => k.uid === opened) ?? skills.find((k) => k.uid.toLowerCase() === opened.toLowerCase()) ?? skills.find((k) => (k.as ?? k.name) === opened) : undefined;
  if (page) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <SkillPage key={page.uid} skill={page} setSkills={setSkills} projectId={projectId} onBack={() => open(from)}
          onOn={() => { if (isPlugin(page)) workbenchOn(pluginOfSkill(page)); }} {...(studioHost?.useSkill ? { onTry: tryIt } : {})}
          onShow={isPlugin(page) && pluginOfSkill(page).workbench && onShowWorkbench ? () => onShowWorkbench(pluginOfSkill(page)) : undefined}
        />
      </div>
    );
  }
  /* in the film's order (the category each says it is in), else as they were */
  const inOrder = <T,>(list: T[], categoryOf: (item: T) => Category) => list
    .map((item, i) => ({ item, i, c: CATEGORIES.indexOf(categoryOf(item)) })).sort((x, y) => x.c - y.c || x.i - y.i).map((x) => x.item);
  /* a skill installed (or a workbench someone made, turned as the skill it is), on its switch */
  /* a line's words after its name: where it comes from; retired by its maker (it still works, no longer updates) */
  const rowBadges = (k: SkillEntry) => (fromOf(k) || k.retired || k.version || k.update ? <>
    {fromOf(k) ? <span className="shrink-0 truncate text-[12px] text-[var(--text-faint)]">{fromOf(k)}</span> : null}
    {k.version ? <span className="shrink-0 text-[12px] tabular-nums text-[var(--text-faint)]">v{k.version}</span> : null}
    {k.update && !k.revoked ? <span data-row-update="" title={t('gallery.update').replace('{version}', k.update.version)}
      className="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--accent)_16%,transparent)] px-1.5 py-0.5 text-[10.5px] font-semibold leading-none text-[var(--accent)]">{t('assetDrawer.update')} v{k.update.version}</span> : null}
    {k.retired ? <span data-retired="" title={t('gallery.retired')} className="shrink-0 rounded-full bg-[var(--bg-pressed)] px-1.5 py-0.5 text-[10.5px] font-medium leading-none text-[var(--text-muted)]">{t('gallery.retiredMark')}</span> : null}
  </> : undefined);
  const fromOf = (skill: SkillEntry) => (skill.source === 'official' ? makerOf(skill)
    : skill.source === 'mine' ? t('assetDrawer.source_mine') : skill.source === 'project' ? t('assetDrawer.skillProject') : undefined);
  /* a workbench is what shows outside the conversation: Promptcut's with a workbench or a tab of the library, anyone's with a page */
  /* a plugin, not a skill: it brings an editor (a workbench, a tab) or connects the agent to a service */
  const ownBench = (p: Plugin) => Boolean(p.workbench || p.tab || p.mcpServers);
  const ownPlugins = ownMatched.filter(ownBench);
  const sort = sub;
  const showEditors = (!sort || sort === 'editors');
  const showConnectors = (!sort || sort === 'connectors');
  const showSkills = (!sort || sort === 'skills');
  const group = (title: string, note: string | undefined, children: React.ReactNode) => sort && bare
    ? <div className="library-pane-group">{note ? <p className="library-pane-hint">{note}</p> : null}{children}</div>
    : <Shelf title={title} note={note}>{children}</Shelf>;
  const theirBenches = listed.filter((k) => isPlugin(k));
  const skillOf = new Map(theirBenches.map((k) => [k.uid, k]));
  /* the workbenches, in the order the top right shows them; the connectors apart, with the agents' own (no place up there) */
  const benchList = inPersonsOrder([...ownPlugins.filter((p) => isInstalled(p) && !p.mcpServers), ...theirBenches.map(pluginOfSkill)], benchOrder);
  const connectorRows = ownPlugins.filter((p) => p.mcpServers && !p.soon).map((p): GroupItem => {
    const { title, summary } = pluginWords(p);
    const installed = isInstalled(p);
    return { key: p.id, icon: <WorkbenchMark plugin={p} size={36} />, title, summary, dim: !p.on, onOpen: () => open(`${PLUGIN_PAGE}${p.id}`),
      badges: p.beta ? <Beta>{t('assetDrawer.pluginBeta')}</Beta> : undefined,
      control: installed ? <MineControl off={!p.on} label={t('assetDrawer.manageNamed').replace('{name}', title)}
        note={connectorStates ? t(connectorStates.get(p.id)?.connected ? 'assetDrawer.connectorConnected' : 'assetDrawer.connectorNotConnected') : undefined}
        items={[...(connectorStates ? connectorItems(p) : []),
          ...manageItems({ on: p.on, title, onTurn: (on) => turnPlugin(p, on), onRemove: () => dropPlugin(p), onOpen: () => open(`${PLUGIN_PAGE}${p.id}`) })]} />
        : <AddButton label={t('assetDrawer.add')} text={t('assetDrawer.add')} onClick={() => turnPlugin(p, true)} /> };
  });
  /* the keys the top right's menu gives them */
  const keyed = benchList.filter((p) => p.on && p.workbench);
  const benchItems = benchList.map((p): BenchTileItem => {
    const k = skillOf.get(p.id);
    const at = keyed.indexOf(p);
    const keyHint = at >= 0 && at < 9 ? `${MAC ? '⌥' : 'Alt+'}${at + 1}` : undefined;
    if (k) {
      const title = words(k).title;
      return { plugin: p, title, summary: words(k).summary, keyHint, onOpen: () => open(k.uid),
        badges: rowBadges(k),
        control: <MineControl off={Boolean(k.off)} label={t('assetDrawer.manageNamed').replace('{name}', title)}
          items={manageItems({ on: !k.off, title, onTurn: (on) => turnSkill(k, on), onRemove: () => dropSkill(k), onOpen: () => open(k.uid), trash: k.source !== 'official' })} /> };
    }
    const { title, summary } = pluginWords(p);
    return { plugin: p, title, summary, keyHint, onOpen: () => open(`${PLUGIN_PAGE}${p.id}`),
      badges: p.beta ? <Beta>{t('assetDrawer.pluginBeta')}</Beta> : undefined,
      control: <MineControl off={!p.on} label={t('assetDrawer.manageNamed').replace('{name}', title)}
        items={manageItems({ on: p.on, title, onTurn: (on) => turnPlugin(p, on), onRemove: p.builtIn ? undefined : () => dropPlugin(p), onOpen: () => open(`${PLUGIN_PAGE}${p.id}`) })} /> };
  });
  const connectors = agents.mcp.map((g) => ({ ...g, servers: g.servers.filter((k) => matches(k.name, k.detail)) })).filter((g) => g.servers.length);
  const mineSkills = inOrder(listed.filter((k) => !isPlugin(k)), categoryOfSkill);
  const ownSkills = ownMatched.filter((p) => !ownBench(p) && !p.soon && isInstalled(p));
  const skillRows: GroupItem[] = [
    ...ownSkills.map((p): GroupItem => {
      const { title, summary } = pluginWords(p);
      return { key: p.id, icon: <WorkbenchMark plugin={p} size={36} />, title, summary, dim: !p.on, onOpen: () => open(`${PLUGIN_PAGE}${p.id}`),
        badges: p.beta ? <Beta>{t('assetDrawer.pluginBeta')}</Beta> : undefined,
        control: <MineControl off={!p.on} label={t('assetDrawer.manageNamed').replace('{name}', title)}
          items={manageItems({ on: p.on, title, onTurn: (on) => turnPlugin(p, on), onRemove: p.builtIn ? undefined : () => dropPlugin(p), onOpen: () => open(`${PLUGIN_PAGE}${p.id}`) })} /> };
    }),
    ...mineSkills.map((k): GroupItem => ({
      key: k.uid, icon: <SkillMark skill={k} size={36} />, title: words(k).title, dim: Boolean(k.off), onOpen: () => open(k.uid),
      summary: k.revoked ? t('gallery.revokedNote').replace('{reason}', t(`gallery.revoked_${k.revoked.reason}`)) : k.waits ? t('assetDrawer.waitsNote') : words(k).summary,
      badges: rowBadges(k),
      control: k.revoked ? <span className="text-[13px] font-medium text-[var(--err)]">{t('gallery.revokedShort')}</span>
        : k.waits ? <AddButton label={t('assetDrawer.reviewAndAllow')} text={t('assetDrawer.reviewAndAllow')} onClick={() => open(k.uid)} />
        : <MineControl off={Boolean(k.off)} label={t('assetDrawer.manageNamed').replace('{name}', words(k).title)}
          items={manageItems({ on: !k.off, title: words(k).title, onTurn: (on) => turnSkill(k, on), onRemove: k.core ? undefined : () => dropSkill(k), onOpen: () => open(k.uid), trash: k.source !== 'official' })} />,
    })),
  ];
  /* the Library's filter: those on, or those off (what an agent brings of its own: under all only) */
  const kept = (on: boolean) => state === 'all' || (state === 'on') === on;
  const benchShown = benchItems.filter((it) => kept(it.plugin.on));
  const connectorShown = connectorRows.filter((it) => kept(!it.dim));
  const skillShown = skillRows.filter((it) => kept(!it.dim));
  const agentSkills = state === 'all' ? agentsOwn : [];
  const agentConnectors = state === 'all' ? connectors : [];
  /* dragged while some are filtered out: those keep their places, the ones shown take theirs in the new order */
  const orderWith = (ids: string[]) => {
    const shownIds = new Set(ids);
    let i = 0;
    return benchItems.map((it) => (shownIds.has(it.plugin.id) ? ids[i++]! : it.plugin.id));
  };
  const nothing = !(showEditors && benchShown.length) && !(showConnectors && (connectorShown.length || agentConnectors.length))
    && !(showSkills && (skillShown.length || agentSkills.length));
  const title = t(sort === 'editors' ? 'desktopNavigation.libEditors' : sort === 'connectors' ? 'desktopNavigation.libConnectors'
    : sort === 'skills' ? 'desktopNavigation.libSkills' : 'desktopNavigation.libTools');
  return (
    <PluginsPage bare={bare} title={title}>
      {consent.dialog}
      {error ? <p role="alert">{error}</p> : null}
      {showEditors && benchShown.length ? (
        group(t('assetDrawer.tab_plugins'), undefined, <>
          <BenchGrid items={benchShown} onOrder={(ids) => { void setWorkbenchOrder(orderWith(ids)); }} />
        </>)
      ) : null}
      {showConnectors && (connectorShown.length || agentConnectors.length) ? (
        group(t('assetDrawer.connectors'), undefined, <>
          {connectorShown.length ? <GroupList items={connectorShown} /> : null}
          {agentConnectors.map((g) => (
            <FoldedGroup key={`mcp:${g.id}`} icon={Puzzle} title={t('assetDrawer.agentConnectorsTitle').replace('{name}', g.name)}
              count={t('assetDrawer.agentConnectorsCount').replace('{n}', String(g.servers.length))}
              footnote={g.filtered ? t('assetDrawer.connectorsNote').replace('{name}', g.name) : t('assetDrawer.connectorsAll').replace('{name}', g.name)}>
              {g.servers.map((k) => (
                <AgentLine key={k.name} title={k.name} detail={k.detail}
                  control={g.filtered ? <SettingsSwitch checked={k.allowed} onChange={(on) => agents.allowMcp(g.id, k.name, on)} label={t(k.allowed ? 'gallery.turnOff' : 'gallery.turnOn').replace('{name}', k.name)} /> : null} />
              ))}
            </FoldedGroup>
          ))}
        </>)
      ) : null}
      {showSkills && (skillShown.length || agentSkills.length) ? (
        group(t('assetDrawer.tab_skills'), undefined, <>
          {skillShown.length ? <GroupList items={skillShown} /> : null}
          {agentSkills.map((g) => (
            <FoldedGroup key={`skills:${g.id}`} icon={BookOpenText} title={t('assetDrawer.agentSkillsTitle').replace('{name}', g.name)}
              count={t('assetDrawer.agentSkillsCount').replace('{n}', String(g.skills.length)).replace('{on}', String(g.skills.filter((k) => k.allowed).length))}
              footnote={t('assetDrawer.agentOwnNote').replace('{name}', g.name)}>
              {g.skills.map((k) => (
                <AgentLine key={k.name} title={k.name} detail={k.description}
                  control={<SettingsSwitch checked={k.allowed} onChange={(on) => agents.allow(g.id, k.name, on)} label={t(k.allowed ? 'gallery.turnOff' : 'gallery.turnOn').replace('{name}', k.name)} />} />
              ))}
            </FoldedGroup>
          ))}
        </>)
      ) : null}
      {nothing ? <Empty text={t(q || state !== 'all' ? 'desktopNavigation.libToolsNoneHere' : 'assetDrawer.mineNone')} /> : null}
    </PluginsPage>
  );
}

function PluginPage({ plugin, error, onBack, onTurn, onRemove, onShow, related, connector }: {
  plugin: Plugin; error: string | null; onBack: () => void;
  /** related plugins, at its side's end */
  related?: React.ReactNode;
  /** Open: its workbench shown in the project (none: no project here) */
  onShow?: (() => void) | undefined;
  /** a connector in the app: its sign-in's state, and Get (connecting follows) */
  connector?: { state: HostConnector | undefined; onGet: () => void } | undefined;
  /** got and turned on, or off (none: not made yet) */
  onTurn?: ((on: boolean) => void) | undefined;
  /** removed (none: Promptcut comes with it) */
  onRemove?: (() => void) | undefined;
}) {
  const t = useT();
  const lang = useLanguage();
  const inPage = useInSidePage();
  const { title, summary } = usePluginWords()(plugin);
  const keyHint = useKeyHint();
  const actionName = useActionName();
  const details = inLanguage(plugin.details, lang);
  const how = plugin.workbench ? 'assetDrawer.howWorkbench' : plugin.tab ? 'assetDrawer.howTab' : null;
  const got = isInstalled(plugin);
  const isConnector = Boolean(plugin.mcpServers);
  const kind = t(isConnector ? 'assetDrawer.kind_connector' : plugin.workbench || plugin.tab ? 'assetDrawer.kind_editor' : 'assetDrawer.kind_skill');
  /* what to do: Get when it is not here; once here, Turn off (or on); a connector, its own (connect, sign in) */
  const main = plugin.soon ? <SoonMark /> : !onTurn ? null : connector
    ? <ConnectorActions plugin={plugin} title={title} state={connector.state} got={got} onGet={connector.onGet} onTurn={onTurn} onRemove={onRemove} />
    : !got ? <WorkButton onClick={() => onTurn(true)}>{t('gallery.install')}</WorkButton>
    : !plugin.on ? <WorkButton onClick={() => onTurn(true)}>{t('assetDrawer.manageOn')}</WorkButton>
    : onShow ? <WorkButton onClick={onShow}>{t('assetDrawer.workbenchOpen')}</WorkButton>
    : <WorkButton kind="secondary" onClick={() => onTurn(false)}>{t('assetDrawer.manageOff')}</WorkButton>;
  /* turning it off and removing it are in its More, once Open is the button */
  const more: ContextMenuEntry[] = connector || !got ? [] : [
    ...(onTurn && plugin.on && onShow ? [{ id: 'off', label: t('assetDrawer.manageOff'), icon: <Power size={15} />, onSelect: () => onTurn(false) }] : []),
    ...(onRemove ? [{ id: 'rule-remove', separator: true as const }, { id: 'remove', label: t('assetDrawer.manageRemove'), icon: <Trash2 size={15} />, danger: true, onSelect: onRemove }] : []),
  ];
  const status = plugin.soon ? t('assetDrawer.pluginSoonNote') : !got ? t('work.comesWith') : t(plugin.on ? 'assetDrawer.stateInstalled' : 'assetDrawer.stateOff');
  const highlights = plugin.showcase?.highlights?.[lang] ?? plugin.showcase?.highlights?.en ?? [];
  const video = plugin.showcase?.video;
  const sorted = sortDetails(details);
  const steps = [...(how && !plugin.soon ? [t(how)] : []), ...sorted.how];
  const examples = plugin.examples?.[lang] ?? plugin.examples?.en ?? [];
  /* what its words say of working with the agent is said by the conversation below, when it has one */
  const about = examples.length ? sorted.about.filter((line) => !/agent/i.test(line.lead ?? '')) : sorted.about;
  const keys = (plugin.showcase?.keys ?? []).flatMap((k) => {
    if (typeof k !== 'string') return [{ keys: k.keys, label: inLanguage(k.label, lang) ?? '' }];
    /* an action, its keys as the person set them; one of a plugin that is off, as its manifest declares them */
    const own = plugin.shortcuts?.actions?.find((a) => a.id === k);
    const hint = keyHint(k) ?? (own?.keys?.[0] ? comboText(own.keys[0], MAC) : undefined);
    const label = actionName(k) ?? inLanguage(own?.title, lang);
    return hint && label ? [{ keys: [hint], label }] : [];
  }).filter((k) => k.label);
  const profile = plugin.profile;
  const audience = inLanguage(profile?.audience, lang);
  return (
    <WorkPage data={{ 'data-plugin-page': plugin.id }} scrollKey={plugin.id} {...(inPage ? {} : { onBack })}
      head={{
        name: title,
        mark: <WorkbenchMark plugin={plugin} size={64} />,
        title,
        badges: plugin.builtIn || plugin.beta ? <>{plugin.builtIn ? <Beta>{t('assetDrawer.factBuiltIn')}</Beta> : null}{plugin.beta ? <Beta>{t('assetDrawer.pluginBeta')}</Beta> : null}</> : null,
        facts: [
          { key: 'kind', icon: isConnector ? Plug : Blocks, text: kind },
        ],
        actions: <>{main}<WorkMore items={more} /></>,
        status,
        notice: error ? <p role="alert" className="text-[13.5px] text-[var(--warn)]">{error}</p> : undefined,
      }}
      media={video
        ? <MediaGallery items={[{ key: 'video', kind: 'video', src: `/api/plugin-preview/${encodeURIComponent(plugin.id)}/${video.src.split('/').map(encodeURIComponent).join('/')}`, ...(video.poster ? { poster: `/api/plugin-preview/${encodeURIComponent(plugin.id)}/${video.poster.split('/').map(encodeURIComponent).join('/')}` } : {}) }]} />
        : <MediaStage><PluginPoster mark={<WorkbenchMark plugin={plugin} size={128} />} glow={<WorkbenchMark plugin={plugin} size={128} />} points={highlights.map((h) => h.title)} /></MediaStage>}
      bar={main && !connector ? main : undefined}
      side={
        <>
          <SideBlock title={t('work.details')} data="details">
            <SideRows rows={[
              { key: 'kind', icon: isConnector ? Plug : Blocks, text: kind, note: t(isConnector ? 'work.connectorNote' : 'work.editorNote') },
              { key: 'comes', icon: Download, text: t('work.comesWith'), note: t('work.comesWithNote') },
              profile?.difficulty ? { key: 'difficulty', icon: Gauge, text: <span className="inline-flex items-center gap-2"><Meter value={profile.difficulty} mark="dot" /></span>, note: `${t('assetDrawer.metric_difficulty')} · ${t(`assetDrawer.difficulty_${profile.difficulty}`)}` } : null,
              profile?.ease ? { key: 'ease', icon: Sparkles, text: <span className="inline-flex items-center gap-2"><Meter value={profile.ease} mark="bolt" /></span>, note: `${t('assetDrawer.metric_ease')} · ${t(`assetDrawer.ease_${profile.ease}`)}` } : null,
              audience ? { key: 'audience', icon: UsersRound, text: audience, note: t('assetDrawer.metric_audience') } : null,
              connector ? { key: 'state', icon: connector.state?.connected ? Plug : Unplug, text: t(connector.state?.connected ? 'assetDrawer.connectorConnected' : 'assetDrawer.connectorNotConnected') } : null,
            ]} />
          </SideBlock>
          {related ? <SideBlock title={t('work.related')} data="related">{related}</SideBlock> : null}
        </>
      }>
      {/* a connector: connected or not, what to say, how it works and what it can do */}
      {connector ? <ConnectorBody plugin={plugin} title={title} state={connector.state} /> : (
        <div className="flex max-w-[760px] flex-col" data-plugin-about="">
          {summary ? <p className="mb-8 text-[16px] leading-[1.7] text-[var(--text)]">{summary}</p> : null}
          {highlights.length || about.length ? (
            <DocSection title={t('assetDrawer.docAbout')}>
              {about.length ? <DocLines lines={about} /> : null}
              {highlights.length ? <div className={about.length ? 'mt-6' : ''}><DocHighlights items={highlights} /></div> : null}
            </DocSection>
          ) : null}
          {examples.length ? <DocSection title={t('assetDrawer.docAgent')} note={t('assetDrawer.docAgentNote')}><DocAgent examples={examples} put={t('assetDrawer.docPut')} /></DocSection> : null}
          {steps.length ? <DocSection title={t('assetDrawer.connectorHow')}><DocSteps steps={steps} /></DocSection> : null}
          {keys.length ? <DocSection title={t('assetDrawer.docKeys')}><DocKeys items={keys} /></DocSection> : null}
          <DocOff text={plugin.soon ? t('assetDrawer.pluginSoonNote') : sorted.off ?? t('assetDrawer.pluginOffNote')} />
        </div>
      )}
    </WorkPage>
  );
}
/** One of what an agent brings of its own, in its folded group: its name, what it is, its switch. */
function AgentLine({ title, detail, control }: { title: string; detail: string; control: React.ReactNode }) {
  return (
    <div className="flex min-h-[48px] items-center gap-3 border-b border-[var(--border)] py-2 last:border-b-0">
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13.5px] text-[var(--text)]">{title}</div>
        {detail ? <div className="truncate text-[12.5px] text-[var(--text-faint)]" title={detail}>{detail}</div> : null}
      </div>
      {control}
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="px-6 py-12 text-center text-sm text-[var(--text-muted)]">{text}</p>;
}

function PluginsPage({ title, bare, children }: { title: string; bare: boolean; children: React.ReactNode }) {
  if (bare) return <div className="library-pane-body" data-library-pane-body="">{children}</div>;
  return <div className={`min-h-0 flex-1 overflow-y-auto ${PAGE_INSET} pb-14`}>
    <h2 className="my-5 text-xl font-semibold">{title}</h2>
    {children}
  </div>;
}

function useAgentExtras(shown: boolean) {
  const [groups, setGroups] = React.useState<AgentGroup[]>([]);
  const [mcp, setMcp] = React.useState<McpGroup[]>([]);
  const host = studioHost?.agents;
  const read = React.useCallback(async () => {
    if (!host) return;
    const agents = (await host.list().catch(() => [])).filter((a) => a.status === 'ready' && a.shown);
    const skills = await Promise.all(agents.map(async (a) => {
      const own = host.skills ? await host.skills(a.id).catch(() => null) : null;
      return own?.filtered && own.skills.length ? { id: a.id, name: a.name, skills: own.skills } : null;
    }));
    const servers = await Promise.all(agents.map(async (a) => {
      const own = host.mcp ? await host.mcp(a.id).catch(() => null) : null;
      return own?.servers.length ? { id: a.id, name: a.name, filtered: own.filtered, servers: own.servers } : null;
    }));
    setGroups(skills.filter((g): g is AgentGroup => g != null));
    setMcp(servers.filter((g): g is McpGroup => g != null));
  }, [host]);
  React.useEffect(() => { if (shown) void read(); }, [shown, read]);
  const allow = (id: HostAgentId, name: string, allowed: boolean) => {
    setGroups((list) => list.map((g) => (g.id === id ? { ...g, skills: g.skills.map((k) => (k.name === name ? { ...k, allowed } : k)) } : g)));
    void host?.allowSkill?.(id, name, allowed)?.catch(() => {}).finally(() => { void read(); });
  };
  const allowMcp = (id: HostAgentId, name: string, allowed: boolean) => {
    setMcp((list) => list.map((g) => (g.id === id ? { ...g, servers: g.servers.map((k) => (k.name === name ? { ...k, allowed } : k)) } : g)));
    void host?.allowMcp?.(id, name, allowed)?.catch(() => {}).finally(() => { void read(); });
  };
  return { groups: shown ? groups : [], mcp: shown ? mcp : [], allow, allowMcp };
}




function MineControl({ off, label, items, note }: { off: boolean; label: string; items: readonly ContextMenuEntry[]; note?: string | undefined }) {
  const turn = items.find((item): item is ContextMenuEntry & { onSelect: () => void } => 'id' in item && item.id === 'turn' && 'onSelect' in item);
  return (
    <span className="flex items-center gap-2.5" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      {note && !off ? <span className="rounded-full bg-[var(--bg-pressed)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--text-muted)]">{note}</span> : null}
      <ManageButton label={label} items={items} />
      {turn ? <SettingsSwitch checked={!off} label={label} onChange={() => turn.onSelect()} /> : null}
    </span>
  );
}

/** Not out yet: a word where its button will be. */
function SoonMark() {
  const t = useT();
  return <span className="inline-flex h-7 items-center rounded-full bg-[var(--bg-field)] px-2.5 text-[12.5px] text-[var(--text-muted)]">{t('assetDrawer.comingSoon')}</span>;
}
