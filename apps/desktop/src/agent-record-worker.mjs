/**
 * A turn's model requests read from the agent's own record and written into its model log (local-agents-ipc.mjs
 * keepAgentRecord), in a worker thread: a record can run to hundreds of megabytes, and reading it, rebuilding each
 * request and writing them out is all synchronous, so on the app's main thread it would freeze the window. Posts
 * `{ ok: true }` once written (or when there is nothing to write), else `{ error }`.
 *
 * The person's saved rules, which the agent was told after their words (<standing_preferences>), are taken out of every
 * string of what is written (promptcut/learnings withoutPreferences): they are the person's, never the project's.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { agentRecordCalls, compactCalls } from './agent-records.mjs';
import { writeModelLog } from './chat-store.mjs';
import { withoutPreferences } from 'promptcut/learnings';

const { agent, sessionId, cwd, turnId, from, to, env, agentLog } = workerData;
try {
  const found = agentRecordCalls({ agent, sessionId, cwd, from, to, env, log: agentLog });
  if (found?.calls.length) writeModelLog(cwd, turnId, withoutPreferences(compactCalls(found.calls)));
  parentPort?.postMessage({ ok: true });
} catch (e) {
  parentPort?.postMessage({ error: e instanceof Error ? e.message : String(e) });
}
