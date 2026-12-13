import React from 'react';
import { studioHost, type HostAgent } from './host';

export function useHostAgents() {
  const [agents, setAgents] = React.useState<HostAgent[] | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [refreshing, setRefreshing] = React.useState(false);
  const refresh = React.useRef<() => void>(() => {});
  React.useEffect(() => {
    const host = studioHost?.agents;
    if (!host) return;
    let revision = 0;
    let active = 0;
    let manual = false;
    let timer: ReturnType<typeof setTimeout>;
    const show = (list: HostAgent[]) => {
      setAgents(list);
      setFailed(!list.length);
    };
    const read = (explicit = false) => {
      if (manual) return;
      const id = ++active;
      const started = revision;
      manual = explicit;
      if (explicit) setRefreshing(true);
      clearTimeout(timer);
      const finish = (list?: HostAgent[]) => {
        if (id !== active) return;
        active++;
        clearTimeout(timer);
        manual = false;
        setRefreshing(false);
        // An event from the desktop is newer than the original snapshot.
        if (started !== revision) return;
        if (list) show(list);
        else setFailed(true);
      };
      timer = setTimeout(finish, 10_000);
      const request = explicit && host.refresh ? host.refresh() : host.list();
      void request.then(finish, () => finish());
    };
    const stop = host.onChange((list) => { revision++; show(list); });
    refresh.current = () => read(true);
    read();
    // A sign-in may have finished in Terminal while the app was in the background.
    const onFocus = () => read();
    window.addEventListener('focus', onFocus);
    return () => {
      active++;
      clearTimeout(timer);
      window.removeEventListener('focus', onFocus);
      stop();
    };
  }, []);
  return { agents, failed, refreshing, refresh: () => refresh.current() };
}
