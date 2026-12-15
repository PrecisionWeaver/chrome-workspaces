import type { HistoryEntry, Prompt, SlashCommand, WaitingOn, Workspace, WorkspaceStatus } from '../../../shared/protocol/workspace';
import type { ReviewsState } from '../../../shared/protocol/pull-requests';
import type { Loop, LoopRun } from '../../../shared/workspaces/loops';
import { select, shownIn, type Selection } from '../background/selection';
import { showOnly } from '../background/windows';

/** What the panel knows from the helper and from Chrome. Views read it through this object, so there is one copy. */
export interface PanelState {
  /** The window this panel is in, once Chrome has said which. */
  windowId: number | undefined;
  workspaces: Workspace[];
  statuses: Record<string, WorkspaceStatus>;
  waiting: Record<string, WaitingOn>;
  reviews: ReviewsState;
  history: HistoryEntry[];
  /** The saved prompts from the prompts notes, which the palette offers to paste into the workspace in view. */
  prompts: Prompt[];
  /** The slash commands and skills claude offers in each workspace's directory, by workspace id, for the palette. */
  commands: Record<string, SlashCommand[]>;
  /** The loops in the loops file, which the palette offers to run in the workspace in view. */
  loops: Loop[];
  /** The loops running, by workspace id. */
  loopRuns: Record<string, LoopRun>;
  /** Whether a workspace that picks no Code Mode starts in it, from the helper's state. */
  codeModeDefault: boolean;
  /** The Jira site from the config, learned from the system snapshot; null hides every ticket link. */
  jiraBase: string | null;
  /** Which workspace this window shows when it holds several; chosen from the list, or by the tab being worked in. */
  selection: Selection;
  /** The workspace this window shows, if it has one. */
  current(): Workspace | undefined;
  /** A workspace that has just joined this window, by being created or paired here, is the one to show. */
  selectJoiners(next: readonly Workspace[]): void;
  /** When the workspace in view goes (archived), its parent is the one to show, if it is in this window. */
  returnToParent(next: readonly Workspace[]): void;
  /** Working in a tab that belongs to a workspace's group switches to that workspace. */
  followActiveTab(): Promise<void>;
}

export function createPanelState(): PanelState {
  // Where each workspace was in the previous state, to notice one arriving in this window.
  let previousWindows: Map<string, number | null> | null = null;

  const state: PanelState = {
    windowId: undefined,
    workspaces: [],
    statuses: {},
    waiting: {},
    reviews: { items: [], error: null, fetchedAt: null, refreshing: false },
    history: [],
    prompts: [],
    commands: {},
    loops: [],
    loopRuns: {},
    codeModeDefault: false,
    jiraBase: null,
    selection: {},
    current() {
      return shownIn(state.windowId, state.workspaces, state.selection);
    },
    selectJoiners(next) {
      const { windowId } = state;
      if (previousWindows && windowId !== undefined) {
        const joined = next.find((ws) => ws.windowId === windowId && previousWindows!.get(ws.id) !== windowId);
        if (joined) void select(joined);
      }
      previousWindows = new Map(next.map((ws) => [ws.id, ws.windowId]));
    },
    returnToParent(next) {
      const shown = state.current();
      if (!shown?.parent || next.some((ws) => ws.id === shown.id)) return;
      const parent = next.find((ws) => ws.id === shown.parent && ws.windowId === state.windowId);
      if (!parent) return;
      // Set here as well as stored, so this redraw shows the parent rather than the window's first workspace.
      state.selection = { ...state.selection, [String(state.windowId)]: parent.id };
      void select(parent);
      void showOnly(state.windowId!, parent.groupId);
    },
    async followActiveTab() {
      const { windowId } = state;
      if (windowId === undefined) return;
      const [tab] = await chrome.tabs.query({ active: true, windowId });
      const owner = state.workspaces.find((ws) => ws.windowId === windowId && ws.groupId !== null && ws.groupId === tab?.groupId);
      if (!owner || owner.id === state.current()?.id) return;
      void select(owner);
      void showOnly(owner.windowId!, owner.groupId);
    },
  };
  return state;
}
