/**
 * A turn's reply with a plan, as the chat shows it (plan-card-ui.test.mjs): the reply's words, its plan card on the
 * conversation's last turn and one on an earlier turn, a reply still streaming its plan, the composer, and the
 * conversation's … menu with Plan first. The page has the app's bridge (shell/bridge.ts) over a stubbed
 * `window.promptcutNative`, so the setting is written the way the app writes it.
 */
import '../shell/bridge.ts';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Markdown } from '../chat/src/components/Markdown';
import { AgentActivityList } from '../chat/src/components/AgentActivityRow';
import { PlanActionsContext, TurnPlan } from '../chat/src/components/PlanCard';
import { PromptEditor, type PromptEditorHandle } from '../chat/src/components/prompt-editor';
import { ConversationTitle } from '../chat/src/components/ConversationSessionBar';
import { setProjectPlanFirst, useProjectChat, useProjectPlanFirst } from '../chat/src/lib/chat-store';
import { planActions } from '../chat/src/lib/plan-first';
import { shownReply } from '../chat/src/lib/plan-markers';
import '../shell/shell.css';
import '../chat/src/chat.css';

const PROJECT = { id: 'p1', path: '/fixture/project' };
const REPLY = [
  'This touches most of the video, so here is what I will change first:',
  '',
  '[[plan]]',
  '1. Cut the long pause at 0:42 and the retake at 1:10',
  '2. Music under the intro, 0:00 to 0:18, low under the voice',
  '3. B-roll of the app over 1:05 to 1:20',
  '4. Bigger captions, two lines at most',
  '[[/plan]]',
].join('\n');
const STREAMING = 'Here is the plan:\n\n[[plan]]\n1. Cut the pa';

type Fixture = { sent: string[] };
const fixture = window as unknown as Fixture;
fixture.sent = [];

function Turn({ id, reply, last, completed = true, changed = false }: { id: string; reply: string; last: boolean; completed?: boolean; changed?: boolean }) {
  return (
    <div data-turn={id} className="flex min-w-0 flex-col gap-2">
      <div className="py-1.5"><Markdown text={shownReply(reply)} /></div>
      <TurnPlan turnId={id} reply={reply} last={last} completed={completed} changed={changed} />
    </div>
  );
}

function Fixture() {
  const ready = useProjectChat(PROJECT);
  const planFirst = useProjectPlanFirst(PROJECT.path);
  const composer = React.useRef<PromptEditorHandle>(null);
  const draft = React.useRef('');
  const [sent, setSent] = React.useState<string[]>([]);
  const actions = React.useMemo(() => planActions({
    send: (text) => { fixture.sent.push(text); setSent((list) => [...list, text]); return true; },
    composer: () => composer.current,
    draft: () => draft.current,
  }), []);
  if (!ready) return null;
  return (
    <div className="pc-chat flex h-screen w-[400px] flex-col bg-[var(--bg-panel)] text-[var(--text)]">
      <div className="flex h-11 items-center px-2">
        <ConversationTitle sessionId="s1" title="Launch video" pinned={false} unread={false} running={false}
          onRename={() => {}} planFirst={planFirst} onPlanFirst={(mode) => setProjectPlanFirst(PROJECT.path, mode)} />
      </div>
      <PlanActionsContext.Provider value={actions}>
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-auto px-4 py-3">
          <Turn id="t0" reply={'[[plan]]\n1. Louder music\n[[/plan]]\n\nDone: the music is louder.'} last={false} changed />
          <Turn id="t1" reply={'[[plan]]\n1. Trim the intro to 0:08\n[[/plan]]'} last={false} />
          <Turn id="t2" reply={REPLY} last={sent.length === 0} />
          {sent.map((text, i) => (
            <div key={i} data-sent className="self-end rounded-[var(--r-xl)] rounded-br-[var(--r-xs)] bg-[var(--chat-message-bg)] px-3.5 py-2 text-[14px]">{text}</div>
          ))}
          {/* a reply still writing its plan, as the turn's rows show it */}
          <div data-streaming><AgentActivityList items={[{ kind: 'text', label: '', id: 'live', text: STREAMING, pending: true }]} /></div>
        </div>
      </PlanActionsContext.Provider>
      <div className="m-3 rounded-[16px] border border-[var(--border-strong)] bg-[var(--chat-composer-bg)] px-3 py-2" data-composer>
        <PromptEditor ref={composer} defaultValue="" references={[]} onChange={(state) => { draft.current = state.text; }}
          removeLabel="Remove" placeholder="Ask for a change" minHeight={44} maxHeight={200}
          contentClassName="text-[14px] leading-[22px] outline-none" />
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Fixture />);
