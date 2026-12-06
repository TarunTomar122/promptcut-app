/**
 * Settings → Services: every service, then what each kind of media is made with. Services and models are Settings'
 * alone (River 11-29: not the Community's); each service is still a plugin of its own underneath.
 *
 * First the services as chips (ServicesBar): Promptcut's account (credits), the connected ones, the recommended ones,
 * this computer's models (LocalModels), and the rest behind "N more". A chip opens its card (a key pasted, changed or
 * taken away; an account signed in to).
 * Then the defaults, one line per kind (Default models): the model tag every place that makes media shows
 * (components/models/ModelMenu), here setting what the kind is made with (Settings, or a place's "Set as default").
 * A model that cannot run now opens the card of what it needs (a key, or the Promptcut account), here or asked for from
 * elsewhere (lib/service-connect).
 *
 * Media, and web search (for an agent that has none of its own), in one list. Writing, translating subtitles and
 * looking at pictures are the agent's own work, with its own model.
 *
 * Under them, the person's custom services, which their agent calls itself (CustomServices).
 */
import React from 'react';
import { useT } from '@/i18n';
import { SERVICE_VERBS, groupLead, offered, useProviders, type ProviderVerb, type ProvidersHook } from '@/lib/providers';
import { keyOf, madeWithOf } from '@/lib/models';
import { useConnectAsk } from '@/lib/service-connect';
import { ModelTag } from '@/components/models/ModelMenu';
import { KIND_ICON, ProviderDialog, ServicesBar } from './ProvidersSection';
import { SettingsGroup, SettingsItem, SettingsPage } from './ui';
import { CustomServices } from './CustomServices';
import { LocalModelsChip, LocalModelsDialog } from './LocalModels';
import { useLocalModels } from '@/lib/local-models';

export function ModelsSection() {
  const t = useT();
  const got = useProviders();
  /* Local services' name said in the person's language (the server's is English) */
  const hook = { ...got, state: got.state && { ...got.state, providers: got.state.providers.map((p) => (p.id === 'local' ? { ...p, name: t('settings.models.localName') } : p)) } };
  const local = useLocalModels();
  /* a Local model that came, went, or was turned on or off changes what can make each kind */
  const usable = (local.models ?? []).filter((m) => m.on).map((m) => m.id).join();
  React.useEffect(() => { if (local.models) void got.reload(); }, [usable]); // eslint-disable-line react-hooks/exhaustive-deps
  const state = hook.state;
  /* the card open over the page: a provider's id, or 'local' (this computer's models) */
  const [card, setCard] = React.useState<string | null>(null);
  /* a model menu elsewhere asked for a service to be connected (a part of one, as Doubao Speech is Volcengine's: its card) */
  useConnectAsk((id) => setCard(groupLead(id)));
  const shown = card === 'local' ? null : state?.providers.find((p) => p.id === card) ?? null;
  /* a service not connected chosen in a menu: its card, to connect it (a part of one: the whole's card) */
  const connect = (provider: string) => setCard(groupLead(provider));

  return (
    <SettingsPage note={t('settings.models.desc')}>
      {state ? (
        <>
          <ServicesBar hook={hook} onOpen={setCard} local={<LocalModelsChip hook={local} onOpen={() => setCard('local')} />} />
          <SettingsGroup title={t('settings.models.defaults')} footnote={t('settings.models.defaultsNote')}>
            {SERVICE_VERBS.filter((verb) => offered(state, verb)).map((verb) => <DefaultRow key={verb} verb={verb} hook={hook} onConnect={connect} />)}
          </SettingsGroup>
        </>
      ) : null}
      <CustomServices hook={hook} adding={0} />
      {shown ? <ProviderDialog provider={shown} hook={hook} onClose={() => setCard(null)} /> : null}
      {card === 'local' ? <LocalModelsDialog hook={local} onClose={() => setCard(null)} /> : null}
    </SettingsPage>
  );
}

/** One kind of media and what it is made with: the model tag, which sets the kind's default here. */
function DefaultRow({ verb, hook, onConnect }: { verb: ProviderVerb; hook: ProvidersHook; onConnect: (provider: string) => void }) {
  const t = useT();
  const state = hook.state!;
  const label = t(`settings.providers.verbs.${verb}`);
  const Icon = KIND_ICON[verb];
  const now = madeWithOf(state, verb);
  /* music and sound effects can be made by nothing (paid generation off) */
  const audio = verb === 'music' || verb === 'sfx';
  return (
    <SettingsItem
      mark={Icon ? <Icon size={17} strokeWidth={1.75} /> : undefined}
      title={label}
      description={t(`settings.models.about.${verb}`)}
      control={(
        <ModelTag verb={verb} state={state} pick={null} label={label} disabled={hook.busy === verb}
          onPick={(pick) => { if (pick) void hook.chooseModel(verb, keyOf(pick.via, pick.model), pick.via); }}
          onConnect={onConnect}
          none={audio ? { label: t('settings.models.none'), on: Boolean(now && 'off' in now), pick: () => void hook.choose(verb, '') } : undefined} />
      )}
    />
  );
}
