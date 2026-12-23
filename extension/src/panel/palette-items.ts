import type { ControlToHelper } from '../../../shared/protocol/protocol';
import type { Workspace } from '../../../shared/protocol/workspace';
import type { ReviewRequest } from '../../../shared/protocol/pull-requests';
import { fuzzyRank } from '../../../shared/lib/fuzzy';
import { findTicketKey, ticketUrl } from '../../../shared/lib/jira';
import { CONDUCTOR_BRIEF, CONDUCTOR_NAME } from '../../../shared/workspaces/conductor';
import { loopOutline, wantsTicket } from '../../../shared/workspaces/loops';
import { commandText, fillPrompt } from '../../../shared/workspaces/prompts';
import { statusLabel } from '../../../shared/workspaces/attention';
import type { ActivitySection } from '../activity/activity-section';
import type { CreateView } from '../create/create-view';
import type { SettingsView } from '../settings/settings-view';
import type { LoopsView } from '../loops/loops-view';
import type { GitView } from '../source-control/git-view';
import type { ToolView } from '../terminal/tool-view';
import { $ } from '../ui/dom';
import { homePath } from '../ui/format';
import type { PaletteItem } from '../ui/palette';
import type { WorkspaceList } from '../workspace-list/workspace-list';
import type { NotificationsToggle } from './notifications-toggle';
import type { PanelState } from './state';

export interface PaletteItemsOptions {
  state: Pick<
    PanelState,
    'workspaces' | 'statuses' | 'waiting' | 'history' | 'prompts' | 'commands' | 'loops' | 'loopRuns' | 'reviews' | 'jiraBase' | 'current'
  >;
  send: (message: ControlToHelper) => void;
  creator: Pick<CreateView, 'show' | 'startLoop'>;
  tools: Pick<ToolView, 'show'>;
  activity: Pick<ActivitySection, 'expand'>;
  settings: Pick<SettingsView, 'show'>;
  notifications: NotificationsToggle;
  loopsView: Pick<LoopsView, 'show'>;
  git: Pick<GitView, 'refresh'>;
  workspaceList: Pick<WorkspaceList, 'restore'>;
  openWorkspace: (workspace: Workspace) => void;
  /** Makes a copy of the workspace and shows it beside the original. */
  duplicate: (workspace: Workspace) => void;
  /** Shows the layout, or the workspace in view, in the grid window. */
  openGrid: () => void;
  /** Opens a login shell in the workspace's directory, beside its claude. */
  openShell: (workspace: Workspace) => void;
  startReview: (review: ReviewRequest) => void;
}

/** Everything the command palette offers: actions, then each workspace, saved prompt, slash command, ticket, archived workspace and review request. */
export function createPaletteItems({
  state,
  send,
  creator,
  tools,
  activity,
  settings,
  notifications,
  loopsView,
  git,
  workspaceList,
  openWorkspace,
  duplicate,
  openGrid,
  openShell,
  startReview,
}: PaletteItemsOptions) {
  return function paletteItems(): PaletteItem[] {
    // The notes are read when asked for, so the answer brings an edit to them into the next open.
    send({ type: 'listPrompts' });
    send({ type: 'listLoops' });
    const shown = state.current();
    // Asked again on every open, as the prompts are, so a plugin installed or updated since shows on the next.
    if (shown) send({ type: 'listCommands', id: shown.id });
    const items: PaletteItem[] = [
      { kind: 'Action', label: 'New workspace', hint: 'Start a workspace', run: () => creator.show() },
      { kind: 'Action', label: 'Terminal', hint: 'A plain shell, not tied to a workspace', run: () => tools.show('shell') },
      // Once it exists it is listed with the other workspaces.
      ...(state.workspaces.some((ws) => ws.name === CONDUCTOR_NAME)
        ? []
        : [
            {
              kind: 'Action',
              label: 'Start conductor',
              hint: 'A workspace that directs the others, reachable from the Claude mobile app',
              run: () => send({ type: 'create', name: CONDUCTOR_NAME, windowId: null, prompt: CONDUCTOR_BRIEF, remote: true }),
            },
          ]),
      ...(shown
        ? [
            {
              kind: 'Action',
              label: `Shell in ${shown.name}`,
              hint: 'A login shell in its directory, beside claude',
              run: () => openShell(shown),
            },
          ]
        : []),
      ...(shown
        ? [
            {
              kind: 'Action',
              label: `Duplicate ${shown.name}`,
              hint: 'A new workspace with the same setup, beside it',
              run: () => duplicate(shown),
            },
          ]
        : []),
      { kind: 'Action', label: 'Open in grid window', hint: 'Workspaces side by side, in a window of their own', run: openGrid },
      { kind: 'Action', label: 'System monitor', hint: 'btop, in the panel', run: () => tools.show('monitor') },
      { kind: 'Action', label: 'Expand activity', hint: "What this workspace's claude is doing, as a timeline", run: () => activity.expand() },
      { kind: 'Action', label: 'Open settings', hint: 'Helper, sessions, housekeeping', run: () => settings.show() },
      notifications.on
        ? { kind: 'Action', label: 'Turn notifications off', hint: 'Every kind, keeping your choices', run: () => notifications.toggle() }
        : { kind: 'Action', label: 'Turn notifications on', hint: 'The kinds chosen in Settings', run: () => notifications.toggle() },
      { kind: 'Action', label: 'Loops', hint: 'Make, change, delete and run loops, and set up a Teams watcher', run: () => loopsView.show() },
      { kind: 'Action', label: 'Refresh review requests', run: () => send({ type: 'refreshReviews' }) },
      { kind: 'Action', label: 'Refresh source control', run: () => git.refresh() },
      {
        kind: 'Action',
        label: document.body.classList.contains('collapsed') ? 'Expand the list' : 'Collapse the list',
        run: () => $<HTMLButtonElement>('collapse').click(),
      },
    ];
    for (const ws of state.workspaces) {
      const status = statusLabel(state.statuses[ws.id], state.waiting[ws.id]);
      items.push({
        kind: 'Workspace',
        label: ws.name,
        hint: [ws.id === shown?.id ? 'current' : '', status === 'idle' ? '' : status, homePath(ws.cwd)].filter(Boolean).join(' · '),
        run: () => openWorkspace(ws),
      });
    }
    if (shown) {
      const running = state.loopRuns[shown.id];
      if (running) {
        if (running.state === 'paused')
          items.push({
            kind: 'Loop',
            label: `Resume loop: ${running.loop}`,
            hint: `Carries on from step ${running.sent + 1} in ${shown.name}`,
            run: () => send({ type: 'resumeLoop', id: shown.id }),
          });
        items.push({
          kind: 'Loop',
          label: `Stop loop: ${running.loop}`,
          hint: `Sends no more steps to ${shown.name}; what claude is doing carries on`,
          run: () => send({ type: 'stopLoop', id: shown.id }),
        });
      } else {
        // Unlike a prompt, a loop's steps are sent for you, one after each answer, up to its first gate.
        for (const loop of state.loops) {
          items.push({
            kind: 'Loop',
            label: `Run loop: ${loop.name}`,
            hint: `${loopOutline(loop)} · in ${shown.name}`,
            run: () => send({ type: 'startLoop', id: shown.id, name: loop.name }),
          });
        }
      }
    }
    // Pasted, not submitted, so it can be added to before Enter; closing the palette has put focus back in the terminal.
    if (shown) {
      for (const prompt of state.prompts) {
        items.push({
          kind: 'Prompt',
          label: prompt.text,
          hint: `${prompt.section} · insert into ${shown.name}`,
          run: () => send({ type: 'sendText', id: shown.id, text: fillPrompt(prompt.text, { prUrl: shown.pr, ticket: shown.ticket }) }),
        });
      }
      for (const command of state.commands[shown.id] ?? []) {
        items.push({
          kind: command.kind === 'command' ? 'Command' : 'Skill',
          label: `/${command.name}`,
          hint: command.description || command.argumentHint,
          run: () => send({ type: 'sendText', id: shown.id, text: commandText(command.name, command.argumentHint, { prUrl: shown.pr, ticket: shown.ticket }) }),
        });
      }
    }
    for (const ws of state.workspaces) {
      const url = ticketUrl(state.jiraBase, ws.ticket);
      if (url) items.push({ kind: 'Ticket', label: `${ws.ticket} · ${ws.name}`, hint: 'Open in Jira', run: () => void chrome.tabs.create({ url }) });
    }
    for (const entry of state.history) {
      items.push({
        kind: 'Restore',
        label: entry.name,
        hint: `closed ${new Date(entry.closedAt).toLocaleDateString()}${entry.resumeId ? ' · resumes its conversation' : ''}`,
        run: () => workspaceList.restore(entry),
      });
    }
    for (const review of state.reviews.items) {
      const existing = state.workspaces.find((ws) => ws.pr === review.url);
      items.push({
        kind: existing ? 'Review · has workspace' : 'Review',
        label: `${review.repo.split('/')[1] ?? review.repo}#${review.number} ${review.title}`,
        hint: review.author,
        run: () => (existing ? openWorkspace(existing) : startReview(review)),
      });
    }
    return items;
  };
}

/**
 * What ⌘K makes of a ticket key typed into it: each loop for a ticket (its steps use `PROJ-XXX`), started in a new
 * workspace named for the key, so `quest PROJ-123` is two keys from a running quest. The other words pick the loop.
 */
export function ticketLoopItems(state: Pick<PanelState, 'loops'>, creator: Pick<CreateView, 'startLoop'>, query: string): PaletteItem[] {
  const ticket = findTicketKey(query);
  if (!ticket) return [];
  const loops = state.loops.filter(wantsTicket);
  const rest = query.replace(new RegExp(`(^|[^\\w./-])${ticket}(?![\\w-])`, 'i'), ' ').trim();
  const picked = rest ? fuzzyRank(rest, loops, (loop) => loop.name).map((r) => r.item) : loops;
  return picked.map((loop) => ({
    // What it makes is the kind, and the label has no hint beside it, so at the side panel's width the loop's name still fits.
    kind: 'New workspace',
    label: `${ticket} · ${loop.name}`,
    run: () => void creator.startLoop(ticket, loop.name),
  }));
}
