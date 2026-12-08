import { beforeEach, describe, expect, it } from 'vitest';
import { singleLayout, split } from '../../../shared/workspaces/layout';
import { installChrome } from '../../testing/chrome-mock';
import { GRID_LAYOUT_KEY, loadLayouts } from '../tiling/layout-store';
import { openGrid } from './grid-window';

let fake: ReturnType<typeof installChrome>;
beforeEach(() => {
  fake = installChrome();
});

describe('openGrid', () => {
  it('opens a popup window on the grid page', async () => {
    await openGrid();
    expect(fake.mock.windows.create).toHaveBeenCalledWith(expect.objectContaining({ type: 'popup', url: 'chrome-extension://ext-id/grid.html' }));
  });

  it('brings forward the grid that is already open instead of opening another', async () => {
    await openGrid();
    await openGrid();
    expect(fake.mock.windows.create).toHaveBeenCalledTimes(1);
    expect(fake.windowUpdates).toEqual([{ focused: true, drawAttention: true }]);
  });

  it('puts the layout it is given in the grid first', async () => {
    const layout = split(singleLayout('ws-00000001'), 'ws-00000001', 'ws-00000002', 'right');
    await openGrid(layout);
    expect(await loadLayouts(GRID_LAYOUT_KEY)).toEqual([layout]);
  });
});
