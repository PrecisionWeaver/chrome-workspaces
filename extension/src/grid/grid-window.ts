import { findGrid, gridUrl } from '../../../shared/workspaces/popout';
import type { Layout } from '../../../shared/workspaces/layout';
import { GRID_LAYOUT_KEY, saveLayout } from '../tiling/layout-store';

/**
 * Opens the grid window, or brings forward the one already open. A layout given is put in it first (a grid that is
 * open follows the change), so "show these together" is one call.
 */
export async function openGrid(layout?: Layout): Promise<void> {
  if (layout) await saveLayout(GRID_LAYOUT_KEY, layout);
  const base = chrome.runtime.getURL('');
  const existing = findGrid(await chrome.windows.getAll({ populate: true, windowTypes: ['popup'] }), base);
  if (existing?.id !== undefined) {
    await chrome.windows.update(existing.id, { focused: true, drawAttention: true });
    return;
  }
  await chrome.windows.create({ type: 'popup', url: gridUrl(base), width: 1280, height: 800 });
}
