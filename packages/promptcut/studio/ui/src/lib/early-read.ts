/**
 * What the page began to read before its code was there: the page's own first lines (studio/ui/workbenches.ts writes
 * them into it) ask Studio for the plugins, and for the project the address names, while the editor's modules are
 * still being fetched and run. Each answer is taken once, by the first read that would have asked the same; every
 * read after it asks Studio again. None there (a page built without them, an answer that did not come): null, and the
 * read asks as it always did.
 */
interface Early { plugins?: Promise<Response> | null; project?: { id: string; answer: Promise<Response> } | null }

const early = (): Early | null => (typeof window === 'undefined' ? null : (window as unknown as { __promptcutEarly?: Early }).__promptcutEarly ?? null);

/** An answer that came, whatever it says (a refusal is said as the read would say it); null: it did not come. */
const came = (answer: Promise<Response>): Promise<Response | null> => answer.then((res) => res, () => null);

/** GET /api/plugins, asked as the page opened. */
export function earlyPlugins(): Promise<Response | null> | null {
  const held = early();
  const answer = held?.plugins;
  if (!held || !answer) return null;
  held.plugins = null;
  return came(answer);
}

/** GET /api/projects/<id>, asked as the page opened at that project; `signal`: the read's, which it gives up at
 *  (a timeout) as its own fetch would, with the signal's reason. */
export function earlyProject(id: string, signal?: AbortSignal | null): Promise<Response | null> | null {
  const held = early();
  const project = held?.project;
  if (!held || !project || project.id !== id) return null;
  held.project = null;
  const answer = came(project.answer);
  if (!signal) return answer;
  return new Promise((done, fail) => {
    if (signal.aborted) { fail(signal.reason); return; }
    const stop = () => fail(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    void answer.then((res) => { signal.removeEventListener('abort', stop); done(res); });
  });
}
