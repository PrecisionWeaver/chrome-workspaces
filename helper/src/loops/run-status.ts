import { API_ERROR } from '../../../shared/protocol/session-file';
import { TURN_OVER, type WaitingOn, type WorkspaceStatus } from '../../../shared/protocol/workspace';
import { describeRunWait, type LoopRun } from '../../../shared/workspaces/loops';
import type { WorkspaceSession } from '../claude/session-status';

export interface RunStatusOptions {
  /** What the hooks last reported for a workspace's claude. */
  session: (id: string) => WorkspaceSession | undefined;
  /** The workspace's loop run, if one is under way. */
  run: (id: string) => LoopRun | undefined;
  workspaceIds: () => string[];
  now?: () => number;
}

/** How long a resumed claude has to report its start; one attached to in the background never does, and its status stands. */
export const RESUME_WAIT_MS = 60_000;

export interface RunStatus {
  /** Notes that a loop is starting the workspace's claude again in a new conversation. */
  markRestarting(id: string): void;
  /** Notes that the workspace's claude is starting again on the same conversation. */
  markResuming(id: string): void;
  /** The status the hooks report, as the loop engine and scheduler read it. */
  hookStatus(id: string): WorkspaceStatus;
  /** What an idle workspace's loop waits on the person for: a gate to send, or a paused run to resume. */
  loopWait(id: string): WaitingOn | null;
  /** Each workspace's status, a loop waiting on the person reading as needing input, and one waiting out an error as working. */
  statuses(): Record<string, WorkspaceStatus>;
  /** What each workspace waiting on the person waits for: claude's own question first, else its loop, else only the next message, its turn being over. */
  waiting(): Record<string, WaitingOn>;
}

/**
 * The status of workspaces as loops see it, and as everything else does while a loop waits on the person: the list,
 * the badge, notifications and `wait` all read a gate or a paused run as needing input.
 */
export function createRunStatus({ session, run, workspaceIds, now = Date.now }: RunStatusOptions): RunStatus {
  // Workspaces whose claude a loop started again in a new conversation, with the conversation they were on.
  const restarting = new Map<string, string | null>();
  // Workspaces whose claude is starting again on the same conversation, with when it had last started.
  const resuming = new Map<string, { startedAt: string | null; until: number }>();

  /** Whether the workspace's loop is waiting out a passing error, which asks nothing of the person yet. */
  const waitingOutError = (id: string): boolean => session(id)?.waiting?.type === API_ERROR && run(id)?.retryAt !== undefined;

  function loopWait(id: string): WaitingOn | null {
    const current = session(id)?.status === 'idle' ? run(id) : undefined;
    const message = current ? describeRunWait(current) : null;
    return current && message ? { type: current.state === 'gate' ? 'loop_gate' : 'loop_paused', message } : null;
  }

  /** Claude answered the workspace's turn and nothing more is coming: a loop with steps left sends the next by itself. */
  const turnOver = (id: string): WaitingOn | null => {
    const current = session(id);
    return current?.status === 'idle' && current.turnOver && !run(id) ? { type: TURN_OVER, message: '' } : null;
  };

  return {
    markRestarting(id) {
      restarting.set(id, session(id)?.claudeSessionId ?? null);
    },
    markResuming(id) {
      const current = session(id);
      if (current) resuming.set(id, { startedAt: current.startedAt, until: now() + RESUME_WAIT_MS });
    },
    // Until a restarted workspace's new conversation reports, the old one's status is not its own: an old idle would
    // have a loop type into a claude still starting.
    hookStatus(id) {
      const current = session(id);
      if (restarting.has(id)) {
        if ((current?.claudeSessionId ?? null) === restarting.get(id)) return null;
        restarting.delete(id);
      }
      const resumed = resuming.get(id);
      if (resumed) {
        // The status is still the one from before, so an idle would have a loop type into a claude that is not up yet.
        if (current?.startedAt === resumed.startedAt && now() < resumed.until) return null;
        resuming.delete(id);
      }
      // claude's idle nudge, a minute after a turn ends, asks nothing: a run resumed or checked after it can go on.
      if (current?.status === 'needs_input' && current.waiting?.type === 'idle_prompt') return 'idle';
      return current?.status ?? null;
    },
    loopWait,
    statuses: () =>
      Object.fromEntries(workspaceIds().map((id) => [id, waitingOutError(id) ? 'working' : loopWait(id) ? 'needs_input' : (session(id)?.status ?? null)])),
    waiting: () =>
      Object.fromEntries(
        workspaceIds().flatMap((id) => {
          const on = waitingOutError(id) ? null : (session(id)?.waiting ?? loopWait(id) ?? turnOver(id));
          return on ? [[id, on]] : [];
        }),
      ),
  };
}
