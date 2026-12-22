import { type ControlToHelper, shellOwner, workspaceShellSession } from '../../../shared/protocol/protocol';
import type { Workspace } from '../../../shared/protocol/workspace';
import { shownStatuses } from '../../../shared/workspaces/attention';
import { type Edge, edgeAt, singleLayout, split } from '../../../shared/workspaces/layout';
import { select } from '../background/selection';
import { switchTo } from '../background/windows';
import { openGrid } from '../grid/grid-window';
import { WORKSPACE_DRAG } from '../tiling/drag-types';
import { claimLayouts, windowLayoutKey } from '../tiling/layout-store';
import { createTiling, type Tiling } from '../tiling/tiling';
import type { PanelState } from './state';

/** The least height or width a pane gets in the panel; past both, another pane would open in the grid window instead. */
export const MIN_PANE_HEIGHT = 140;
export const MIN_PANE_WIDTH = 240;

export interface PanelTilingOptions {
  /** Where the panes are drawn. */
  container: HTMLElement;
  /** The panel's main column, whose height decides how many panes fit. */
  main: HTMLElement;
  state: Pick<PanelState, 'windowId' | 'workspaces' | 'statuses' | 'waiting' | 'current'>;
  send(message: ControlToHelper): boolean;
  notice(text: string): void;
  /** Redraws the panel. */
  render(): void;
  /** Shows the workspace's shell on its own, once its claude's pane has closed and left the shell the only pane. */
  showShellAlone(ws: Workspace): void;
}

export interface PanelTiling {
  tiling: Tiling;
  /** Makes a copy of the workspace, in a pane beside it (the grid window only when the panel has no room). */
  duplicateWorkspace(ws: Workspace): void;
  /** Shows the workspace in a pane on `edge` of the one in view (below it by default). */
  showBeside(ws: Workspace, edge?: Edge): void;
  /**
   * Opens a login shell in the workspace's directory, in a pane below its claude. False for a workspace in another
   * window, whose panes this panel does not show.
   */
  showShell(ws: Workspace): boolean;
  /** Shows the panes, or the workspace in view, in the grid window. */
  openInGrid(): void;
}

/**
 * The side panel's tiled workspaces: panes stacked in the panel, a pane's focus selecting its workspace, and the
 * grid window for when the panel has no room. The panel's single terminal is shown while fewer than two panes are open.
 */
export function createPanelTiling({ container, main, state, send, notice, render, showShellAlone }: PanelTilingOptions): PanelTiling {
  const tiling: Tiling = createTiling({
    container,
    copyEdge: 'bottom',
    storageKey: () => (state.windowId === undefined ? null : windowLayoutKey(state.windowId)),
    home: {
      ids: () => state.workspaces.flatMap((ws) => (ws.windowId === state.windowId ? [ws.id] : [])),
      claim: async () => (state.windowId === undefined ? [] : claimLayouts(state.windowId, state.workspaces)),
    },
    workspaces: () => state.workspaces,
    statuses: () => shownStatuses(state.statuses, state.waiting),
    send,
    // A pane took focus, so its workspace is the one selected: the list, ⌘I and the tab group follow.
    onFocus(ws) {
      // A workspace in another window is focused in the layout only; selecting it would bring that window forward.
      if (ws.windowId !== state.windowId) return;
      void select(ws);
      void switchTo(ws, send, state.workspaces);
    },
    onChange() {
      const { layout } = tiling;
      // One pane left is no layout: that workspace is shown on its own again.
      if (layout.root !== null && !tiling.tiled) {
        const focused = layout.focused ?? '';
        const last = state.workspaces.find((ws) => ws.id === (shellOwner(focused) ?? focused));
        tiling.reset();
        if (last) void select(last);
        // The single terminal shows claude, so a shell left on its own is shown full height rather than hidden.
        if (last && shellOwner(focused) !== null) showShellAlone(last);
        return;
      }
      render();
    },
    // Panes stack or sit side by side, so there is room while the panel is tall enough or wide enough for each.
    fits: (panes) => main.clientHeight / panes >= MIN_PANE_HEIGHT || main.clientWidth / panes >= MIN_PANE_WIDTH,
    onCrowded(id) {
      notice('No room for another pane in the panel, so the panes opened in the grid window.');
      const current = state.current();
      const base = (current && tiling.groupOf(current.id)) ?? singleLayout(current?.id ?? id);
      void openGrid(split(base, base.focused ?? id, id, 'right'));
    },
    openGrid: (layout) => void openGrid(layout),
  });

  return {
    tiling,
    duplicateWorkspace: (ws) => tiling.duplicate(ws, 'here'),
    showBeside(ws, edge = 'bottom') {
      const current = state.current();
      if (current && current.id !== ws.id) tiling.add(current.id, ws.id, edge);
    },
    showShell(ws) {
      if (ws.windowId !== state.windowId) return false;
      tiling.add(ws.id, workspaceShellSession(ws.id), 'bottom');
      return true;
    },
    openInGrid() {
      const current = state.current();
      void openGrid(tiling.tiled ? tiling.layout : current ? singleLayout(current.id) : undefined);
    },
  };
}

/**
 * Lets a workspace row from the list be dropped on `target` (the single terminal), which then shows it beside the one in
 * view, on the edge the drop was nearest. While one is over it, `data-drop-edge` says which, and the styles shade that half.
 */
export function attachWorkspaceDrop(target: HTMLElement, workspaces: () => readonly Workspace[], onDrop: (ws: Workspace, edge: Edge) => void): void {
  const edgeOf = (event: MouseEvent): Edge => {
    const rect = target.getBoundingClientRect();
    return edgeAt(event.clientX - rect.left, event.clientY - rect.top, rect.width, rect.height);
  };
  target.addEventListener('dragover', (event) => {
    if (!event.dataTransfer?.types.includes(WORKSPACE_DRAG)) return;
    event.preventDefault();
    target.dataset.dropEdge = edgeOf(event);
  });
  target.addEventListener('dragleave', (event) => {
    if (!target.contains(event.relatedTarget as Node | null)) delete target.dataset.dropEdge;
  });
  target.addEventListener('drop', (event) => {
    delete target.dataset.dropEdge;
    const id = event.dataTransfer?.getData(WORKSPACE_DRAG);
    const dropped = workspaces().find((ws) => ws.id === id);
    if (!dropped) return;
    event.preventDefault();
    onDrop(dropped, edgeOf(event));
  });
}
