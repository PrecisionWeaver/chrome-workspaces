import { type AttentionEvent, attentionCounts, attentionEvents, describeWaiting, type SessionNotice } from '../../../shared/workspaces/attention';
import { type ReviewEvent, reviewEvents, type SeenReviews } from '../../../shared/workspaces/review-events';
import type { ReviewsState } from '../../../shared/protocol/pull-requests';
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

/** A pull request's notification is named by its kind and link, so a click still finds it after the worker has restarted. */
const PR_NOTICE = /^pr-[a-z]+-(https:\/\/.+)$/;

/** A workspace's notifications are named by its id: `ws-` for a change of status, and the kind for what it reports besides, so one does not replace the other. */
const WORKSPACE_NOTICE = /^(ws|loopFinished|compacted)-/;

function describeWorkspace({ kind }: AttentionEvent, name: string, waiting: WaitingOn | undefined): { title: string; message: string } {
  if (kind === 'finished') return { title: `${name} finished`, message: 'Claude is idle again.' };
  if (kind === 'reminder') return { title: `${name} is still waiting for you`, message: 'Claude finished a minute ago.' };
  const { title, message } = describeWaiting(name, waiting);
  return { title, message };
}

function describeReview({ kind, item }: ReviewEvent): { title: string; message: string } {
  const pr = `${item.repo.split('/').at(-1)}#${item.number}`;
  if (kind === 'checks') return { title: `Checks failed on ${pr}`, message: item.title };
  if (kind === 'mergeable') return { title: `${pr} can merge`, message: item.title };
  return { title: `${item.author} wants your review on ${pr}`, message: item.title };
}

async function openPr(url: string): Promise<void> {
  const tab = await chrome.tabs.create({ url });
  await chrome.windows.update(tab.windowId, { focused: true });
}

/** The toolbar badge, and the optional notifications: for a workspace that starts waiting or finishes, and for pull requests. */
export function installAttention({ workspaces, open, send }: AttentionDeps) {
  let previous: { statuses: Record<string, WorkspaceStatus>; waiting: Record<string, WaitingOn> } | null = null;
  let seen: SeenReviews | null = null;
  const find = (id: string) => workspaces().find((ws) => ws.id === id);

  chrome.notifications.onClicked.addListener((notificationId) => {
    chrome.notifications.clear(notificationId);
    const url = PR_NOTICE.exec(notificationId)?.[1];
    if (url) {
      void openPr(url);
      return;
    }
    const workspace = find(notificationId.replace(WORKSPACE_NOTICE, ''));
    if (workspace) open(workspace);
  });

  /** Notifies of something a workspace reports that is no change of status, if that kind is on. */
  async function report(kind: SessionNotice, id: string, describe: (name: string) => { title: string; message: string }): Promise<void> {
    const workspace = find(id);
    if (!workspace) return;
    const { notices, notificationsOn } = await loadPrefs();
    const { on, sound } = notices[kind];
    if (notificationsOn && on) showNotification(`${kind}-${id}`, { ...describe(workspace.name), sound }, send);
  }

  return {
    /** Shows how many workspaces need the user (red), or when none do, how many finished (blue), and notifies of what changed, for the kinds that are on. */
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
      const events = previous ? attentionEvents(previous.statuses, statuses, wantedBy, previous.waiting) : [];
      previous = { statuses, waiting: wantedBy };
      if (events.length === 0) return;
      const { notices, notificationsOn } = await loadPrefs();
      if (!notificationsOn) return;
      for (const event of events) {
        const workspace = find(event.id);
        const { on, sound } = notices[event.kind];
        if (workspace && on) showNotification(`ws-${event.id}`, { ...describeWorkspace(event, workspace.name, wantedBy[event.id]), sound }, send);
      }
    },

    /** Notifies of a review asked of you, and of checks that failed or a merge that opened up on your own pull requests, for the kinds that are on. */
    async announceReviews(reviews: ReviewsState): Promise<void> {
      const changed = reviewEvents(seen, reviews);
      seen = changed.seen;
      if (changed.events.length === 0) return;
      const { notices, notificationsOn } = await loadPrefs();
      if (!notificationsOn) return;
      for (const event of changed.events) {
        const { on, sound } = notices[event.kind];
        if (on) showNotification(`pr-${event.kind}-${event.item.url}`, { ...describeReview(event), sound }, send);
      }
    },

    /** Notifies that a workspace's loop had its last step answered. */
    notifyLoopFinished(message: Extract<ControlToClient, { type: 'loopFinished' }>): Promise<void> {
      return report('loopFinished', message.id, (name) => ({ title: `${name} finished ${message.loop}`, message: 'The loop ran all of its steps.' }));
    },

    /** Notifies that a workspace's claude compacted its conversation by itself. */
    notifyCompacted(message: Extract<ControlToClient, { type: 'compacted' }>): Promise<void> {
      return report('compacted', message.id, (name) => ({
        title: `${name} compacted its conversation`,
        message: 'Earlier messages were summarised to make room.',
      }));
    },

    /** Says whether text sent to a workspace's terminal arrived; with notifications off, only that it did not, which nothing else would say. */
    async notifySent(message: Extract<ControlToClient, { type: 'sent' }>): Promise<void> {
      const { notificationsOn } = await loadPrefs();
      if (!notificationsOn && message.ok) return;
      const name = find(message.id)?.name ?? 'workspace';
      chrome.notifications.create(`sent-${Date.now()}`, {
        type: 'basic',
        iconUrl: 'icons/icon-128.png',
        title: message.ok ? `Sent to ${name}` : `Could not send to ${name}`,
        message: message.message,
        silent: !notificationsOn,
      });
    },
  };
}
