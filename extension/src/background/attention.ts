import { attentionCounts, attentionEvents, describeWaiting } from '../../../shared/workspaces/attention';
import type { ControlToClient, ControlToHelper } from '../../../shared/protocol/protocol';
import type { WaitingOn, Workspace, WorkspaceStatus } from '../../../shared/protocol/workspace';
import { showNotification } from '../app/notify';
import { loadPrefs } from '../app/prefs';

export interface AttentionDeps {
  workspaces(): readonly Workspace[];
  /** Brings a workspace's window or group forward; called when its notification is clicked. */
  open(workspace: Workspace): void;
  /** Asks the helper for a notification's sound; false when it is not connected. */
  send(message: ControlToHelper): boolean;
}

/** The badge's colors, those of the panel's dots in the dark palette. */
const NEEDS_INPUT = '#f26d6d';
const FINISHED = '#6fa3ff';

/** The toolbar badge, and the optional notifications for a workspace that starts waiting or finishes. */
export function installAttention({ workspaces, open, send }: AttentionDeps) {
  let previous: Record<string, WorkspaceStatus> | null = null;
  const find = (id: string) => workspaces().find((ws) => ws.id === id);

  chrome.notifications.onClicked.addListener((notificationId) => {
    const workspace = find(notificationId.replace(/^ws-/, ''));
    chrome.notifications.clear(notificationId);
    if (workspace) open(workspace);
  });

  return {
    /** Shows how many workspaces need the user (red), or when none do, how many finished (blue), and notifies when one starts waiting or finishes, or only when a loop reaches a gate. */
    async announce(statuses: Record<string, WorkspaceStatus>, wantedBy: Record<string, WaitingOn>): Promise<void> {
      const counts = attentionCounts(
        statuses,
        wantedBy,
        workspaces().map((ws) => ws.id),
      );
      // The icon has room for one count, so what Claude is held on comes first.
      const count = counts.needs_input || counts.finished;
      await chrome.action.setBadgeText({ text: count ? String(count) : '' });
      await chrome.action.setBadgeBackgroundColor({ color: counts.needs_input ? NEEDS_INPUT : FINISHED });
      // The first state only sets the baseline, so reopening Chrome with sessions already waiting is quiet.
      const events = previous ? attentionEvents(previous, statuses) : [];
      previous = statuses;
      if (events.length === 0) return;
      const prefs = await loadPrefs();
      if (!prefs.notify && !prefs.notifyGates) return;
      for (const event of events) {
        const workspace = find(event.id);
        const atGate = event.kind === 'needs_input' && wantedBy[event.id]?.type === 'loop_gate';
        if (!workspace || !(prefs.notify || (prefs.notifyGates && atGate))) continue;
        const notice =
          event.kind === 'needs_input'
            ? { ...describeWaiting(workspace.name, wantedBy[event.id]), sound: prefs.soundWaiting }
            : { title: `${workspace.name} finished`, message: 'Claude is idle again.', sound: prefs.soundFinished };
        showNotification(`ws-${event.id}`, notice, send);
      }
    },

    /** Says whether text sent to a workspace's terminal arrived. */
    notifySent(message: Extract<ControlToClient, { type: 'sent' }>): void {
      const name = find(message.id)?.name ?? 'workspace';
      chrome.notifications.create(`sent-${Date.now()}`, {
        type: 'basic',
        iconUrl: 'icons/icon-128.png',
        title: message.ok ? `Sent to ${name}` : `Could not send to ${name}`,
        message: message.message,
      });
    },
  };
}
