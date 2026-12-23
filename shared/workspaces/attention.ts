import { API_ERROR } from '../protocol/session-file';
import { TURN_OVER, type WaitingOn, type WorkspaceStatus } from '../protocol/workspace';

export type AttentionKind = 'needs_input' | 'finished';

/** What about a workspace is worth a notification; `reminder` is Claude's idle nudge, a minute after a turn nobody answered. */
export type WorkspaceNotice = 'question' | 'permission' | 'error' | 'gate' | 'finished' | 'reminder';

/** What a workspace reports that is no change of status: its loop had its last step answered, or claude compacted the conversation by itself. */
export type SessionNotice = 'loopFinished' | 'compacted';

export interface AttentionEvent {
  id: string;
  kind: WorkspaceNotice;
}

/** What a workspace that just started needing input is told as. A nudge straight after work, its idle never seen, is the turn finishing. */
function waitingNotice(before: WorkspaceStatus, waiting: WaitingOn | undefined): WorkspaceNotice {
  if (waiting?.type === 'idle_prompt') return before === 'working' ? 'finished' : 'reminder';
  if (waiting?.type === 'loop_gate') return 'gate';
  return waitingKind(waiting);
}

/** How many workspaces hold for an answer or a permission, or stopped on an error (red dots), and how many have only finished their turn (blue ones). */
export function attentionCounts(
  statuses: Readonly<Record<string, WorkspaceStatus>>,
  waiting: Readonly<Record<string, WaitingOn>>,
  ids: Iterable<string>,
): Record<AttentionKind, number> {
  const counts = { needs_input: 0, finished: 0 };
  for (const id of ids) {
    const shown = shownStatus(statuses[id], waiting[id]);
    if (shown === 'needs_input' || shown === 'finished') counts[shown]++;
  }
  return counts;
}

/**
 * What changed between two status snapshots that is worth telling the user: a workspace that started
 * waiting for input, or that went from working to idle (finished). A message that fails at once can go from one
 * wait to an error with no work seen between, so an error is told by what was waited on before. A workspace seen for the first time
 * is never an event, so opening Chrome with sessions already waiting does not notify.
 */
export function attentionEvents(
  previous: Readonly<Record<string, WorkspaceStatus>>,
  next: Readonly<Record<string, WorkspaceStatus>>,
  waiting: Readonly<Record<string, WaitingOn>> = {},
  waited: Readonly<Record<string, WaitingOn>> = {},
): AttentionEvent[] {
  const events: AttentionEvent[] = [];
  for (const [id, status] of Object.entries(next)) {
    if (!(id in previous)) continue;
    const before = previous[id];
    const failed = waiting[id]?.type === API_ERROR && waited[id]?.type !== API_ERROR;
    if (status === 'needs_input' && (before !== 'needs_input' || failed)) events.push({ id, kind: waitingNotice(before, waiting[id]) });
    else if (status === 'idle' && before === 'working') events.push({ id, kind: 'finished' });
  }
  return events;
}

export type WaitingKind = 'permission' | 'question' | 'error';

export interface WaitingDescription {
  kind: WaitingKind;
  /** For a notification: "<name> needs your permission", "<name> needs your input" or "<name> stopped on an error". */
  title: string;
  /** Claude's own words, when the hook had them. */
  message: string;
}

/** Whether a waiting workspace wants a permission answered, stopped on an error, or wants anything else (a question, a dialog). */
export function waitingKind(waiting: WaitingOn | null | undefined): WaitingKind {
  if (waiting?.type === 'permission_prompt') return 'permission';
  return waiting?.type === API_ERROR ? 'error' : 'question';
}

const WAITING_TITLES: Record<WaitingKind, string> = {
  permission: 'needs your permission',
  question: 'needs your input',
  error: 'stopped on an error',
};

const WAITING_LABELS: Record<WaitingKind, string> = { permission: 'needs permission', question: 'needs input', error: 'stopped on an error' };

/** What to tell the user about a workspace that is waiting. */
export function describeWaiting(name: string, waiting: WaitingOn | null | undefined): WaitingDescription {
  const kind = waitingKind(waiting);
  return {
    kind,
    title: `${name} ${WAITING_TITLES[kind]}`,
    message: waiting?.message || (kind === 'error' ? 'Claude could not finish its turn.' : 'Claude is waiting for you.'),
  };
}

/**
 * What a status dot shows. A workspace is `finished` from the moment claude answers a turn (`idle`, waiting on
 * `TURN_OVER`) until it is sent something, so one that is done is told from one that has taken no turn. Claude's idle
 * nudge (a Notification of type `idle_prompt`, about a minute after a turn ends, which claude does not always send)
 * sets `needs_input` like a question does, but it only means the same thing: it shows as `finished` too, so a real
 * wait for you (a question, a permission) stands out.
 */
export type ShownStatus = WorkspaceStatus | 'finished';

export const shownStatus = (status: WorkspaceStatus | null | undefined, waiting: WaitingOn | null | undefined): ShownStatus =>
  (status === 'needs_input' && waiting?.type === 'idle_prompt') || (status === 'idle' && waiting?.type === TURN_OVER) ? 'finished' : (status ?? null);

/** `shownStatus` for every workspace in a snapshot. */
export const shownStatuses = (statuses: Readonly<Record<string, WorkspaceStatus>>, waiting: Readonly<Record<string, WaitingOn>>): Record<string, ShownStatus> =>
  Object.fromEntries(Object.entries(statuses).map(([id, status]) => [id, shownStatus(status, waiting[id])]));

/** A status in a word or two, for chips, labels and hints: a wait for a permission and an error are named as such, and the idle nudge is `finished`. */
export function statusLabel(status: WorkspaceStatus | null | undefined, waiting: WaitingOn | null | undefined): string {
  const shown = shownStatus(status, waiting);
  if (shown === 'needs_input') return WAITING_LABELS[waitingKind(waiting)];
  return shown ?? '';
}
