import React from 'react';
import { studioHost, type HostAgent } from './host';

export function useHostAgents(): HostAgent[] | null {
  const [agents, setAgents] = React.useState<HostAgent[] | null>(null);
  React.useEffect(() => {
    const host = studioHost?.agents;
    if (!host) return undefined;
    let live = true;
    let revision = 0;
    const read = (ask: () => Promise<HostAgent[]>) => {
      const started = revision;
      void ask().then((list) => { if (live && revision === started) setAgents(list); }).catch(() => {});
    };
    const stop = host.onChange((list) => { revision++; if (live) setAgents(list); });
    read(() => host.list());
    /* a sign-in finished in Terminal: coming back is the moment to look again */
    const onFocus = () => read(() => host.list());
    window.addEventListener('focus', onFocus);
    return () => { live = false; stop(); window.removeEventListener('focus', onFocus); };
  }, []);
  return agents;
}
