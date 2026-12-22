// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Workspace } from '../../../shared/protocol/workspace';
import { emptyLayout, hasPane, type Layout, singleLayout, split } from '../../../shared/workspaces/layout';
import { makeWorkspace } from '../../testing/fixtures';

type TilingOptions = {
  copyEdge: string;
  storageKey(): string | null;
  home: { ids(): string[]; claim(): Promise<Layout[]> };
  workspaces(): Workspace[];
  statuses(): Record<string, string>;
  send: unknown;
  onFocus(ws: Workspace): void;
  onChange(): void;
  fits(panes: number): boolean;
  onCrowded(id: string): void;
  openGrid(layout: Layout): void;
};
let options: TilingOptions;
const fake = {
  layout: emptyLayout() as Layout,
  tiled: false,
  groupOf: (id: string): Layout | null => (hasPane(fake.layout, id) ? fake.layout : null),
  reset: vi.fn(),
  duplicate: vi.fn(),
  add: vi.fn(),
};
vi.mock('../tiling/tiling', () => ({
  createTiling: (given: TilingOptions) => {
    options = given;
    return fake;
  },
}));
const select = vi.fn();
vi.mock('../background/selection', () => ({ select: (ws: Workspace) => select(ws) }));
const switchTo = vi.fn();
vi.mock('../background/windows', () => ({ switchTo: (...args: unknown[]) => switchTo(...args) }));
const claimLayouts = vi.fn(async () => [] as Layout[]);
vi.mock('../tiling/layout-store', async (original) => ({ ...(await original<object>()), claimLayouts: (...args: []) => claimLayouts(...args) }));
const openGrid = vi.fn();
vi.mock('../grid/grid-window', () => ({ openGrid: (layout?: Layout) => openGrid(layout) }));

const A = makeWorkspace({ id: 'ws-00000001', name: 'acme/app', windowId: 7 });
const B = makeWorkspace({ id: 'ws-00000002', name: 'acme/api', windowId: 7 });
const C = makeWorkspace({ id: 'ws-00000003', name: 'PROJ-123', windowId: 9 });
const pair = (): Layout => split(singleLayout(A.id), A.id, B.id, 'bottom');

const state = { windowId: 7 as number | undefined, workspaces: [A, B, C], statuses: {}, waiting: {}, current: vi.fn((): Workspace | undefined => A) };
const send = vi.fn(() => true);
const notice = vi.fn();
const render = vi.fn();
const showShellAlone = vi.fn();
let main: HTMLElement;

async function make() {
  const { createPanelTiling } = await import('./panel-tiling');
  return createPanelTiling({ container: document.createElement('div'), main, state, send, notice, render, showShellAlone });
}

beforeEach(() => {
  for (const fn of [fake.reset, fake.duplicate, fake.add, select, switchTo, openGrid, send, notice, render, showShellAlone]) fn.mockClear();
  fake.layout = emptyLayout();
  fake.tiled = false;
  state.windowId = 7;
  state.current.mockImplementation(() => A);
  main = document.createElement('div');
});

describe('what the tiling is given', () => {
  it('lets panes go on any edge, copies below, and keeps the layout under the window’s own key once the window is known', async () => {
    await make();
    expect(options).not.toHaveProperty('edges');
    expect(options.copyEdge).toBe('bottom');
    expect(options.storageKey()).toBe('layout:window:7');
    state.windowId = undefined;
    expect(options.storageKey()).toBeNull();
    expect(options.workspaces()).toBe(state.workspaces);
    // What each dot shows: claude's idle nudge is finished, not a wait for you.
    Object.assign(state, { statuses: { a: 'needs_input', b: 'needs_input' }, waiting: { a: { type: 'idle_prompt', message: '' } } });
    expect(options.statuses()).toEqual({ a: 'finished', b: 'needs_input' });
  });

  it('stores the workspaces of this window with its layouts, and claims those that belong to it', async () => {
    await make();
    expect(options.home.ids()).toEqual([A.id, B.id]);
    claimLayouts.mockResolvedValueOnce([pair()]);
    expect(await options.home.claim()).toEqual([pair()]);
    expect(claimLayouts).toHaveBeenCalledWith(7, state.workspaces);
    state.windowId = undefined;
    expect(await options.home.claim()).toEqual([]);
    expect(claimLayouts).toHaveBeenCalledTimes(1);
  });

  it('lets another pane in while each would keep a usable height, or a usable width', async () => {
    await make();
    Object.defineProperty(main, 'clientHeight', { value: 420, configurable: true });
    Object.defineProperty(main, 'clientWidth', { value: 300, configurable: true });
    expect(options.fits(2)).toBe(true);
    expect(options.fits(3)).toBe(true);
    expect(options.fits(4)).toBe(false);
    // Too short to stack, but wide enough for two side by side.
    Object.defineProperty(main, 'clientHeight', { value: 100, configurable: true });
    Object.defineProperty(main, 'clientWidth', { value: 500, configurable: true });
    expect(options.fits(2)).toBe(true);
    expect(options.fits(3)).toBe(false);
  });

  it('hands a layout it is given to the grid window', async () => {
    await make();
    options.openGrid(pair());
    expect(openGrid).toHaveBeenCalledWith(pair());
  });
});

describe('a pane taking focus', () => {
  it('selects its workspace and brings its tab group forward, when it is in this window', async () => {
    await make();
    options.onFocus(B);
    expect(select).toHaveBeenCalledWith(B);
    expect(switchTo).toHaveBeenCalledWith(B, send, state.workspaces);
  });

  it('leaves a workspace in another window alone, since selecting it would bring that window forward', async () => {
    await make();
    options.onFocus(C);
    expect(select).not.toHaveBeenCalled();
    expect(switchTo).not.toHaveBeenCalled();
  });
});

describe('the layout changing', () => {
  it('redraws the panel', async () => {
    await make();
    fake.layout = pair();
    fake.tiled = true;
    options.onChange();
    expect(render).toHaveBeenCalledTimes(1);
    expect(fake.reset).not.toHaveBeenCalled();
  });

  it('redraws when there is no layout at all', async () => {
    await make();
    options.onChange();
    expect(render).toHaveBeenCalledTimes(1);
    expect(fake.reset).not.toHaveBeenCalled();
  });

  it('shows the last workspace on its own again once one pane is left', async () => {
    await make();
    fake.layout = singleLayout(B.id);
    options.onChange();
    expect(fake.reset).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledWith(B);
    // Resetting redraws through the change it reports, so it is not drawn twice.
    expect(render).not.toHaveBeenCalled();
  });

  it('only resets when the workspace left has gone', async () => {
    await make();
    fake.layout = singleLayout('ws-gone0000');
    options.onChange();
    expect(fake.reset).toHaveBeenCalledTimes(1);
    expect(select).not.toHaveBeenCalled();
  });

  it('selects the workspace of a shell that is the last pane left, and shows the shell on its own', async () => {
    await make();
    fake.layout = singleLayout(`shell-${B.id}`);
    options.onChange();
    expect(fake.reset).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledWith(B);
    expect(showShellAlone).toHaveBeenCalledWith(B);
  });

  it('shows claude, not its shell, when the workspace’s own pane is the one left', async () => {
    await make();
    fake.layout = singleLayout(B.id);
    options.onChange();
    expect(showShellAlone).not.toHaveBeenCalled();
  });
});

describe('when the panel has no room', () => {
  it('says so and opens the panes in the grid with the new workspace beside the focused one', async () => {
    await make();
    fake.layout = pair();
    options.onCrowded(C.id);
    expect(notice).toHaveBeenCalledWith(expect.stringContaining('grid window'));
    expect(openGrid).toHaveBeenCalledWith(split(pair(), B.id, C.id, 'right'));
  });

  it('starts from the workspace in view when no panes are open yet', async () => {
    await make();
    options.onCrowded(B.id);
    expect(openGrid).toHaveBeenCalledWith(split(singleLayout(A.id), A.id, B.id, 'right'));
  });

  it('starts from the new workspace alone when none is in view', async () => {
    await make();
    state.current.mockImplementation(() => undefined);
    options.onCrowded(B.id);
    expect(openGrid).toHaveBeenCalledWith(singleLayout(B.id));
  });
});

describe('duplicating', () => {
  it('adds the copy in a pane beside the original, whether or not panes are already open', async () => {
    const panel = await make();
    fake.tiled = true;
    panel.duplicateWorkspace(A);
    expect(fake.duplicate).toHaveBeenLastCalledWith(A, 'here');
    fake.tiled = false;
    panel.duplicateWorkspace(A);
    expect(fake.duplicate).toHaveBeenLastCalledWith(A, 'here');
  });
});

describe('showing a workspace beside the one in view', () => {
  it('adds it below, or on the edge asked for, and not the one already in view or when none is', async () => {
    const panel = await make();
    panel.showBeside(B);
    expect(fake.add).toHaveBeenCalledWith(A.id, B.id, 'bottom');
    panel.showBeside(B, 'right');
    expect(fake.add).toHaveBeenLastCalledWith(A.id, B.id, 'right');
    fake.add.mockClear();
    panel.showBeside(A);
    state.current.mockImplementation(() => undefined);
    panel.showBeside(B);
    expect(fake.add).not.toHaveBeenCalled();
  });
});

describe('opening a workspace’s shell', () => {
  it('adds it in a pane below the workspace, which need not be the one in view', async () => {
    const panel = await make();
    expect(panel.showShell(A)).toBe(true);
    expect(fake.add).toHaveBeenCalledWith(A.id, `shell-${A.id}`, 'bottom');
    expect(panel.showShell(B)).toBe(true);
    expect(fake.add).toHaveBeenLastCalledWith(B.id, `shell-${B.id}`, 'bottom');
  });

  it('refuses a workspace in another window, whose panes this panel does not show', async () => {
    const panel = await make();
    expect(panel.showShell(C)).toBe(false);
    expect(fake.add).not.toHaveBeenCalled();
  });
});

describe('opening the grid', () => {
  it('shows the panes that are open', async () => {
    const panel = await make();
    fake.tiled = true;
    fake.layout = pair();
    panel.openInGrid();
    expect(openGrid).toHaveBeenCalledWith(pair());
  });

  it('shows the workspace in view when there are no panes, and an empty grid when there is none', async () => {
    const panel = await make();
    panel.openInGrid();
    expect(openGrid).toHaveBeenLastCalledWith(singleLayout(A.id));
    state.current.mockImplementation(() => undefined);
    panel.openInGrid();
    expect(openGrid).toHaveBeenLastCalledWith(undefined);
  });
});

describe('attachWorkspaceDrop', () => {
  async function setup() {
    const { attachWorkspaceDrop } = await import('./panel-tiling');
    const target = document.createElement('div');
    const onDrop = vi.fn();
    attachWorkspaceDrop(target, () => state.workspaces, onDrop);
    target.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON() {} }) as DOMRect;
    const drag = (type: string, data: Record<string, string>, point = { x: 50, y: 95 }) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y });
      Object.defineProperty(event, 'dataTransfer', { value: { types: Object.keys(data), getData: (key: string) => data[key] ?? '' } });
      target.dispatchEvent(event);
      return event;
    };
    return { target, onDrop, drag };
  }

  it('shades the edge a dragged workspace row is nearest while it is over, and stops when it leaves or is dropped', async () => {
    const { drag, target, onDrop } = await setup();
    drag('dragover', { 'application/x-cw-workspace': A.id }, { x: 50, y: 95 });
    expect(target.dataset.dropEdge).toBe('bottom');
    drag('dragover', { 'application/x-cw-workspace': A.id }, { x: 5, y: 50 });
    expect(target.dataset.dropEdge).toBe('left');
    // Moving over a child of the terminal is not leaving it.
    const inside = new MouseEvent('dragleave', { bubbles: true, relatedTarget: target.appendChild(document.createElement('canvas')) });
    target.dispatchEvent(inside);
    expect(target.dataset.dropEdge).toBe('left');
    drag('dragleave', {});
    expect(target.dataset.dropEdge).toBeUndefined();
    drag('dragover', { 'application/x-cw-workspace': A.id });
    drag('drop', { 'application/x-cw-workspace': B.id });
    expect(target.dataset.dropEdge).toBeUndefined();
    expect(onDrop).toHaveBeenCalledTimes(1);
  });

  it('shades nothing for drags that are not a workspace row', async () => {
    const { drag, target } = await setup();
    drag('dragover', { Files: '' });
    expect(target.dataset.dropEdge).toBeUndefined();
  });

  it('accepts a dragged workspace row, and nothing else', async () => {
    const { drag, target } = await setup();
    expect(drag('dragover', { 'application/x-cw-workspace': A.id }).defaultPrevented).toBe(true);
    expect(drag('dragover', { Files: '' }).defaultPrevented).toBe(false);
    const bare = new Event('dragover', { cancelable: true });
    target.dispatchEvent(bare);
    expect(bare.defaultPrevented).toBe(false);
  });

  it('passes a dropped workspace on, but ignores one that is not listed or a drop with no workspace', async () => {
    const { drag, onDrop, target } = await setup();
    expect(drag('drop', { 'application/x-cw-workspace': B.id }).defaultPrevented).toBe(true);
    expect(onDrop).toHaveBeenCalledWith(B, 'bottom');
    drag('drop', { 'application/x-cw-workspace': B.id }, { x: 95, y: 50 });
    expect(onDrop).toHaveBeenLastCalledWith(B, 'right');
    expect(drag('drop', { 'application/x-cw-workspace': 'ws-gone0000' }).defaultPrevented).toBe(false);
    expect(drag('drop', { Files: '' }).defaultPrevented).toBe(false);
    target.dispatchEvent(new Event('drop', { cancelable: true }));
    expect(onDrop).toHaveBeenCalledTimes(2);
  });
});
