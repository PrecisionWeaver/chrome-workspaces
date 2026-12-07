import type { ITheme } from '@xterm/xterm';
import type { ControlToHelper } from '../../../shared/protocol/protocol';
import type { Workspace, WorkspaceStatus } from '../../../shared/protocol/workspace';
import { duplicateName, duplicateRequest, findDuplicate, type PendingDuplicate } from '../../../shared/workspaces/duplicate';
import { type Edge, emptyLayout, focus, type Layout, layoutIds, prune, singleLayout, split } from '../../../shared/workspaces/layout';
import { loadLayout, saveLayout } from './layout-store';
import { createTileView } from './tile-view';

/** How long a copy that was asked for is waited for; one that never appears (the helper refused it) is forgotten. */
const COPY_WAIT_MS = 15_000;

export interface TilingOptions {
  container: HTMLElement;
  /** The edges a pane may be dropped on; the side panel only stacks. */
  edges?: readonly Edge[];
  /** Where the copy of a workspace goes beside it: below in the side panel, to the right in the grid. */
  copyEdge: Edge;
  /** Where this host keeps its layout, or null until that is known (the side panel's key names its window). */
  storageKey(): string | null;
  workspaces(): readonly Workspace[];
  statuses(): Record<string, WorkspaceStatus>;
  send(message: ControlToHelper): boolean;
  /** A pane took focus: this is the workspace to select. */
  onFocus(workspace: Workspace): void;
  /** The layout changed, whether in the view or by an operation here. */
  onChange(): void;
  /** Whether `panes` panes fit; the grid has room for any number. */
  fits?(panes: number): boolean;
  /** `id` was refused a pane because the panes would not fit. */
  onCrowded?(id: string): void;
  /** Shows a layout in the grid window, for a copy asked for from outside any layout. */
  openGrid?(layout: Layout): void;
}

export interface Tiling {
  readonly layout: Layout;
  /** Two or more panes: the layout is being shown rather than a lone terminal. */
  readonly tiled: boolean;
  /** Whether the workspace has a pane in the layout. */
  has(id: string): boolean;
  load(): Promise<void>;
  /** Draws the layout, or with `show` false closes every pane's connection (the layout itself is kept). */
  render(show: boolean): void;
  /** Throws the layout away, e.g. once one pane is left and the workspace is simply shown. */
  reset(): void;
  /** Replaces the layout with one made elsewhere; it is not stored again. */
  replace(layout: Layout): void;
  refreshHeaders(): void;
  /** A workspace was picked from the list or by a shortcut: its pane takes focus, when it has one. */
  select(id: string): void;
  /** Puts `id` in a pane on `edge` of `baseId`'s (or of the focused pane when `baseId` is not in the layout). False when it would not fit. */
  add(baseId: string | null, id: string, edge: Edge): boolean;
  /** Asks the helper for a copy of the workspace, which is added to the layout, or shown in the grid, once it exists. */
  duplicate(source: Workspace, target: PendingDuplicate['target']): void;
  /** The helper's list changed: panes whose workspace is gone close, and a copy that was asked for is placed. */
  workspacesChanged(): void;
  focusTerminal(): void;
  setTheme(theme: ITheme): void;
}

/**
 * The tiled layout of one host, the side panel or the grid page: the layout, where it is kept, and what happens to it
 * when workspaces come and go or one is duplicated. The panes themselves are drawn by a tile view.
 */
export function createTiling(options: TilingOptions): Tiling {
  let layout: Layout = emptyLayout();
  let shown = false;
  // Whether the helper has listed its workspaces yet; before that a stored layout cannot be told from one that went stale.
  let listed = false;
  let pending: { copy: PendingDuplicate; at: number } | null = null;

  const find = (id: string) => options.workspaces().find((ws) => ws.id === id);
  const persist = (): void => {
    const key = options.storageKey();
    if (key) void saveLayout(key, layout);
  };
  /** A change made here: stored, shown if showing, and reported. */
  const changed = (): void => {
    persist();
    if (shown) view.render(layout);
    options.onChange();
  };

  const view = createTileView({
    container: options.container,
    edges: options.edges,
    workspace: (id) => {
      const ws = find(id);
      return ws && { name: ws.name, status: options.statuses()[id] ?? null };
    },
    canAdd: () => options.fits?.(layoutIds(layout).length + 1) ?? true,
    onCrowded: (id) => options.onCrowded?.(id),
    onLayout(next) {
      layout = next;
      persist();
      options.onChange();
    },
    onFocus(id) {
      const ws = find(id);
      if (ws) options.onFocus(ws);
    },
    onDuplicate(id) {
      const ws = find(id);
      if (ws) tiling.duplicate(ws, 'here');
    },
  });

  function dropStale(): void {
    const next = prune(
      layout,
      options.workspaces().map((ws) => ws.id),
    );
    if (next === layout) return;
    layout = next;
    changed();
  }

  const tiling: Tiling = {
    get layout() {
      return layout;
    },
    get tiled() {
      return layoutIds(layout).length >= 2;
    },
    has: (id) => layoutIds(layout).includes(id),
    async load() {
      const key = options.storageKey();
      if (!key) return;
      layout = await loadLayout(key);
      if (listed) dropStale();
      if (shown) view.render(layout);
      options.onChange();
    },
    render(show) {
      shown = show;
      view.render(show ? layout : emptyLayout());
    },
    reset() {
      if (layout.root === null) return;
      layout = emptyLayout();
      changed();
    },
    replace(next) {
      layout = next;
      if (shown) view.render(layout);
      options.onChange();
    },
    refreshHeaders: () => view.refreshHeaders(),
    select(id) {
      const next = focus(layout, id);
      if (next === layout) return;
      layout = next;
      // The host is the one asking, so it is not told of a change it made.
      persist();
      if (shown) view.render(layout);
      view.focusTerminal();
    },
    add(baseId, id, edge) {
      const base = layout.root !== null ? layout : baseId ? singleLayout(baseId) : emptyLayout();
      const open = layoutIds(base);
      if (!open.includes(id) && options.fits && !options.fits(open.length + 1)) {
        options.onCrowded?.(id);
        return false;
      }
      const target = baseId && open.includes(baseId) ? baseId : (base.focused ?? baseId ?? id);
      layout = split(base, target, id, edge);
      changed();
      view.focusTerminal();
      // The new pane has focus, so its workspace is the one selected.
      const added = find(id);
      if (added) options.onFocus(added);
      return true;
    },
    duplicate(source, target) {
      const name = duplicateName(
        source.name,
        options.workspaces().map((ws) => ws.name),
      );
      if (!options.send(duplicateRequest(source, name))) return;
      pending = { copy: { sourceId: source.id, name, target, known: new Set(options.workspaces().map((ws) => ws.id)) }, at: Date.now() };
    },
    workspacesChanged() {
      listed = true;
      dropStale();
      if (!pending) return;
      if (Date.now() - pending.at > COPY_WAIT_MS) {
        pending = null;
        return;
      }
      const copy = findDuplicate(pending.copy, options.workspaces());
      if (!copy) return;
      const { sourceId, target } = pending.copy;
      pending = null;
      if (target === 'here') tiling.add(sourceId, copy.id, options.copyEdge);
      else options.openGrid?.(split(singleLayout(sourceId), sourceId, copy.id, 'right'));
    },
    focusTerminal: () => view.focusTerminal(),
    setTheme: (theme) => view.setTheme(theme),
  };
  return tiling;
}
