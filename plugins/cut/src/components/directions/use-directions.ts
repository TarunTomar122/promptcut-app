import * as React from 'react';
import { pluginApi } from 'promptcut/studio';
import type { Direction } from './Artwork';

type Choice = Direction | null;
type ChatRequest = {
  projectId: string;
  override?: Choice;
  once(style: Choice): void;
  applied(): void;
};

// Chat and Auto Cut share Studio's selection. Keep the library and reference frames out of events.
function brief(style: Choice): Choice {
  if (!style) return null;
  const { id, name, notes, palette } = style;
  return { id, name, notes, palette, version: 1 };
}

export function useDirections(projectId: string, enabled: boolean) {
  const [browser, show] = React.useState<{ frame: { src: string | null } | null; chat?: ChatRequest } | null>(null);
  const [name, setName] = React.useState<string>();
  const current = React.useRef<{ style?: Choice; problem?: boolean }>({});
  const announce = React.useCallback(() => {
    window.dispatchEvent(new CustomEvent('promptcut:broll-state', {
      detail: { projectId, enabled, ...current.current },
    }));
  }, [projectId, enabled]);
  const apply = React.useCallback((style: Choice, problem = false) => {
    current.current = problem ? { problem: true } : { style: brief(style) };
    setName(problem ? 'Choose style' : style?.name ?? 'Auto');
    announce();
  }, [announce]);
  React.useEffect(() => {
    const loading = current.current = {};
    setName(undefined);
    show(null);
    window.addEventListener('promptcut:broll-query', announce);
    announce();
    if (enabled) {
      const api = pluginApi('autocut', { project: projectId });
      void api.get<{ current: Choice; currentProblem?: boolean }>('projects/' + encodeURIComponent(projectId) + '/directions/current')
        .then(result => {
          if (current.current === loading) apply(result.current, result.currentProblem);
        }).catch(() => {
          if (current.current === loading) apply(null, true);
        });
    }
    return () => {
      current.current = {};
      window.removeEventListener('promptcut:broll-query', announce);
    };
  }, [projectId, enabled, apply, announce]);
  const pick = (style: Choice) => {
    apply(style);
    browser?.chat?.applied();
  };
  const chat = browser?.chat;
  const once = chat ? (style: Choice) => chat.once(brief(style)) : undefined;
  return { browser, show, name, pick, once, override: chat?.override, apply };
}
