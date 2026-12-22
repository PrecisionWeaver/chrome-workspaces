// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Workspace } from '../../../shared/protocol/workspace';
import { emptyLayout, type Layout, layoutIds, singleLayout, split } from '../../../shared/workspaces/layout';
import { installChrome } from '../../testing/chrome-mock';
import { makeWorkspace } from '../../testing/fixtures';

/** The tile view draws xterm panes; here it is a recording stand-in, and what matters is what the controller hands it. */
type ViewOptions = {
  workspace(id: string): { name: string; status: string | null } | undefined;
  canAdd(): boolean;
  onCrowded(id: string): void;
  onLayout(layout: Layout): void;
  onFocus(id: string): void;
  onDuplicate(id: string): void;
  onClose(id: string): void;
};
const views: {
  options: ViewOptions;
  rendered: Layout[];
  headers: number;
  reattached: string[];
  focused: number;
  theme: unknown;
}[] = [];
vi.mock('./tile-view', () => ({
  createTileView: (options: ViewOptions) => {
    const view = {
      options,
      rendered: [] as Layout[],
      headers: 0,
      reattached: [] as string[],
      focused: 0,
      theme: null as unknown,
      layout: emptyLayout(),
      render(layout: Layout) {
        view.rendered.push(layout);
      },
      refreshHeaders() {
        view.headers++;
      },
      reattach(id: string) {
        view.reattached.push(id);
      },
      focusTerminal() {
        view.focused++;
      },
      setTheme(theme: unknown) {
        view.theme = theme;
      },
    };
    views.push(view);
    return view;
  },
}));

const A = makeWorkspace({ id: 'ws-00000001', name: 'acme/app', windowId: 5 });
const B = makeWorkspace({ id: 'ws-00000002', name: 'acme/api', windowId: 5 });
const C = makeWorkspace({ id: 'ws-00000003', name: 'PROJ-123', windowId: 5 });
const D = makeWorkspace({ id: 'ws-00000004', name: 'acme/web', windowId: 5 });
const pair = (): Layout => split(singleLayout(A.id), A.id, B.id, 'bottom');

let chromeMock: ReturnType<typeof installChrome>;
beforeEach(() => {
  views.length = 0;
  chromeMock = installChrome();
});
afterEach(() => {
  vi.useRealTimers();
});

async function make(overrides: Record<string, unknown> = {}) {
  const { createTiling } = await import('./tiling');
  let workspaces: Workspace[] = [A, B, C];
  const handlers = {
    onFocus: vi.fn(),
    onChange: vi.fn(),
    onCrowded: vi.fn(),
    openGrid: vi.fn(),
    send: vi.fn(() => true),
  };
  const tiling = createTiling({
    container: document.createElement('div'),
    copyEdge: 'bottom',
    storageKey: () => 'layout:test',
    workspaces: () => workspaces,
    statuses: () => ({ [A.id]: 'working' }),
    ...handlers,
    ...overrides,
  });
  return {
    tiling,
    view: views[views.length - 1],
    handlers,
    setWorkspaces: (next: Workspace[]) => (workspaces = next),
    stored: () => chromeMock.mock.storage.local.get('layout:test').then((got: Record<string, unknown>) => got['layout:test']),
  };
}

describe('what the view is given', () => {
  it('names and statuses for the headers, from the helper’s list', async () => {
    const { view } = await make();
    expect(view.options.workspace(A.id)).toEqual({ name: 'acme/app', status: 'working' });
    expect(view.options.workspace(B.id)).toEqual({ name: 'acme/api', status: null });
    expect(view.options.workspace('ws-ffffffff')).toBeUndefined();
  });

  it('names a workspace’s shell after it, with no status, and its focus selects that workspace', async () => {
    const { view, handlers } = await make();
    expect(view.options.workspace(`shell-${A.id}`)).toEqual({ name: 'Terminal · acme/app', status: null, shell: true });
    expect(view.options.workspace('shell-ws-ffffffff')).toBeUndefined();
    view.options.onFocus(`shell-${B.id}`);
    expect(handlers.onFocus).toHaveBeenCalledWith(B);
  });

  it('ends a shell whose pane is closed, and leaves a workspace’s claude running when its pane is', async () => {
    const { view, handlers } = await make();
    view.options.onClose(A.id);
    expect(handlers.send).not.toHaveBeenCalled();
    view.options.onClose(`shell-${A.id}`);
    expect(handlers.send).toHaveBeenCalledWith({ type: 'admin', request: { action: 'endShell', id: A.id } });
  });

  it('does not duplicate from a shell’s pane', async () => {
    const { view, handlers } = await make();
    view.options.onDuplicate(`shell-${A.id}`);
    expect(handlers.send).not.toHaveBeenCalled();
  });

  it('whether another pane fits, as the host says, and always when it says nothing', async () => {
    const { tiling, view } = await make();
    expect(view.options.canAdd()).toBe(true);
    const fits = vi.fn(() => false);
    const crowded = await make({ fits });
    crowded.tiling.replace([pair()]);
    expect(crowded.view.options.canAdd()).toBe(false);
    expect(fits).toHaveBeenCalledWith(3);
    expect(tiling.tiled).toBe(false);
  });

  it('passes on crowding and focus, and ignores a focus for a workspace that is gone', async () => {
    const { view, handlers } = await make();
    view.options.onCrowded(C.id);
    expect(handlers.onCrowded).toHaveBeenCalledWith(C.id);
    view.options.onFocus(B.id);
    expect(handlers.onFocus).toHaveBeenCalledWith(B);
    view.options.onFocus('ws-ffffffff');
    expect(handlers.onFocus).toHaveBeenCalledTimes(1);
  });

  it('stores a layout changed in the view and tells the host', async () => {
    const { view, handlers, tiling, stored } = await make();
    view.options.onLayout(pair());
    expect(tiling.layout).toEqual(pair());
    expect(tiling.tiled).toBe(true);
    expect(handlers.onChange).toHaveBeenCalledTimes(1);
    expect(await stored()).toEqual([pair()]);
  });

  it('does not store a layout while its key is not known', async () => {
    const { view, stored } = await make({ storageKey: () => null });
    view.options.onLayout(pair());
    expect(await stored()).toBeUndefined();
  });
});

describe('showing', () => {
  it('draws the layout when shown and nothing when not, keeping the layout', async () => {
    const { tiling, view } = await make();
    tiling.replace([pair()]);
    expect(view.rendered).toEqual([]);
    tiling.render(true);
    expect(view.rendered.at(-1)).toEqual(pair());
    tiling.render(false);
    expect(view.rendered.at(-1)).toEqual(emptyLayout());
    expect(tiling.layout).toEqual(pair());
  });

  it('draws a layout that is replaced while it is showing', async () => {
    const { tiling, view, handlers } = await make();
    tiling.render(true);
    tiling.replace([pair()]);
    expect(view.rendered.at(-1)).toEqual(pair());
    expect(handlers.onChange).toHaveBeenCalledTimes(1);
  });

  it('refreshes headers and applies the theme', async () => {
    const { tiling, view } = await make();
    tiling.refreshHeaders();
    tiling.setTheme({ background: '#000' });
    tiling.focusTerminal();
    expect(view.headers).toBe(1);
    expect(view.theme).toEqual({ background: '#000' });
    expect(view.focused).toBe(1);
  });

  it('redraws when it resets, or is told of a stale pane, while showing', async () => {
    const { tiling, view, setWorkspaces } = await make();
    tiling.render(true);
    tiling.replace([pair()]);
    tiling.reset();
    expect(view.rendered.at(-1)).toEqual(emptyLayout());
    tiling.replace([pair()]);
    setWorkspaces([A]);
    tiling.workspacesChanged();
    expect(view.rendered.at(-1)).toEqual(singleLayout(A.id));
  });

  it('selects without telling the host that asked, and draws the change while showing', async () => {
    const { tiling, view, handlers } = await make();
    tiling.render(true);
    tiling.replace([pair()]);
    handlers.onChange.mockClear();
    tiling.select(A.id);
    expect(view.rendered.at(-1)?.focused).toBe(A.id);
    expect(handlers.onChange).not.toHaveBeenCalled();
  });

  it('resets to an empty layout, once, telling the host', async () => {
    const { tiling, handlers, stored } = await make();
    tiling.reset();
    expect(handlers.onChange).not.toHaveBeenCalled();
    tiling.replace([pair()]);
    tiling.reset();
    expect(tiling.layout).toEqual(emptyLayout());
    expect(await stored()).toEqual([]);
    expect(handlers.onChange).toHaveBeenCalledTimes(2);
  });
});

describe('loading', () => {
  it('reads the stored layout and shows it', async () => {
    await chromeMock.mock.storage.local.set({ 'layout:test': pair() });
    const { tiling, view, handlers } = await make();
    tiling.render(true);
    await tiling.load();
    expect(tiling.layout).toEqual(pair());
    expect(view.rendered.at(-1)).toEqual(pair());
    expect(handlers.onChange).toHaveBeenCalled();
  });

  it('waits when the storage key is not known yet', async () => {
    const { tiling, handlers } = await make({ storageKey: () => null });
    await tiling.load();
    expect(handlers.onChange).not.toHaveBeenCalled();
  });

  it('drops stored panes for workspaces that are gone, once the helper’s list is known', async () => {
    await chromeMock.mock.storage.local.set({ 'layout:test': split(pair(), B.id, 'ws-gone0000', 'right') });
    const { tiling } = await make();
    tiling.workspacesChanged();
    await tiling.load();
    expect(tiling.layout.root).toMatchObject({ children: [{ id: A.id }, { id: B.id }] });
  });

  it('keeps the shell of a workspace that is there, and drops one whose workspace is gone', async () => {
    const withShells = split(split(pair(), B.id, `shell-${A.id}`, 'bottom'), B.id, 'shell-ws-gone0000', 'bottom');
    await chromeMock.mock.storage.local.set({ 'layout:test': withShells });
    const { tiling } = await make();
    tiling.workspacesChanged();
    await tiling.load();
    expect(tiling.layout.root).toMatchObject({ children: [{ id: A.id }, { id: B.id }, { id: `shell-${A.id}` }] });
  });

  it('keeps stored panes until the helper has listed its workspaces, since an empty list is not yet the answer', async () => {
    await chromeMock.mock.storage.local.set({ 'layout:test': pair() });
    const { tiling, setWorkspaces } = await make();
    setWorkspaces([]);
    await tiling.load();
    expect(tiling.layout).toEqual(pair());
  });
});

describe('layouts that follow their workspaces to this window', () => {
  async function withHome(found: Layout[]) {
    let ids: string[] = [];
    const claim = vi.fn(async () => found);
    const made = await make({ home: { ids: () => ids, claim } });
    return { ...made, claim, setHere: (next: string[]) => (ids = next) };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve));

  it('are asked for once what is stored is read and a workspace is here, and again only when those change', async () => {
    const { tiling, claim, setHere, stored } = await withHome([pair()]);
    tiling.workspacesChanged();
    await tiling.load();
    expect(claim).not.toHaveBeenCalled();
    setHere([A.id]);
    tiling.workspacesChanged();
    await settle();
    expect(tiling.layouts).toEqual([pair()]);
    expect(await stored()).toEqual({ layouts: [pair()], home: [A.id] });
    tiling.workspacesChanged();
    await settle();
    expect(claim).toHaveBeenCalledTimes(1);
  });

  it('wait for the stored layouts, which reading would otherwise put in their place', async () => {
    const { tiling, claim, setHere } = await withHome([pair()]);
    setHere([A.id, B.id]);
    tiling.workspacesChanged();
    expect(claim).not.toHaveBeenCalled();
    await tiling.load();
    expect(tiling.layouts).toEqual([pair()]);
  });

  it('give way to a pane already open here, and are dropped when that leaves one', async () => {
    const own = split(singleLayout(A.id), A.id, C.id, 'right');
    const { tiling, setHere } = await withHome([pair()]);
    await chromeMock.mock.storage.local.set({ 'layout:test': [own] });
    setHere([A.id]);
    tiling.workspacesChanged();
    await tiling.load();
    expect(tiling.layouts).toEqual([own]);
  });
});

describe('has', () => {
  it('says whether a workspace has a pane', async () => {
    const { tiling } = await make();
    expect(tiling.has(A.id)).toBe(false);
    tiling.replace([pair()]);
    expect(tiling.has(A.id)).toBe(true);
    expect(tiling.has(C.id)).toBe(false);
  });
});

describe('selecting from the list', () => {
  it('focuses the workspace’s pane and puts the keyboard there', async () => {
    const { tiling, view, handlers } = await make();
    tiling.replace([pair()]);
    tiling.select(A.id);
    expect(tiling.layout.focused).toBe(A.id);
    expect(view.focused).toBe(1);
    // Only the replace is reported; the host that picked the workspace is not told about its own change.
    expect(handlers.onChange).toHaveBeenCalledTimes(1);
  });

  it('does nothing for a workspace with no pane or one already focused', async () => {
    const { tiling, handlers } = await make();
    tiling.replace([pair()]);
    tiling.select(C.id);
    tiling.select(B.id);
    expect(handlers.onChange).toHaveBeenCalledTimes(1);
  });
});

describe('adding a workspace', () => {
  it('puts it beside the one in view, starting a layout from it, and selects it', async () => {
    const { tiling, view, handlers } = await make();
    expect(tiling.add(A.id, B.id, 'bottom')).toBe(true);
    expect(tiling.layout).toEqual(pair());
    expect(view.focused).toBe(1);
    expect(handlers.onFocus).toHaveBeenCalledWith(B);
  });

  it('adds to a layout that is open, beside the base when it is in it and else beside the focused pane', async () => {
    const { tiling } = await make();
    tiling.replace([pair()]);
    tiling.add(A.id, C.id, 'right');
    expect(tiling.layout.root).toMatchObject({ direction: 'column', children: [{ direction: 'row', children: [{ id: A.id }, { id: C.id }] }, { id: B.id }] });
    const other = await make();
    other.tiling.replace([pair()]);
    other.tiling.add(null, C.id, 'bottom');
    expect(other.tiling.layout.root).toMatchObject({ direction: 'column', children: [{ id: A.id }, { id: B.id }, { id: C.id }] });
  });

  it('starts from nothing when there is neither a layout nor a base', async () => {
    const { tiling } = await make();
    expect(tiling.add(null, C.id, 'right')).toBe(true);
    expect(tiling.layout).toEqual(singleLayout(C.id));
  });

  it('only focuses a workspace that already has a pane, however crowded', async () => {
    const { tiling } = await make({ fits: () => false });
    tiling.replace([pair()]);
    expect(tiling.add(A.id, A.id, 'bottom')).toBe(true);
    expect(tiling.layout.focused).toBe(A.id);
  });

  it('refuses a new pane that would not fit, and says so', async () => {
    const { tiling, handlers } = await make({ fits: (panes: number) => panes <= 2 });
    tiling.replace([pair()]);
    expect(tiling.add(A.id, C.id, 'bottom')).toBe(false);
    expect(handlers.onCrowded).toHaveBeenCalledWith(C.id);
    expect(tiling.layout).toEqual(pair());
  });

  it('does not need a handler for crowding', async () => {
    const { tiling } = await make({ fits: () => false, onCrowded: undefined });
    expect(tiling.add(A.id, B.id, 'bottom')).toBe(false);
  });
});

describe('groups of panes', () => {
  const second = (): Layout => split(singleLayout(C.id), C.id, D.id, 'right');

  it('starts a group of its own when the base is in none, leaving the group in view as it is', async () => {
    const { tiling, handlers, stored, setWorkspaces } = await make();
    setWorkspaces([A, B, C, D]);
    tiling.replace([pair()]);
    expect(tiling.add(C.id, D.id, 'right')).toBe(true);
    expect(tiling.layouts).toEqual([pair(), second()]);
    expect(tiling.layout).toEqual(second());
    expect(handlers.onFocus).toHaveBeenCalledWith(D);
    expect(await stored()).toEqual([pair(), second()]);
  });

  it('adds to the group the base is in, even when another is in view', async () => {
    const { tiling } = await make();
    tiling.replace([pair(), second()]);
    tiling.add(A.id, C.id, 'right');
    // C is only in one pane, so it leaves its group, which is left with one pane and closes.
    expect(tiling.layouts).toHaveLength(1);
    expect(tiling.layout.root).toMatchObject({ direction: 'column', children: [{ direction: 'row', children: [{ id: A.id }, { id: C.id }] }, { id: B.id }] });
  });

  it('keeps a pane in one group, closing a group a pane was dragged out of when it is left with one', async () => {
    const { tiling, view } = await make();
    tiling.replace([pair(), second()]);
    tiling.activate(C.id);
    view.options.onLayout(split(second(), D.id, A.id, 'bottom'));
    expect(tiling.layouts.map(layoutIds)).toEqual([[C.id, D.id, A.id]]);
  });

  it('brings the group of a workspace into view, with or without moving focus', async () => {
    const { tiling, view } = await make();
    tiling.render(true);
    tiling.replace([pair(), second()]);
    expect(tiling.has(A.id)).toBe(true);
    expect(tiling.has(C.id)).toBe(false);
    tiling.activate(C.id);
    expect(tiling.layout).toEqual(second());
    expect(tiling.groupOf(A.id)).toEqual(pair());
    expect(tiling.groupOf('ws-ffffffff')).toBeNull();
    tiling.activate('ws-ffffffff');
    expect(tiling.layout).toEqual(second());
    tiling.select(B.id);
    expect(tiling.layout.focused).toBe(B.id);
    expect(tiling.layouts[1]).toEqual(second());
    expect(view.rendered.at(-1)?.focused).toBe(B.id);
  });

  it('resets only the group in view', async () => {
    const { tiling } = await make();
    tiling.replace([pair(), second()]);
    tiling.activate(C.id);
    tiling.reset();
    expect(tiling.layouts).toEqual([pair()]);
    expect(tiling.layout).toEqual(pair());
  });

  it('closes the panes of workspaces that are gone in every group', async () => {
    const { tiling, setWorkspaces } = await make();
    setWorkspaces([A, B, C, D]);
    tiling.replace([pair(), second()]);
    setWorkspaces([A, B, C]);
    tiling.workspacesChanged();
    expect(tiling.layouts).toEqual([pair()]);
  });
});

describe('duplicating', () => {
  it('asks the helper for a copy with a name nothing has, and adds it beside the original once listed', async () => {
    const { tiling, handlers, setWorkspaces } = await make();
    tiling.replace([pair()]);
    tiling.duplicate(A, 'here');
    expect(handlers.send).toHaveBeenCalledWith({ type: 'create', name: 'acme/app 2', windowId: 5, group: true, cwd: '/Users/me/acme' });
    tiling.workspacesChanged();
    expect(tiling.layout).toEqual(pair());
    const copy = makeWorkspace({ id: 'ws-00000009', name: 'acme/app 2', windowId: 5 });
    setWorkspaces([A, B, C, copy]);
    tiling.workspacesChanged();
    expect(tiling.layout.root).toMatchObject({ direction: 'column', children: [{ id: A.id }, { id: copy.id }, { id: B.id }] });
    expect(tiling.layout.focused).toBe(copy.id);
    // It is placed once.
    tiling.workspacesChanged();
    expect(handlers.openGrid).not.toHaveBeenCalled();
  });

  it('numbers a copy of a copy: "acme/app 2" becomes "acme/app 3"', async () => {
    const { tiling, handlers } = await make();
    tiling.duplicate({ ...A, name: 'acme/app 2' }, 'here');
    expect(handlers.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'create', name: 'acme/app 3' }));
  });

  it('hands a layout of the pair to the grid when asked for from outside any layout', async () => {
    const { tiling, handlers, setWorkspaces } = await make();
    tiling.duplicate(A, 'grid');
    const copy = makeWorkspace({ id: 'ws-00000009', name: 'acme/app 2' });
    setWorkspaces([A, B, C, copy]);
    tiling.workspacesChanged();
    expect(handlers.openGrid).toHaveBeenCalledWith(split(singleLayout(A.id), A.id, copy.id, 'right'));
    expect(tiling.layout).toEqual(emptyLayout());
  });

  it('does nothing more when there is no grid to hand it to', async () => {
    const { tiling, setWorkspaces } = await make({ openGrid: undefined });
    tiling.duplicate(A, 'grid');
    setWorkspaces([A, B, C, makeWorkspace({ id: 'ws-00000009', name: 'acme/app 2' })]);
    expect(() => tiling.workspacesChanged()).not.toThrow();
  });

  it('is asked for from a pane’s Duplicate button', async () => {
    const { view, handlers } = await make();
    view.options.onDuplicate(B.id);
    expect(handlers.send).toHaveBeenCalledWith(expect.objectContaining({ name: 'acme/api 2' }));
    view.options.onDuplicate('ws-ffffffff');
    expect(handlers.send).toHaveBeenCalledTimes(1);
  });

  it('does not wait for a copy when the helper is not connected', async () => {
    const { tiling, setWorkspaces } = await make({ send: vi.fn(() => false) });
    tiling.duplicate(A, 'here');
    setWorkspaces([A, B, C, makeWorkspace({ id: 'ws-00000009', name: 'acme/app 2' })]);
    tiling.workspacesChanged();
    expect(tiling.layout).toEqual(emptyLayout());
  });

  it('forgets a copy that never appeared, so a workspace made by hand with that name is not taken for it', async () => {
    vi.useFakeTimers();
    const { tiling, setWorkspaces } = await make();
    tiling.duplicate(A, 'here');
    vi.advanceTimersByTime(16_000);
    setWorkspaces([A, B, C, makeWorkspace({ id: 'ws-00000009', name: 'acme/app 2' })]);
    tiling.workspacesChanged();
    expect(tiling.layout).toEqual(emptyLayout());
  });
});

describe('workspaces leaving', () => {
  it('closes the panes of workspaces that are no longer listed, storing and reporting the change', async () => {
    const { tiling, handlers, setWorkspaces, stored } = await make();
    tiling.replace([split(pair(), B.id, C.id, 'bottom')]);
    handlers.onChange.mockClear();
    setWorkspaces([A, C]);
    tiling.workspacesChanged();
    expect(tiling.layout.root).toMatchObject({ children: [{ id: A.id }, { id: C.id }] });
    expect(handlers.onChange).toHaveBeenCalledTimes(1);
    expect(await stored()).toEqual([tiling.layout]);
  });

  it('does nothing while every pane’s workspace is listed', async () => {
    const { tiling, handlers } = await make();
    tiling.replace([pair()]);
    handlers.onChange.mockClear();
    tiling.workspacesChanged();
    expect(handlers.onChange).not.toHaveBeenCalled();
  });
});

describe('a replaced session', () => {
  it('has the pane showing it attach again', async () => {
    const { tiling, view } = await make();
    tiling.reattach(A.id);
    expect(view.reattached).toEqual([A.id]);
  });
});
