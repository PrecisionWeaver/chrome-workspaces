import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyLayout, singleLayout, split } from '../../../shared/workspaces/layout';
import { installChrome } from '../../testing/chrome-mock';
import { GRID_LAYOUT_KEY, loadLayout, onLayoutChange, saveLayout, windowLayoutKey } from './layout-store';

let chromeMock: ReturnType<typeof installChrome>;
beforeEach(() => {
  chromeMock = installChrome();
});

describe('layout store', () => {
  it('keeps a window’s layout and the grid’s under different keys', () => {
    expect(windowLayoutKey(7)).toBe('layout:window:7');
    expect(windowLayoutKey(7)).not.toBe(GRID_LAYOUT_KEY);
  });

  it('loads an empty layout when nothing is stored or what is stored is not a layout', async () => {
    expect(await loadLayout(GRID_LAYOUT_KEY)).toEqual(emptyLayout());
    await chromeMock.mock.storage.session.set({ [GRID_LAYOUT_KEY]: { root: 'nonsense' } });
    expect(await loadLayout(GRID_LAYOUT_KEY)).toEqual(emptyLayout());
  });

  it('loads back what was saved', async () => {
    const layout = split(singleLayout('ws-00000001'), 'ws-00000001', 'ws-00000002', 'right');
    await saveLayout(windowLayoutKey(3), layout);
    expect(await loadLayout(windowLayoutKey(3))).toEqual(layout);
    expect(await loadLayout(windowLayoutKey(4))).toEqual(emptyLayout());
  });

  it('tells a listener when the layout under its key changes, and no other', async () => {
    const listener = vi.fn();
    onLayoutChange(GRID_LAYOUT_KEY, listener);
    await saveLayout(windowLayoutKey(3), singleLayout('ws-00000001'));
    expect(listener).not.toHaveBeenCalled();
    await saveLayout(GRID_LAYOUT_KEY, singleLayout('ws-00000002'));
    expect(listener).toHaveBeenCalledWith(singleLayout('ws-00000002'));
    chromeMock.mock.storage.onChanged.emit({ [GRID_LAYOUT_KEY]: { newValue: 'broken' } }, 'session');
    expect(listener).toHaveBeenLastCalledWith(emptyLayout());
    chromeMock.mock.storage.onChanged.emit({ [GRID_LAYOUT_KEY]: { newValue: singleLayout('x') } }, 'local');
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
