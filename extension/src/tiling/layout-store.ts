import { emptyLayout, type Layout, parseLayout } from '../../../shared/workspaces/layout';

// Layouts are kept for the browser session only: a panel reload keeps them, a browser restart clears them.

/** Where the grid page's layout is kept. */
export const GRID_LAYOUT_KEY = 'layout:grid';

/** Where a window's side panel keeps its layout. */
export const windowLayoutKey = (windowId: number): string => `layout:window:${windowId}`;

/** The layout stored under `key`, or an empty one when there is none or what is stored is not a layout. */
export async function loadLayout(key: string): Promise<Layout> {
  const stored = await chrome.storage.session.get(key);
  return parseLayout(stored[key]) ?? emptyLayout();
}

export async function saveLayout(key: string, layout: Layout): Promise<void> {
  await chrome.storage.session.set({ [key]: layout });
}

/** Calls `listener` with the layout whenever another page changes the one stored under `key`. */
export function onLayoutChange(key: string, listener: (layout: Layout) => void): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && key in changes) listener(parseLayout(changes[key].newValue) ?? emptyLayout());
  });
}
