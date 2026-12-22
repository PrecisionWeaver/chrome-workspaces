import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyLayout, singleLayout, split } from '../../../shared/workspaces/layout';
import { installChrome } from '../../testing/chrome-mock';
import { makeWorkspace } from '../../testing/fixtures';
import { claimLayouts, GRID_LAYOUT_KEY, loadLayouts, onLayoutChange, saveLayout, saveLayouts, windowLayoutKey } from './layout-store';

let chromeMock: ReturnType<typeof installChrome>;
beforeEach(() => {
  chromeMock = installChrome();
});

describe('layout store', () => {
  it('keeps a window’s layout and the grid’s under different keys', () => {
    expect(windowLayoutKey(7)).toBe('layout:window:7');
    expect(windowLayoutKey(7)).not.toBe(GRID_LAYOUT_KEY);
  });

  it('loads no layouts when nothing is stored or what is stored is not a layout', async () => {
    expect(await loadLayouts(GRID_LAYOUT_KEY)).toEqual([]);
    await chromeMock.mock.storage.local.set({ [GRID_LAYOUT_KEY]: { root: 'nonsense' } });
    expect(await loadLayouts(GRID_LAYOUT_KEY)).toEqual([]);
    await chromeMock.mock.storage.local.set({ [GRID_LAYOUT_KEY]: [emptyLayout(), 'nonsense', singleLayout('ws-00000001')] });
    expect(await loadLayouts(GRID_LAYOUT_KEY)).toEqual([singleLayout('ws-00000001')]);
  });

  it('loads back what was saved, a lone layout (as the grid is handed) or a list of groups', async () => {
    const layout = split(singleLayout('ws-00000001'), 'ws-00000001', 'ws-00000002', 'right');
    const other = split(singleLayout('ws-00000003'), 'ws-00000003', 'ws-00000004', 'bottom');
    await saveLayout(windowLayoutKey(3), layout);
    expect(await loadLayouts(windowLayoutKey(3))).toEqual([layout]);
    await saveLayouts(windowLayoutKey(3), [layout, other]);
    expect(await loadLayouts(windowLayoutKey(3))).toEqual([layout, other]);
    expect(await loadLayouts(windowLayoutKey(4))).toEqual([]);
  });

  it('tells a listener when the layout under its key changes, and no other', async () => {
    const listener = vi.fn();
    onLayoutChange(GRID_LAYOUT_KEY, listener);
    await saveLayout(windowLayoutKey(3), singleLayout('ws-00000001'));
    expect(listener).not.toHaveBeenCalled();
    await saveLayout(GRID_LAYOUT_KEY, singleLayout('ws-00000002'));
    expect(listener).toHaveBeenCalledWith([singleLayout('ws-00000002')]);
    chromeMock.mock.storage.onChanged.emit({ [GRID_LAYOUT_KEY]: { newValue: 'broken' } }, 'local');
    expect(listener).toHaveBeenLastCalledWith([]);
    chromeMock.mock.storage.onChanged.emit({ [GRID_LAYOUT_KEY]: { newValue: singleLayout('x') } }, 'session');
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe('a window’s layouts after the window is gone', () => {
  const pair = (a: string, b: string) => split(singleLayout(a), a, b, 'right');
  const A = 'ws-00000001';
  const B = 'ws-00000002';
  const C = 'ws-00000003';
  const D = 'ws-00000004';
  const GONE = 9001;
  const at = (id: string, windowId: number | null) => makeWorkspace({ id, windowId });
  let here: number;
  beforeEach(() => {
    here = chromeMock.addWindow().windowId;
  });

  it('outlive an extension reload, which wipes session storage', async () => {
    await saveLayouts(windowLayoutKey(here), [pair(A, B)], [A, B]);
    for (const key of Object.keys(chromeMock.storage.session)) delete chromeMock.storage.session[key];
    expect(await loadLayouts(windowLayoutKey(here))).toEqual([pair(A, B)]);
  });

  it('leave nothing stored for a window with none', async () => {
    await saveLayouts(windowLayoutKey(here), [pair(A, B)], [A, B]);
    await saveLayouts(windowLayoutKey(here), [], [A, B]);
    expect(chromeMock.storage.local).not.toHaveProperty(windowLayoutKey(here));
  });

  it('go to the window their workspaces are in now, each once', async () => {
    await saveLayouts(windowLayoutKey(GONE), [pair(A, B), pair(C, D)], [A, B, C, D]);
    const other = chromeMock.addWindow().windowId;
    const workspaces = [at(A, here), at(B, null), at(C, other), at(D, other)];
    expect(await Promise.all([claimLayouts(here, workspaces), claimLayouts(other, workspaces), claimLayouts(here, workspaces)])).toEqual([
      [pair(A, B)],
      [pair(C, D)],
      [],
    ]);
    expect(chromeMock.storage.local).not.toHaveProperty(windowLayoutKey(GONE));
  });

  it('wait in storage until one of their workspaces has a window', async () => {
    await saveLayouts(windowLayoutKey(GONE), [pair(A, B)], [A, B]);
    expect(await claimLayouts(here, [at(A, null), at(B, null), at(C, here)])).toEqual([]);
    expect(await loadLayouts(windowLayoutKey(GONE))).toEqual([pair(A, B)]);
  });

  it('do not follow a workspace that was only visiting from another window, unless no other pane says where they belong', async () => {
    const workspaces = [at(A, null), at(B, here)];
    await saveLayouts(windowLayoutKey(GONE), [pair(A, B)], [A]);
    expect(await claimLayouts(here, workspaces)).toEqual([]);
    await saveLayouts(windowLayoutKey(GONE), [pair(A, B)], []);
    expect(await claimLayouts(here, workspaces)).toEqual([pair(A, B)]);
  });

  it('are left alone while their window is open, as is the grid’s', async () => {
    const other = chromeMock.addWindow().windowId;
    await saveLayouts(windowLayoutKey(other), [pair(A, B)], [A, B]);
    await saveLayouts(GRID_LAYOUT_KEY, [pair(A, B)]);
    expect(await claimLayouts(here, [at(A, here), at(B, here)])).toEqual([]);
    expect(await loadLayouts(windowLayoutKey(other))).toEqual([pair(A, B)]);
  });

  it('are dropped once fewer than two of their workspaces exist; a workspace’s shell counts as a pane', async () => {
    await saveLayouts(windowLayoutKey(GONE), [pair(A, B), pair(C, `shell-${C}`)], [A, B, C]);
    expect(await claimLayouts(here, [at(A, null), at(C, null)])).toEqual([]);
    expect(await loadLayouts(windowLayoutKey(GONE))).toEqual([pair(C, `shell-${C}`)]);
  });
});
