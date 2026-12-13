import React from 'react';
import { Check, Loader2 } from 'lucide-react';
import type { Candidate, Line, RecordingLines, ScriptMatch } from '../lib/script-match';
import { occurrences, remember, restoreChoices, type Decision, type ScriptChoice } from '../lib/script-session';
import styles from './TakeFinder.module.css';

/** Kept by TakeFinder so matches and choices survive Arrange, Back and reopening. */
export type ScriptState = { match: ScriptMatch | null; choices: Decision[]; active: number; explicit: ScriptChoice[] };
export const emptyScript: ScriptState = { match: null, choices: [], active: 0, explicit: [] };

type Props = {
  files: RecordingLines[];
  script: string;
  write: (s: string) => void;
  back: () => void;
  state: ScriptState;
  update: React.Dispatch<React.SetStateAction<ScriptState>>;
  /** What Arrange will do to the cut already made, when there is one. */
  hint?: string;
  review: (lines: Line[], notes: ScriptNote[], choices: Decision[]) => void;
  player: (line: Line) => React.ReactNode;
};
const overlap = (a: Line, b: Line) => a.file === b.file && Math.min(a.end,b.end) > Math.max(a.start,b.start);
const time = (ms: number) => Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0');

export type ScriptNote = { index: number; expected: string; take: Candidate | null };
export const different = (take: Candidate) => {
  const w = take.wording;
  return !!(take.changes.length || w?.omitted.length || w?.substituted.length || w?.extra.length || w?.outside.length);
};
function differences(take: Candidate) {
  if (take.changes.length) return take.changes.map(c =>
    'Check the ' + c.kind + ' · ' + (c.expected.join(' ') || '—') + ' → ' + (c.heard.join(' ') || '—'));
  const w = take.wording;
  if (!w) return [];
  return [...w.substituted.map(s => 'Script “' + s.expected + '” · Heard “' + s.heard + '”'),
    ...(w.omitted.length ? ['Missing “' + w.omitted.join(' ') + '”'] : []),
    ...(w.extra.length ? ['Extra “' + w.extra.join(' ') + '”'] : []),
    ...(w.outside.length ? ['Also in this take · “' + w.outside.join(' ') + '”'] : [])];
}
export const notesOf = (match: ScriptMatch, choices: Decision[]): ScriptNote[] => match.passages.flatMap(({ text }, i) => {
  const take = choices[i];
  return take === null || (take && different(take)) ? [{ index: i + 1, expected: text, take }] : [];
});

export function ScriptCut({ files, script, write, back, review, player, state, update, hint }: Props) {
  const task = React.useRef<Worker | null>(null);
  const [matching, busy] = React.useState(false);
  const [error, report] = React.useState('');
  const { match, choices, active } = state;
  const [option, hear] = React.useState<Candidate | null>(() =>
    match ? choices[active] ?? match.passages[active]?.candidates[0] ?? null : null);
  const list = React.useRef<HTMLDivElement>(null);
  const stop = () => { task.current?.terminate(); task.current = null; busy(false); };
  React.useEffect(() => () => task.current?.terminate(), []);
  const run = () => {
    if (!script.trim() || task.current) return;
    busy(true); report('');
    const failed = () => { stop(); report('Couldn’t match the script. Try a shorter section.'); };
    try {
      const worker = task.current = new Worker(new URL('../lib/script-match.worker.ts', import.meta.url), { type: 'module' });
      worker.onerror = failed;
      worker.onmessage = (event: MessageEvent<ScriptMatch>) => {
        if (worker !== task.current) return;
        stop();
        const result = event.data;
        if (result.truncated) { report('Split this script into sections of 400 sentences or fewer.'); return; }
        if (!result.passages.length) { report('Paste the words you recorded.'); return; }
        // Explicit choices come back for unchanged lines, repeats included, resolved against the fresh candidates.
        const next = restoreChoices(result.passages, state.explicit);
        const first = Math.max(0, next.findIndex(c => c === undefined));
        update(s => ({ ...s, match: result, choices: next, active: first }));
        hear(next[first] ?? result.passages[first]!.candidates[0] ?? null);
      };
      worker.postMessage({ script, files });
    } catch { failed(); }
  };
  React.useLayoutEffect(() => {
    list.current?.querySelector('[aria-current="true"]')?.scrollIntoView({block:'nearest'});
  }, [active,match]);
  if (!match) return <div className={styles.setup}>
    <p>Paste the script in the order you want to hear it. You’ll get a draft from your recordings to check before inserting.</p>
    <textarea autoFocus className={styles.script} aria-label="Your script" disabled={matching} value={script}
      placeholder="Paste your script here…" onChange={e => write(e.target.value)} />
    {error && <div role="alert">{error}</div>}
    <div className={styles.actions}>
      <button onClick={matching ? stop : back}>{matching ? 'Cancel' : 'Back to lines'}</button>
      <button disabled={!script.trim() || matching} className={styles.primary} onClick={run}>
        {matching ? <><Loader2 size={15} className="motion-safe:animate-spin"/>Matching takes…</> : 'Match recordings'}
      </button>
    </div>
  </div>;
  const current = match.passages[active]!;
  const chosen = choices.filter((v): v is Candidate => !!v);
  const pending = choices.filter(c => c === undefined).length;
  const skipped = choices.length - chosen.length - pending;
  const repeated = option && choices.some((pick, i) => i !== active && pick && overlap(pick, option));
  const nth = occurrences(match.passages);
  const visit = (index: number, draft = choices) => {
    update(s => ({ ...s, active: index }));
    hear(draft[index] ?? match.passages[index]!.candidates[0] ?? null);
  };
  const decide = (take: Candidate | null) => {
    const next = [...choices];
    next[active] = take;
    const later = next.findIndex((c, i) => i > active && c === undefined);
    const index = later < 0 ? next.findIndex(c => c === undefined) : later;
    update(s => ({ ...s, choices: next, explicit: remember(s.explicit, current.text, nth[active]!, take), active: index >= 0 ? index : active }));
    if (index >= 0) hear(next[index] ?? match.passages[index]!.candidates[0] ?? null);
  };
  const decided = choices[active];
  const nextCheck = choices.findIndex((c,i) => c === undefined && i > active);
  return <div className={styles.review} data-script-review="">
    <div className={styles.browse}>
      <div className={styles.choice}>
        <strong aria-live="polite">{chosen.length} chosen · {pending} to check{skipped > 0 && ' · ' + skipped + ' skipped'}</strong>
        <button onClick={() => update(s => ({ ...s, match: null }))}>Edit script</button>
      </div>
      <div className={styles.list} ref={list}>
        {match.passages.map((passage, i) => {
          const pick = choices[i];
          const state = pick ? (different(pick) ? 'reworded' : 'chosen') : pick === null ? 'skipped' : 'check';
          return <section key={i}>
            <button aria-current={active === i} aria-pressed={active === i} data-line={state} onClick={() => visit(i)}>
              <small>{i+1} · {state === 'reworded' ? 'Chosen · different wording' : state === 'chosen' ? 'Chosen'
                : state === 'skipped' ? 'Skipped · left out of the cut' : passage.status === 'missing' ? 'No close match' : 'Check take'}</small>
              {passage.text}
            </button>
          </section>;
        })}
      </div>
      <div className={styles.scriptFoot}>
        {pending ? <button className={styles.cut} onClick={() => visit(nextCheck < 0 ? choices.indexOf(undefined) : nextCheck)}>Check next line</button>
          : <button className={styles.primary} disabled={!chosen.length} onClick={() => review(chosen, notesOf(match, choices), choices)}>Arrange ({chosen.length})</button>}
        {hint && <small className={styles.hint}>{hint}</small>}
      </div>
    </div>
    <div className={styles.detail}>
      {decided === null && <div role="status" className={styles.skipped}>Skipped. This line is left out of the cut. Choose a take to bring it back.</div>}
      {option ? <>
        {player(option)}
        <div className={styles.options}>
          {current.candidates.map((take,i) =>
            <button key={i} aria-pressed={option === take} onClick={() => hear(take)}>
              {decided === take && <Check size={13}/>}Take {i+1}
            </button>)}
        </div>
        <small>{option.file.split('/').pop()} · {time(option.start)}–{time(option.end)}</small>
        {different(option) ? <div className={styles.compare}>
          <span><small>Script</small>{current.text}</span>
          <span><small>This take says</small>{option.text}</span>
        </div> : <p>{option.text}</p>}
        {different(option) && <div role="status" className={styles.caution}>
          {differences(option).map((text,i) => <div key={i}>{text}</div>)}
        </div>}
        {repeated && <div role="status" className={styles.caution}>This repeats part of another chosen take.</div>}
      </> : <p>No matching take found. Skip this line or edit your script to try different wording.</p>}
      <div className={styles.actions}>
        <button disabled={decided === null} onClick={() => decide(null)}>Skip line</button>
        {option && <button className={styles.primary} disabled={decided === option} onClick={() => decide(option)}>
          {decided === option ? 'Chosen' : repeated ? 'Use again' : 'Use this take'}
        </button>}
      </div>
    </div>
  </div>;
}
