/**
 * Why the composer cannot send what is written right now, in words the person can act on. The composer keeps the
 * message whatever the reason; nothing here sends it later on its own (coming back online, an agent signing in or an
 * account switched never sends a held message: the person presses Send again).
 */

/** The agent's state as the app's roster tells it (lib/desktop-bridge RosterAgent['status']). */
export type RosterStatus = 'ready' | 'off' | 'sign-in' | 'waiting' | 'missing' | 'key' | 'checking';

export type SendBlock =
  /** the chat's history is still being read (a reload put back running turns) */
  | 'restoring'
  | 'offline'
  /** the roster is not read yet, or the agent is being checked */
  | 'checking'
  /** the agent is signing in */
  | 'signing-in'
  | 'sign-in'
  | 'missing'
  | 'off'
  | 'key'
  /** the conversation's agent is not on the roster at all */
  | 'unavailable';

export interface SendState {
  restored: boolean;
  online: boolean;
  /** null: the roster is not read yet */
  agent: { shown: boolean; status: RosterStatus } | null | undefined;
  rosterLoaded: boolean;
}

export function sendBlock({ restored, online, agent, rosterLoaded }: SendState): SendBlock | null {
  if (!restored) return 'restoring';
  if (!online) return 'offline';
  if (!rosterLoaded) return 'checking';
  if (!agent) return 'unavailable';
  if (!agent.shown) return 'off';
  switch (agent.status) {
    case 'ready': return null;
    case 'checking': return 'checking';
    case 'waiting': return 'signing-in';
    default: return agent.status;
  }
}

/** Reasons the person fixes in Settings → Agents (the others clear by themselves, and the message waits for Send). */
export function blockOpensSettings(block: SendBlock | null): boolean {
  return block === 'sign-in' || block === 'missing' || block === 'off' || block === 'key' || block === 'unavailable';
}

/** The i18n paths for a block: the status line under the composer and the send button's short label. */
export function blockWords(block: SendBlock): { status: string; label: string } {
  return { status: `composer.blocked.${block}`, label: `composer.blockedLabel.${block}` };
}
