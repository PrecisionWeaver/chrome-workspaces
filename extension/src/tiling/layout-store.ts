import { shellOwner, workspaceShellSession } from '../../../shared/protocol/protocol';
import type { Workspace } from '../../../shared/protocol/workspace';
import { type Layout, layoutIds, parseLayout, prune } from '../../../shared/workspaces/layout';

// Layouts are kept in `chrome.storage.local`, since `chrome.storage.session` is wiped by an extension reload or update as
// well as by a browser restart. A restart also gives every window a new id, so a side panel's layouts are stored with the
// workspaces that were in its window, and follow those workspaces to the window they are next in (`claimLayouts`).

/** Where the grid page's layout is kept. */
export const GRID_LAYOUT_KEY = 'layout:grid';

const WINDOW_PREFIX = 'layout:window:';

/** Where a window's side panel keeps its layout. */
export const windowLayoutKey = (windowId: number): string => `${WINDOW_PREFIX}${windowId}`;

/** What a side panel stores: its layouts, and the workspaces that were in its window, which say where the layouts belong. */
interface WindowLayouts {
  layouts: readonly Layout[];
  home: readonly string[];
}

const isWindowLayouts = (value: unknown): value is { layouts: unknown; home: unknown } =>
  typeof value === 'object' && value !== null && 'layouts' in value && 'home' in value;

/**
 * The layouts read back from storage: a list of them (a window keeps one per group of tiled workspaces), alone or with
 * the window's workspaces, or a lone layout, which is what the side panel hands the grid page. What is not a layout, and a
 * layout with no panes, is left out.
 */
export function parseLayouts(value: unknown): Layout[] {
  const list = isWindowLayouts(value) ? value.layouts : value;
  const parsed = (Array.isArray(list) ? list : [list]).map(parseLayout);
  return parsed.filter((layout): layout is Layout => layout !== null && layout.root !== null);
}

/** The layouts stored under `key`, none when there are none or what is stored is not a layout. */
export async function loadLayouts(key: string): Promise<Layout[]> {
  const stored = await chrome.storage.local.get(key);
  return parseLayouts(stored[key]);
}

export async function saveLayout(key: string, layout: Layout): Promise<void> {
  await chrome.storage.local.set({ [key]: layout });
}

/** Stores the layouts; a side panel gives `home`, the workspaces in its window, and leaves nothing behind when it has no layouts. */
export async function saveLayouts(key: string, layouts: readonly Layout[], home?: readonly string[]): Promise<void> {
  if (home && layouts.length === 0) await chrome.storage.local.remove(key);
  else await chrome.storage.local.set({ [key]: home ? ({ layouts, home } satisfies WindowLayouts) : layouts });
}

/**
 * Takes the layouts whose own window is gone (Chrome restarted, or the window was closed or merged into another) and whose
 * workspaces are now in `windowId`. They leave storage, so the caller stores them as its own. A layout that has fewer than
 * two workspaces left to show is dropped. Every open panel does this as workspaces find their windows, so it holds a lock.
 */
export function claimLayouts(windowId: number, workspaces: readonly Workspace[]): Promise<Layout[]> {
  return navigator.locks.request('claim-layouts', async () => {
    const [stored, windows] = await Promise.all([chrome.storage.local.get(), chrome.windows.getAll()]);
    const open = new Set(windows.map((win) => win.id));
    const live = workspaces.flatMap((ws) => [ws.id, workspaceShellSession(ws.id)]);
    const here = new Set(workspaces.flatMap((ws) => (ws.windowId === windowId ? [ws.id] : [])));
    const claimed: Layout[] = [];
    for (const [key, value] of Object.entries(stored)) {
      if (!key.startsWith(WINDOW_PREFIX) || open.has(Number(key.slice(WINDOW_PREFIX.length)))) continue;
      const home = isWindowLayouts(value) && Array.isArray(value.home) ? value.home.filter((id) => typeof id === 'string') : [];
      const layouts = parseLayouts(value);
      const left = layouts.flatMap((layout) => {
        const kept = prune(layout, live);
        if (layoutIds(kept).length < 2) return [];
        const owners = layoutIds(kept).map((id) => shellOwner(id) ?? id);
        // A pane can show a workspace of another window, which does not say where the layout belongs unless nothing else does.
        const residents = owners.filter((id) => home.includes(id));
        if (!(residents.length ? residents : owners).some((id) => here.has(id))) return [kept];
        claimed.push(kept);
        return [];
      });
      if (left.length === 0 || left.length !== layouts.length || left.some((layout, i) => layout !== layouts[i])) await saveLayouts(key, left, home);
    }
    return claimed;
  });
}

/** Calls `listener` with the layouts whenever another page changes the ones stored under `key`. */
export function onLayoutChange(key: string, listener: (layouts: Layout[]) => void): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && key in changes) listener(parseLayouts(changes[key].newValue));
  });
}
