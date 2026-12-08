import { type Layout, parseLayout } from '../../../shared/workspaces/layout';

// Layouts are kept for the browser session only: a panel reload keeps them, a browser restart clears them.

/** Where the grid page's layout is kept. */
export const GRID_LAYOUT_KEY = 'layout:grid';

/** Where a window's side panel keeps its layout. */
export const windowLayoutKey = (windowId: number): string => `layout:window:${windowId}`;

/**
 * The layouts read back from storage: a list of them (a window keeps one per group of tiled workspaces), or a lone
 * layout, which is what the side panel hands the grid page. What is not a layout, and a layout with no panes, is left out.
 */
export function parseLayouts(value: unknown): Layout[] {
  const parsed = (Array.isArray(value) ? value : [value]).map(parseLayout);
  return parsed.filter((layout): layout is Layout => layout !== null && layout.root !== null);
}

/** The layouts stored under `key`, none when there are none or what is stored is not a layout. */
export async function loadLayouts(key: string): Promise<Layout[]> {
  const stored = await chrome.storage.session.get(key);
  return parseLayouts(stored[key]);
}

export async function saveLayout(key: string, layout: Layout): Promise<void> {
  await chrome.storage.session.set({ [key]: layout });
}

export async function saveLayouts(key: string, layouts: readonly Layout[]): Promise<void> {
  await chrome.storage.session.set({ [key]: layouts });
}

/** Calls `listener` with the layouts whenever another page changes the ones stored under `key`. */
export function onLayoutChange(key: string, listener: (layouts: Layout[]) => void): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && key in changes) listener(parseLayouts(changes[key].newValue));
  });
}
