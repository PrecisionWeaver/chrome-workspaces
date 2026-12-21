// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Workspace } from '../../shared/protocol/workspace';
import { emptyLayout, type Layout, singleLayout, split } from '../../shared/workspaces/layout';
import { makeWorkspace } from '../testing/fixtures';

type TilingOptions = {
  container: HTMLElement;
  copyEdge: string;
  storageKey(): string;
  workspaces(): Workspace[];
  statuses(): Record<string, string>;
  send(message: unknown): boolean;
  onFocus(ws: Workspace): void;
  onChange(): void;
};
let options: TilingOptions;
const tiling = {
  layout: emptyLayout() as Layout,
  get layouts() {
    return tiling.layout.root ? [tiling.layout] : [];
  },
  render: vi.fn(),
  load: vi.fn(async () => {}),
  replace: vi.fn(),
  workspacesChanged: vi.fn(),
  refreshHeaders: vi.fn(),
  reattach: vi.fn(),
  setTheme: vi.fn(),
  add: vi.fn(),
};
vi.mock('./tiling/tiling', () => ({
  createTiling: (given: TilingOptions) => {
    options = given;
    return tiling;
  },
}));
let applyTheme: (theme: 'dark' | 'light') => void;
vi.mock('./app/appearance', () => ({ followAppearance: (apply: typeof applyTheme) => (applyTheme = apply) }));
const control = { send: vi.fn(() => true) };
let onControl: (message: unknown) => void;
vi.mock('./app/helper-client', () => ({
  connectControl: (handler: typeof onControl) => {
    onControl = handler;
    return control;
  },
}));
const select = vi.fn();
vi.mock('./background/selection', () => ({ select: (ws: Workspace) => select(ws) }));
let onLayout: (layouts: Layout[]) => void;
vi.mock('./tiling/layout-store', () => ({
  GRID_LAYOUT_KEY: 'layout:grid',
  onLayoutChange: (_key: string, listener: typeof onLayout) => (onLayout = listener),
}));
const menus: { x: number; y: number; items: { label: string; run: () => void; disabled?: boolean }[] }[] = [];
vi.mock('./ui/menu', () => ({
  menuItem: (label: string, run: () => void, extra: { disabled?: boolean } = {}) => ({ label, run, disabled: extra.disabled }),
  openMenu: (x: number, y: number, items: (typeof menus)[number]['items']) => void menus.push({ x, y, items }),
}));

const A = makeWorkspace({ id: 'ws-00000001', name: 'acme/app' });
const B = makeWorkspace({ id: 'ws-00000002', name: 'acme/api' });
const pair = (): Layout => split(singleLayout(A.id), A.id, B.id, 'right');

beforeEach(async () => {
  vi.resetModules();
  menus.length = 0;
  for (const fn of [
    tiling.render,
    tiling.load,
    tiling.replace,
    tiling.workspacesChanged,
    tiling.refreshHeaders,
    tiling.reattach,
    tiling.setTheme,
    tiling.add,
    control.send,
    select,
  ]) {
    fn.mockClear();
  }
  tiling.layout = emptyLayout();
  document.body.innerHTML = '<button id="add"></button><div id="empty"></div><div id="tiles"></div>';
  await import('./grid');
});

const state = (workspaces: Workspace[], statuses = {}, waiting = {}) => onControl({ type: 'state', workspaces, statuses, waiting });

describe('the grid page', () => {
  it('keeps its layout under the grid’s key, draws it and loads what was stored', () => {
    expect(options.storageKey()).toBe('layout:grid');
    expect(options.copyEdge).toBe('right');
    expect(options.container.id).toBe('tiles');
    expect(tiling.render).toHaveBeenCalledWith(true);
    expect(tiling.load).toHaveBeenCalledTimes(1);
  });

  it('follows the theme', () => {
    applyTheme('light');
    expect(tiling.setTheme).toHaveBeenCalledWith(expect.objectContaining({ background: expect.any(String) }));
  });

  it('sends requests to the helper over its control connection', () => {
    expect(options.send({ type: 'system' })).toBe(true);
    expect(control.send).toHaveBeenCalledWith({ type: 'system' });
  });

  it('selects the workspace of a pane that takes focus', () => {
    options.onFocus(B);
    expect(select).toHaveBeenCalledWith(B);
  });

  it('shows the hint only while there are no panes', () => {
    const emptyEl = document.getElementById('empty') as HTMLElement;
    tiling.layout = pair();
    options.onChange();
    expect(emptyEl.hidden).toBe(true);
    tiling.layout = emptyLayout();
    options.onChange();
    expect(emptyEl.hidden).toBe(false);
  });

  it('tells the layout when the helper lists workspaces, and keeps their names and statuses for it', () => {
    state([A, B], { [A.id]: 'working' });
    expect(options.workspaces()).toEqual([A, B]);
    expect(options.statuses()).toEqual({ [A.id]: 'working' });
    expect(tiling.workspacesChanged).toHaveBeenCalledTimes(1);
    expect(tiling.refreshHeaders).toHaveBeenCalledTimes(1);
    onControl({ type: 'system' });
    expect(tiling.workspacesChanged).toHaveBeenCalledTimes(1);
  });

  it('attaches a pane again when the helper replaces its session', () => {
    onControl({ type: 'sessionReset', id: A.id });
    expect(tiling.reattach).toHaveBeenCalledWith(A.id);
    expect(tiling.workspacesChanged).not.toHaveBeenCalled();
  });

  it('takes a layout the side panel hands it, and ignores its own echo', () => {
    onLayout([pair()]);
    expect(tiling.replace).toHaveBeenCalledWith([pair()]);
    expect(tiling.workspacesChanged).toHaveBeenCalledTimes(1);
    tiling.replace.mockClear();
    tiling.layout = pair();
    onLayout([pair()]);
    expect(tiling.replace).not.toHaveBeenCalled();
  });
});

describe('Add workspace', () => {
  const click = () => (document.getElementById('add') as HTMLElement).click();

  it('lists the workspaces that are not in the grid, and adds the one picked to the right of the focused pane', () => {
    state([A, B]);
    tiling.layout = singleLayout(A.id);
    click();
    expect(menus[0].items.map((item) => item.label)).toEqual(['acme/api']);
    menus[0].items[0].run();
    expect(tiling.add).toHaveBeenCalledWith(A.id, B.id, 'right');
  });

  it('adds to an empty grid with nothing to be beside', () => {
    state([A]);
    click();
    menus[0].items[0].run();
    expect(tiling.add).toHaveBeenCalledWith(null, A.id, 'right');
  });

  it('says so when every workspace is already there', () => {
    state([A]);
    tiling.layout = singleLayout(A.id);
    click();
    expect(menus[0].items).toHaveLength(1);
    expect(menus[0].items[0]).toMatchObject({ label: 'Every workspace is already here', disabled: true });
    menus[0].items[0].run();
  });
});
