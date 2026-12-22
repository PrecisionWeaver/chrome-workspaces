import type { ITheme } from '@xterm/xterm';
import { type ControlToHelper, shellOwner, workspaceShellSession } from '../../../shared/protocol/protocol';
import type { Workspace } from '../../../shared/protocol/workspace';
import type { ShownStatus } from '../../../shared/workspaces/attention';
import { duplicateName, duplicateRequest, findDuplicate, type PendingDuplicate } from '../../../shared/workspaces/duplicate';
import { close, type Edge, emptyLayout, focus, hasPane, type Layout, layoutIds, prune, singleLayout, split } from '../../../shared/workspaces/layout';
import { loadLayouts, saveLayouts } from './layout-store';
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
  /**
   * For a host tied to a Chrome window: the workspaces in that window, stored with its layouts, and the layouts that belong
   * here because the window they were made in is gone and their workspaces have come to this one.
   */
  home?: { ids(): string[]; claim(): Promise<Layout[]> };
  workspaces(): readonly Workspace[];
  /** What each workspace's dot shows (`shownStatuses`). */
  statuses(): Record<string, ShownStatus>;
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
  /** The layout in view: the group of panes that has focus. */
  readonly layout: Layout;
  /** Every group of panes, the one in view among them. */
  readonly layouts: readonly Layout[];
  /** Two or more panes: the layout is being shown rather than a lone terminal. */
  readonly tiled: boolean;
  /** Whether the workspace has a pane in the layout in view. */
  has(id: string): boolean;
  /** The group of panes the workspace is in, if any. */
  groupOf(id: string): Layout | null;
  /** Brings the group the workspace is in into view, without moving focus. */
  activate(id: string): void;
  load(): Promise<void>;
  /** Draws the layout, or with `show` false closes every pane's connection (the layout itself is kept). */
  render(show: boolean): void;
  /** Throws the layout in view away, e.g. once one pane is left and the workspace is simply shown. */
  reset(): void;
  /** Replaces the layouts with ones made elsewhere; they are not stored again. */
  replace(layouts: readonly Layout[]): void;
  refreshHeaders(): void;
  /** The helper replaced the workspace's session; the pane showing it attaches to the new one. */
  reattach(id: string): void;
  /** A workspace was picked from the list or by a shortcut: its pane takes focus, when it has one. */
  select(id: string): void;
  /**
   * Puts `id` in a pane on `edge` of `baseId`'s, in the group `baseId` is in. A `baseId` that is in no group starts a
   * group of its own with `id`, leaving the others as they are; with no `baseId` the focused pane of the layout in view is
   * the base. False when it would not fit.
   */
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
  // Each group of tiled workspaces is a layout of its own, and the one in view is `active`. A workspace is in one pane at most.
  let layouts: Layout[] = [];
  let active = 0;
  let shown = false;
  // Whether the helper has listed its workspaces yet; before that a stored layout cannot be told from one that went stale.
  let listed = false;
  // Whether what is stored has been read; claimed layouts are added to it, so they wait for it.
  let loaded = false;
  // The workspaces in the window when layouts were last claimed; only a change in them can bring one here.
  let claimedFor = '';
  let pending: { copy: PendingDuplicate; at: number } | null = null;

  // A pane is a workspace's claude, or its shell (`shell-<id>`), which belongs to the same workspace.
  const find = (id: string) => {
    const owner = shellOwner(id) ?? id;
    return options.workspaces().find((ws) => ws.id === owner);
  };
  const current = (): Layout => layouts[active] ?? emptyLayout();
  const persist = (): void => {
    const key = options.storageKey();
    if (key) void saveLayouts(key, layouts, options.home?.ids());
  };
  /** A change made here: stored, shown if showing, and reported. */
  const changed = (): void => {
    persist();
    if (shown) view.render(current());
    options.onChange();
  };
  /** Keeps the groups worth keeping: the one in view while it has a pane (the host decides what one pane means), the rest with two or more. */
  function settle(groups: { layout: Layout; mine: boolean }[]): void {
    const kept = groups.filter(({ layout, mine }) => (mine ? layout.root !== null : layoutIds(layout).length >= 2));
    layouts = kept.map(({ layout }) => layout);
    active = Math.max(
      0,
      kept.findIndex(({ mine }) => mine),
    );
  }
  /** Makes `next` the layout in view, taking its workspaces out of the other groups. */
  function commit(next: Layout): void {
    const taken = new Set(layoutIds(next));
    const groups = layouts.map((layout, i) =>
      i === active
        ? { layout: next, mine: true }
        : {
            layout: layoutIds(layout)
              .filter((id) => taken.has(id))
              .reduce(close, layout),
            mine: false,
          },
    );
    if (!groups.some(({ mine }) => mine)) groups.push({ layout: next, mine: true });
    settle(groups);
  }

  const view = createTileView({
    container: options.container,
    edges: options.edges,
    workspace: (id) => {
      const ws = find(id);
      if (!ws) return undefined;
      return shellOwner(id) === null ? { name: ws.name, status: options.statuses()[id] ?? null } : { name: `Terminal · ${ws.name}`, status: null, shell: true };
    },
    canAdd: () => options.fits?.(layoutIds(current()).length + 1) ?? true,
    onCrowded: (id) => options.onCrowded?.(id),
    onLayout(next) {
      commit(next);
      persist();
      options.onChange();
    },
    onFocus(id) {
      const ws = find(id);
      if (ws) options.onFocus(ws);
    },
    onDuplicate(id) {
      const ws = find(id);
      if (ws && shellOwner(id) === null) tiling.duplicate(ws, 'here');
    },
    // Closing a shell's pane ends the shell, as closing a terminal tab would; a workspace's pane leaves claude running.
    onClose(id) {
      const owner = shellOwner(id);
      if (owner !== null) options.send({ type: 'admin', request: { action: 'endShell', id: owner } });
    },
  });

  function dropStale(): void {
    const live = options.workspaces().flatMap((ws) => [ws.id, workspaceShellSession(ws.id)]);
    const pruned = layouts.map((layout) => prune(layout, live));
    if (pruned.every((layout, i) => layout === layouts[i])) return;
    settle(pruned.map((layout, i) => ({ layout, mine: i === active })));
    changed();
  }

  /** Adds the layouts that followed their workspaces to this window, less any pane that is open here already. */
  async function claim(): Promise<void> {
    if (!options.home || !loaded || !listed) return;
    const here = options.home.ids().sort().join(' ');
    if (here === claimedFor) return;
    claimedFor = here;
    if (here === '') return;
    const found = await options.home.claim();
    const before = layouts.length;
    for (const layout of found) {
      const rest = layoutIds(layout)
        .filter((id) => layouts.some((group) => hasPane(group, id)))
        .reduce(close, layout);
      if (layoutIds(rest).length >= 2) layouts = [...layouts, rest];
    }
    if (layouts.length !== before) changed();
  }

  const tiling: Tiling = {
    get layout() {
      return current();
    },
    get layouts() {
      return layouts;
    },
    get tiled() {
      return layoutIds(current()).length >= 2;
    },
    has: (id) => hasPane(current(), id),
    groupOf: (id) => layouts.find((group) => hasPane(group, id)) ?? null,
    activate(id) {
      const at = layouts.findIndex((group) => hasPane(group, id));
      if (at !== -1) active = at;
    },
    async load() {
      const key = options.storageKey();
      if (!key) return;
      layouts = await loadLayouts(key);
      active = 0;
      loaded = true;
      if (listed) dropStale();
      if (shown) view.render(current());
      options.onChange();
      await claim();
    },
    render(show) {
      shown = show;
      view.render(show ? current() : emptyLayout());
    },
    reset() {
      if (active >= layouts.length) return;
      layouts = layouts.filter((_, i) => i !== active);
      active = Math.min(active, Math.max(0, layouts.length - 1));
      changed();
    },
    replace(next) {
      layouts = [...next];
      active = Math.min(active, Math.max(0, layouts.length - 1));
      if (shown) view.render(current());
      options.onChange();
    },
    refreshHeaders: () => view.refreshHeaders(),
    reattach: (id) => view.reattach(id),
    select(id) {
      const at = layouts.findIndex((group) => hasPane(group, id));
      if (at === -1) return;
      const switched = at !== active;
      active = at;
      const next = focus(layouts[at], id);
      if (next === layouts[at] && !switched) return;
      layouts = layouts.map((group, i) => (i === at ? next : group));
      // The host is the one asking, so it is not told of a change it made.
      persist();
      if (shown) view.render(current());
      view.focusTerminal();
    },
    add(baseId, id, edge) {
      const home = baseId === null ? -1 : layouts.findIndex((group) => hasPane(group, baseId));
      // A base that is in no group is not added to whichever one is in view: it starts a group of its own.
      const base = home !== -1 ? layouts[home] : baseId ? singleLayout(baseId) : current();
      const open = layoutIds(base);
      if (!open.includes(id) && options.fits && !options.fits(open.length + 1)) {
        options.onCrowded?.(id);
        return false;
      }
      const target = baseId && open.includes(baseId) ? baseId : (base.focused ?? baseId ?? id);
      active = home !== -1 ? home : baseId ? layouts.length : active;
      commit(split(base, target, id, edge));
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
      void claim();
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
