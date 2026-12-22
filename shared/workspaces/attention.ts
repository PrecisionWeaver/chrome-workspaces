import type { WaitingOn, WorkspaceStatus } from '../protocol/workspace';

export type AttentionKind = 'needs_input' | 'finished';

/** What about a workspace is worth a notification; `reminder` is Claude's idle nudge, a minute after a turn nobody answered. */
export type WorkspaceNotice = 'question' | 'permission' | 'gate' | 'finished' | 'reminder';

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

/** How many workspaces hold for an answer or a permission (red dots), and how many have only finished their turn (blue ones). */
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
 * waiting for input, or that went from working to idle (finished). A workspace seen for the first time
 * is never an event, so opening Chrome with sessions already waiting does not notify.
 */
export function attentionEvents(
  previous: Readonly<Record<string, WorkspaceStatus>>,
  next: Readonly<Record<string, WorkspaceStatus>>,
  waiting: Readonly<Record<string, WaitingOn>> = {},
): AttentionEvent[] {
  const events: AttentionEvent[] = [];
  for (const [id, status] of Object.entries(next)) {
    if (!(id in previous)) continue;
    const before = previous[id];
    if (status === 'needs_input' && before !== 'needs_input') events.push({ id, kind: waitingNotice(before, waiting[id]) });
    else if (status === 'idle' && before === 'working') events.push({ id, kind: 'finished' });
  }
  return events;
}

export type WaitingKind = 'permission' | 'question';

export interface WaitingDescription {
  kind: WaitingKind;
  /** For a notification: "<name> needs your permission" or "<name> needs your input". */
  title: string;
  /** Claude's own words, when the hook had them. */
  message: string;
}

/** Whether a waiting workspace wants a permission answered or anything else (a question, a dialog). */
export const waitingKind = (waiting: WaitingOn | null | undefined): WaitingKind => (waiting?.type === 'permission_prompt' ? 'permission' : 'question');

/** What to tell the user about a workspace that is waiting. */
export function describeWaiting(name: string, waiting: WaitingOn | null | undefined): WaitingDescription {
  const kind = waitingKind(waiting);
  return {
    kind,
    title: kind === 'permission' ? `${name} needs your permission` : `${name} needs your input`,
    message: waiting?.message || 'Claude is waiting for you.',
  };
}

/**
 * What a status dot shows. Claude's idle nudge (a Notification of type `idle_prompt`, about a minute after a turn
 * ends) sets `needs_input` like a question does, but it only means the turn is over: it shows as `finished`, so a
 * real wait for you (a question, a permission) stands out.
 */
export type ShownStatus = WorkspaceStatus | 'finished';

export const shownStatus = (status: WorkspaceStatus | null | undefined, waiting: WaitingOn | null | undefined): ShownStatus =>
  status === 'needs_input' && waiting?.type === 'idle_prompt' ? 'finished' : (status ?? null);

/** `shownStatus` for every workspace in a snapshot. */
export const shownStatuses = (statuses: Readonly<Record<string, WorkspaceStatus>>, waiting: Readonly<Record<string, WaitingOn>>): Record<string, ShownStatus> =>
  Object.fromEntries(Object.entries(statuses).map(([id, status]) => [id, shownStatus(status, waiting[id])]));

/** A status in a word or two, for chips, labels and hints: a wait for a permission is named as such, and the idle nudge is `finished`. */
export function statusLabel(status: WorkspaceStatus | null | undefined, waiting: WaitingOn | null | undefined): string {
  const shown = shownStatus(status, waiting);
  if (shown === 'needs_input') return waitingKind(waiting) === 'permission' ? 'needs permission' : 'needs input';
  return shown ?? '';
}
