/**
 * What the system notifications for the chat's turns say (turn-notices.mjs), in each of Studio's languages: the
 * project is the title, `{agent}` the agent's name (`agent` for the app's own, which has none), `{error}` why a turn
 * stopped.
 */
export const TURN_NOTICE_WORDS = {
  en: { agent: 'The agent', done: '{agent} has finished.', failed: '{agent} stopped: {error}', asking: '{agent} is waiting for your answer.' },
};
