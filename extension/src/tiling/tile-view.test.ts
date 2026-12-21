// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyLayout, type Layout, singleLayout, split } from '../../../shared/workspaces/layout';
import { flush } from '../../testing/flush';

/** xterm needs a real browser, so a recording stand-in takes its place; what matters here is how the view drives it. */
const terms: FakeTerminal[] = [];
class FakeTerminal {
  unicode = { activeVersion: '6' };
  cols = 80;
  rows = 24;
  options: { theme?: unknown } = {};
  written: string[] = [];
  opened: HTMLElement | null = null;
  resets = 0;
  focused = 0;
  disposed = false;
  keyHandler: ((event: KeyboardEvent) => boolean) | null = null;
  onDataListener: ((data: string) => void) | null = null;
  constructor() {
    terms.push(this);
  }
  loadAddon() {}
  attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) {
    this.keyHandler = handler;
  }
  open(element: HTMLElement) {
    this.opened = element;
  }
  reset() {
    this.resets++;
  }
  focus() {
    this.focused++;
  }
  dispose() {
    this.disposed = true;
  }
  onData(listener: (data: string) => void) {
    this.onDataListener = listener;
  }
  write(data: string) {
    this.written.push(data);
  }
}
const fits = vi.fn();
vi.mock('@xterm/xterm', () => ({ Terminal: FakeTerminal }));
vi.mock('@xterm/addon-unicode11', () => ({ Unicode11Addon: class {} }));
vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class {
    onContextLoss() {}
    dispose() {}
  },
}));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit = fits;
  },
}));

class FakeSocket {
  static instances: FakeSocket[] = [];
  static readonly OPEN = 1;
  readyState = 1;
  sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly path: string) {
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
  receive(message: object) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}
let helperResult: 'ok' | 'fail' = 'ok';
vi.mock('../app/helper-client', () => ({
  getHelper: vi.fn(() => (helperResult === 'ok' ? Promise.resolve({ token: 't', port: 1 }) : Promise.reject(new Error('down')))),
  openSocket: vi.fn((_helper: unknown, path: string) => new FakeSocket(path)),
}));

let observers: { callback: () => void; element: Element | null; disconnected: boolean }[];

beforeEach(() => {
  terms.length = 0;
  FakeSocket.instances = [];
  observers = [];
  helperResult = 'ok';
  fits.mockClear();
  document.body.innerHTML = '<div id="tiles"></div>';
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      entry: (typeof observers)[number];
      constructor(callback: () => void) {
        this.entry = { callback, element: null, disconnected: false };
        observers.push(this.entry);
      }
      observe(element: Element) {
        this.entry.element = element;
      }
      disconnect() {
        this.entry.disconnected = true;
      }
    },
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const A = 'ws-00000001';
const B = 'ws-00000002';
const C = 'ws-00000003';
const two = (): Layout => split(singleLayout(A), A, B, 'right');
const three = (): Layout => split(two(), B, C, 'bottom');

async function make(overrides: Record<string, unknown> = {}) {
  const { createTileView } = await import('./tile-view');
  const container = document.getElementById('tiles') as HTMLElement;
  const names: Record<string, { name: string; status: 'working' | 'idle' | 'needs_input' | null; shell?: boolean }> = {
    [A]: { name: 'acme/app', status: 'working' },
    [B]: { name: 'acme/api', status: null },
    [C]: { name: 'PROJ-123', status: 'idle' },
  };
  const handlers = { onLayout: vi.fn(), onFocus: vi.fn(), onDuplicate: vi.fn() };
  const view = createTileView({ container, workspace: (id) => names[id], ...handlers, ...overrides });
  return { view, container, names, ...handlers };
}
const tile = (container: HTMLElement, id: string) => container.querySelectorAll<HTMLElement>('.tile')[[A, B, C].indexOf(id)];
const sockets = () => FakeSocket.instances;

/** A drag event with the data transfer a browser would give it; happy-dom has none of its own. */
function dragEvent(type: string, data: Record<string, string>, point = { x: 0, y: 0 }) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y });
  const transfer = { types: Object.keys(data), getData: (key: string) => data[key] ?? '', setData: vi.fn(), effectAllowed: '', dropEffect: '' };
  Object.defineProperty(event, 'dataTransfer', { value: transfer });
  return { event, transfer };
}
const sized = (element: HTMLElement, width: number, height: number) => {
  element.getBoundingClientRect = () => ({ left: 0, top: 0, width, height, right: width, bottom: height, x: 0, y: 0, toJSON() {} }) as DOMRect;
};

describe('drawing a layout', () => {
  it('draws nothing for an empty layout', async () => {
    const { view, container } = await make();
    view.render(emptyLayout());
    expect(container.children).toHaveLength(0);
    expect(terms).toHaveLength(0);
  });

  it('draws a pane per workspace in nested splits, with a divider between neighbours', async () => {
    const { view, container } = await make();
    view.render(three());
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toBe('tile-split row');
    expect(root.querySelectorAll(':scope > .tile-divider')).toHaveLength(1);
    const column = root.querySelector(':scope > .tile-split.column') as HTMLElement;
    expect(column.querySelectorAll('.tile')).toHaveLength(2);
    expect(column.querySelectorAll(':scope > .tile-divider.column')).toHaveLength(1);
    // The panel's shared resize handle draws the line: upright between panes side by side, flat between stacked ones.
    expect(root.querySelector(':scope > .tile-divider.resizer.vertical')).not.toBeNull();
    expect(column.querySelector(':scope > .tile-divider.resizer.horizontal')).not.toBeNull();
    expect(container.querySelectorAll('.tile')).toHaveLength(3);
    expect(column.style.flex).toBe('0.5 1 0px');
  });

  it('marks which ends of a divider reach the outside of the panes, so its line can run through the padding', async () => {
    const { view, container } = await make();
    view.render(three());
    const root = container.querySelector(':scope > .tile-split > .tile-divider') as HTMLElement;
    expect([root.classList.contains('outer-start'), root.classList.contains('outer-end')]).toEqual([true, true]);
    // The stacked pair sits right of the upright divider, so its divider meets that one on the left.
    const nested = container.querySelector('.tile-split.column > .tile-divider') as HTMLElement;
    expect([nested.classList.contains('outer-start'), nested.classList.contains('outer-end')]).toEqual([false, true]);
  });

  it('opens each terminal in its pane and attaches it to its workspace’s session', async () => {
    const { view, container } = await make();
    view.render(two());
    await flush();
    expect(terms).toHaveLength(2);
    expect(terms[0].opened).toBe(tile(container, A).querySelector('.tile-term'));
    expect(sockets().map((s) => s.path)).toEqual([`/attach?session=${A}`, `/attach?session=${B}`]);
  });

  it('shows each header’s name and status, and follows changes', async () => {
    const { view, container, names } = await make();
    view.render(two());
    expect(tile(container, A).querySelector('.tile-name')?.textContent).toBe('acme/app');
    expect((tile(container, A).querySelector('.tile-status') as HTMLElement).dataset.status).toBe('working');
    expect((tile(container, B).querySelector('.tile-status') as HTMLElement).dataset.status).toBeUndefined();
    names[B] = { name: 'acme/api v2', status: 'needs_input' };
    names[A] = { name: 'acme/app', status: null };
    view.refreshHeaders();
    expect(tile(container, B).querySelector('.tile-name')?.textContent).toBe('acme/api v2');
    expect((tile(container, B).querySelector('.tile-status') as HTMLElement).dataset.status).toBe('needs_input');
    expect((tile(container, A).querySelector('.tile-status') as HTMLElement).dataset.status).toBeUndefined();
  });

  it('falls back to the id for a workspace the helper has not listed', async () => {
    const { view, container } = await make({ workspace: () => undefined });
    view.render(singleLayout(A));
    expect(tile(container, A).querySelector('.tile-name')?.textContent).toBe(A);
  });

  it('marks the focused pane', async () => {
    const { view, container } = await make();
    view.render(two());
    expect(tile(container, B).classList.contains('focused')).toBe(true);
    expect(tile(container, A).classList.contains('focused')).toBe(false);
  });

  it('only changes sizes when the structure is the same, so no pane moves', async () => {
    const { view, container } = await make();
    const layout = two();
    view.render(layout);
    const before = tile(container, A);
    const resized: Layout = {
      ...layout,
      root: { ...(layout.root as { kind: 'split'; direction: 'row'; sizes: number[]; children: never[] }), sizes: [0.25, 0.75] },
    };
    view.render(resized);
    expect(tile(container, A)).toBe(before);
    expect(before.style.flex).toBe('0.25 1 0px');
    expect(terms).toHaveLength(2);
  });

  it('closes the panes of workspaces that leave, and keeps those that stay attached', async () => {
    const { view, container } = await make();
    view.render(two());
    await flush();
    view.render(singleLayout(A));
    await flush();
    expect(terms[1].disposed).toBe(true);
    expect(terms[0].disposed).toBe(false);
    expect(sockets()[1].closed).toBe(true);
    expect(sockets()[0].closed).toBe(false);
    expect(container.querySelectorAll('.tile')).toHaveLength(1);
    expect(observers[1].disconnected).toBe(true);
    view.render(emptyLayout());
    expect(container.children).toHaveLength(0);
  });
});

describe('fitting', () => {
  it('fits a pane when it is resized, but not while it has no size', async () => {
    const { view, container } = await make();
    view.render(singleLayout(A));
    const body = tile(container, A).querySelector('.tile-term') as HTMLElement;
    observers[0].callback();
    expect(fits).not.toHaveBeenCalled();
    Object.defineProperty(body, 'clientWidth', { value: 400 });
    Object.defineProperty(body, 'clientHeight', { value: 300 });
    observers[0].callback();
    expect(fits).toHaveBeenCalledTimes(1);
  });
});

describe('attaching', () => {
  it('has the program draw the replayed screen afresh, with a size a row short before the real one', async () => {
    const { view, container } = await make();
    view.render(singleLayout(A));
    const body = tile(container, A).querySelector('.tile-term') as HTMLElement;
    Object.defineProperty(body, 'clientWidth', { value: 400 });
    Object.defineProperty(body, 'clientHeight', { value: 300 });
    await flush();
    sockets()[0].onopen?.();
    expect(
      sockets()[0]
        .sent.map((message) => JSON.parse(message))
        .filter((message) => message.type === 'resize'),
    ).toEqual([
      { type: 'resize', cols: 80, rows: 23 },
      { type: 'resize', cols: 80, rows: 24 },
    ]);
  });
});

describe('a replaced session', () => {
  it('attaches that pane to the new session with a clean screen, and leaves the others alone', async () => {
    const { view } = await make();
    view.render(two());
    await flush();
    view.reattach(A);
    await flush();
    expect(sockets().map((s) => s.path)).toEqual([`/attach?session=${A}`, `/attach?session=${B}`, `/attach?session=${A}`]);
    expect(sockets().map((s) => s.closed)).toEqual([true, false, false]);
    sockets()[2].onopen?.();
    expect(terms.map((term) => term.resets)).toEqual([1, 0]);
    view.reattach(C);
    await flush();
    expect(sockets()).toHaveLength(3);
  });

  it('takes the place of a retry that was waiting, so the pane attaches once', async () => {
    const { view } = await make();
    view.render(singleLayout(A));
    await flush();
    vi.useFakeTimers();
    sockets()[0].onclose?.();
    view.reattach(A);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sockets()).toHaveLength(2);
  });
});

describe('window focus', () => {
  it('refits every pane, as another view may have set the session’s size', async () => {
    const { view, container } = await make();
    view.render(two());
    for (const id of [A, B]) {
      const body = tile(container, id).querySelector('.tile-term') as HTMLElement;
      Object.defineProperty(body, 'clientWidth', { value: 400 });
      Object.defineProperty(body, 'clientHeight', { value: 300 });
    }
    await flush();
    const resizes = () => sockets().map((socket) => socket.sent.filter((message) => JSON.parse(message).type === 'resize').length);
    const before = resizes();
    window.dispatchEvent(new Event('focus'));
    expect(resizes().map((count, i) => count - before[i])).toEqual([1, 1]);
  });
});

describe('focus', () => {
  it('moves to a pane that is clicked into, and tells the host once', async () => {
    const { view, container, onFocus, onLayout } = await make();
    view.render(two());
    tile(container, A).dispatchEvent(new Event('focusin', { bubbles: true }));
    expect(view.layout.focused).toBe(A);
    expect(tile(container, A).classList.contains('focused')).toBe(true);
    expect(onFocus).toHaveBeenCalledWith(A);
    expect(onLayout).toHaveBeenCalledTimes(1);
    tile(container, A).dispatchEvent(new Event('focusin', { bubbles: true }));
    expect(onFocus).toHaveBeenCalledTimes(1);
  });

  it('moves to a pane whose header is clicked, but not when it is only pressed, so a drag from it is not interrupted', async () => {
    const { view, container, onFocus } = await make();
    view.render(two());
    const head = tile(container, A).querySelector('.tile-head') as HTMLElement;
    head.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    head.dispatchEvent(new Event('mousedown', { bubbles: true }));
    head.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    expect(onFocus).not.toHaveBeenCalled();
    head.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onFocus).toHaveBeenCalledWith(A);
  });

  it('puts the keyboard in the focused pane’s terminal', async () => {
    const { view } = await make();
    view.render(two());
    view.focusTerminal();
    expect(terms[1].focused).toBe(1);
    view.render(emptyLayout());
    view.focusTerminal();
  });

  it('takes the keyboard on attach only in the focused pane', async () => {
    const { view } = await make();
    view.render(two());
    await flush();
    sockets()[0].onopen?.();
    sockets()[1].onopen?.();
    expect(terms[0].focused).toBe(0);
    expect(terms[1].focused).toBe(1);
  });

  it('moves between panes with Ctrl+Alt and an arrow', async () => {
    const { view, onFocus, onLayout } = await make();
    view.render(two());
    const key = (init: KeyboardEventInit & { type?: string }) =>
      new KeyboardEvent(init.type ?? 'keydown', { key: 'ArrowLeft', ctrlKey: true, altKey: true, ...init });
    expect(terms[1].keyHandler?.(key({}))).toBe(false);
    expect(view.layout.focused).toBe(A);
    expect(terms[0].focused).toBe(1);
    expect(onFocus).toHaveBeenCalledWith(A);
    expect(onLayout).toHaveBeenCalledTimes(1);
    // The key coming back up, an edge with nothing beyond it, and the wrong modifiers do nothing.
    expect(terms[0].keyHandler?.(key({ type: 'keyup', key: 'ArrowRight' }))).toBe(false);
    expect(terms[0].keyHandler?.(key({ key: 'ArrowLeft' }))).toBe(false);
    expect(view.layout.focused).toBe(A);
    expect(terms[0].keyHandler?.(key({ key: 'ArrowRight', metaKey: true }))).toBe(true);
    expect(onFocus).toHaveBeenCalledTimes(1);
  });

  it('leaves the palette, find and focus keys to the panel, and turns Shift+Enter into a newline', async () => {
    const { view } = await make();
    view.render(singleLayout(A));
    await flush();
    const handler = terms[0].keyHandler as (event: KeyboardEvent) => boolean;
    for (const key of ['k', 'f', 'i']) expect(handler(new KeyboardEvent('keydown', { key, metaKey: true }))).toBe(false);
    expect(handler(new KeyboardEvent('keydown', { key: 'a' }))).toBe(true);
    expect(handler(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true }))).toBe(false);
    expect(sockets()[0].sent.map((m) => JSON.parse(m))).toContainEqual({ type: 'input', data: '\x1b\r' });
  });

  it('types into the session', async () => {
    const { view } = await make();
    view.render(singleLayout(A));
    await flush();
    terms[0].onDataListener?.('ls\r');
    expect(JSON.parse(sockets()[0].sent.at(-1) as string)).toEqual({ type: 'input', data: 'ls\r' });
  });
});

describe('header buttons', () => {
  it('Duplicate asks the host to duplicate that pane’s workspace', async () => {
    const { view, container, onDuplicate } = await make();
    view.render(two());
    (tile(container, A).querySelector('.tile-btn') as HTMLButtonElement).click();
    expect(onDuplicate).toHaveBeenCalledWith(A);
  });

  it('hides Duplicate on a shell’s pane, since a shell is not a workspace', async () => {
    const { view, container, names } = await make();
    names[`shell-${A}`] = { name: 'Terminal · acme/app', status: null, shell: true };
    view.render(split(singleLayout(A), A, `shell-${A}`, 'bottom'));
    const [claude, shell] = container.querySelectorAll<HTMLElement>('.tile');
    expect(claude.querySelector<HTMLButtonElement>('.tile-btn')?.hidden).toBe(false);
    expect(shell.querySelector<HTMLButtonElement>('.tile-btn')?.hidden).toBe(true);
  });

  it('Close removes the pane, closes its connection and tells the host', async () => {
    const onClose = vi.fn();
    const { view, container, onLayout } = await make({ onClose });
    view.render(two());
    await flush();
    (tile(container, A).querySelectorAll('.tile-btn')[1] as HTMLButtonElement).click();
    expect(onClose).toHaveBeenCalledWith(A);
    expect(view.layout).toEqual(singleLayout(B));
    expect(container.querySelectorAll('.tile')).toHaveLength(1);
    expect(sockets()[0].closed).toBe(true);
    expect(onLayout).toHaveBeenCalledWith(singleLayout(B));
  });

  it('closes a pane whose session ends', async () => {
    const { view, container } = await make();
    view.render(two());
    await flush();
    sockets()[0].receive({ type: 'exit' });
    sockets()[1].receive({ type: 'uploaded', name: 'x', path: '/tmp/x' });
    expect(view.layout).toEqual(singleLayout(B));
    expect(container.querySelectorAll('.tile')).toHaveLength(1);
  });
});

describe('dividers', () => {
  function drag(container: HTMLElement, from: number, to: number, size = { width: 1000, height: 500 }) {
    const bar = container.querySelector('.tile-divider') as HTMLElement;
    sized(bar.parentElement as HTMLElement, size.width, size.height);
    bar.dispatchEvent(new MouseEvent('pointerdown', { clientX: from, clientY: from, bubbles: true, cancelable: true }));
    bar.dispatchEvent(new MouseEvent('pointermove', { clientX: to, clientY: to, bubbles: true }));
    return bar;
  }

  it('moves with the pointer, as a fraction of the split, and tells the host', async () => {
    const { view, container, onLayout } = await make();
    view.render(two());
    const bar = drag(container, 500, 600);
    const sizes = (view.layout.root as { sizes: number[] }).sizes;
    expect(sizes[0]).toBeCloseTo(0.6);
    expect(sizes[1]).toBeCloseTo(0.4);
    expect(tile(container, A).style.flex).toContain('0.6');
    expect(onLayout).toHaveBeenCalled();
    // Further moves are measured from where the drag began.
    bar.dispatchEvent(new MouseEvent('pointermove', { clientX: 400, bubbles: true }));
    expect((view.layout.root as { sizes: number[] }).sizes[0]).toBeCloseTo(0.4);
    bar.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    bar.dispatchEvent(new MouseEvent('pointermove', { clientX: 900, bubbles: true }));
    expect((view.layout.root as { sizes: number[] }).sizes[0]).toBeCloseTo(0.4);
  });

  it('measures a stacked split by height, and stops when the drag is cancelled', async () => {
    const { view, container } = await make();
    view.render(split(singleLayout(A), A, B, 'bottom'));
    const bar = drag(container, 250, 300, { width: 1000, height: 500 });
    expect((view.layout.root as { sizes: number[] }).sizes[0]).toBeCloseTo(0.6);
    bar.dispatchEvent(new MouseEvent('pointercancel', { bubbles: true }));
    bar.dispatchEvent(new MouseEvent('pointermove', { clientY: 450, bubbles: true }));
    expect((view.layout.root as { sizes: number[] }).sizes[0]).toBeCloseTo(0.6);
  });

  it('does not report a drag that leaves the divider where it was', async () => {
    const { view, container, onLayout } = await make();
    view.render(two());
    drag(container, 500, 500);
    expect(onLayout).not.toHaveBeenCalled();
  });

  it('ignores a divider with no size to measure against', async () => {
    const { view, container, onLayout } = await make();
    view.render(two());
    const bar = drag(container, 500, 600, { width: 0, height: 0 });
    expect(onLayout).not.toHaveBeenCalled();
    expect(bar).toBeTruthy();
  });
});

describe('double-clicking a divider', () => {
  const doubleClick = (bar: Element) => bar.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  const leaf = (id: string) => ({ kind: 'leaf' as const, id });

  it.each(['row', 'column'] as const)('evens out every pane of a %s, not only the two beside it, and tells the host', async (direction) => {
    const { view, container, onLayout } = await make();
    view.render({ root: { kind: 'split', direction, sizes: [0.6, 0.3, 0.1], children: [leaf(A), leaf(B), leaf(C)] }, focused: A });
    const bars = container.querySelectorAll('.tile-divider');
    doubleClick(bars[1]);
    expect((view.layout.root as { sizes: number[] }).sizes).toEqual([1 / 3, 1 / 3, 1 / 3]);
    expect(onLayout).toHaveBeenLastCalledWith(view.layout);
    expect(bars[0].getAttribute('aria-valuenow')).toBe('50');
    // Already even, so there is nothing to report.
    onLayout.mockClear();
    doubleClick(bars[0]);
    expect(onLayout).not.toHaveBeenCalled();
  });

  it('leaves the split around a nested one as it was', async () => {
    const { view, container } = await make();
    const column = { kind: 'split' as const, direction: 'column' as const, sizes: [0.9, 0.1], children: [leaf(B), leaf(C)] };
    view.render({ root: { kind: 'split', direction: 'row', sizes: [0.7, 0.3], children: [leaf(A), column] }, focused: A });
    doubleClick(container.querySelector('.tile-divider.column') as Element);
    expect(view.layout.root).toMatchObject({ sizes: [0.7, 0.3], children: [leaf(A), { sizes: [0.5, 0.5] }] });
  });
});

describe('dividers from the keyboard', () => {
  const press = (bar: HTMLElement, key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    bar.dispatchEvent(event);
    return event;
  };
  const sizes = (layout: Layout) => (layout.root as { sizes: number[] }).sizes;

  it('can be focused, and says which way it runs and how much the first pane has', async () => {
    const { view, container } = await make();
    view.render(three());
    const [root, nested] = [...container.querySelectorAll<HTMLElement>('.tile-divider')];
    expect(root.tabIndex).toBe(0);
    expect(root.getAttribute('aria-orientation')).toBe('vertical');
    expect(nested.getAttribute('aria-orientation')).toBe('horizontal');
    expect(root.getAttribute('aria-valuenow')).toBe('50');
    expect(root.getAttribute('aria-valuemin')).toBe('0');
    expect(root.getAttribute('aria-valuemax')).toBe('100');
    expect(root.getAttribute('aria-label')).toBeTruthy();
  });

  it('moves 5% per arrow press across a side-by-side split, keeping focus, and tells the host', async () => {
    const { view, container, onLayout } = await make();
    view.render(two());
    const bar = container.querySelector('.tile-divider') as HTMLElement;
    bar.focus();
    expect(press(bar, 'ArrowRight').defaultPrevented).toBe(true);
    expect(sizes(view.layout)[0]).toBeCloseTo(0.55);
    expect(onLayout).toHaveBeenLastCalledWith(view.layout);
    expect(bar.getAttribute('aria-valuenow')).toBe('55');
    expect(tile(container, A).style.flex).toContain('0.55');
    press(bar, 'ArrowLeft');
    press(bar, 'ArrowLeft');
    expect(sizes(view.layout)[0]).toBeCloseTo(0.45);
    expect(document.activeElement).toBe(bar);
    // Up and Down are for a stacked split, and modified arrows are left to Chrome and the panel.
    onLayout.mockClear();
    expect(press(bar, 'ArrowUp').defaultPrevented).toBe(false);
    press(bar, 'ArrowRight', { altKey: true });
    press(bar, 'ArrowRight', { metaKey: true });
    expect(onLayout).not.toHaveBeenCalled();
  });

  it('moves a stacked divider with Up and Down, and Home and End take it to its limits', async () => {
    const { view, container, onLayout } = await make();
    view.render(split(singleLayout(A), A, B, 'bottom'));
    const bar = container.querySelector('.tile-divider') as HTMLElement;
    press(bar, 'ArrowDown');
    expect(sizes(view.layout)[0]).toBeCloseTo(0.55);
    press(bar, 'ArrowUp');
    expect(sizes(view.layout)[0]).toBeCloseTo(0.5);
    expect(press(bar, 'ArrowLeft').defaultPrevented).toBe(false);
    press(bar, 'End');
    expect(sizes(view.layout)[0]).toBeCloseTo(0.9);
    expect(bar.getAttribute('aria-valuenow')).toBe('90');
    // At the limit a press changes nothing, so nothing is reported.
    onLayout.mockClear();
    press(bar, 'ArrowDown');
    expect(onLayout).not.toHaveBeenCalled();
    press(bar, 'Home');
    expect(sizes(view.layout)[0]).toBeCloseTo(0.1);
  });

  it('moves a nested divider in its own split, measured against the pair either side of it', async () => {
    const { view, container } = await make();
    view.render(three());
    const nested = container.querySelectorAll<HTMLElement>('.tile-divider')[1];
    press(nested, 'ArrowDown');
    const column = (view.layout.root as { children: Layout['root'][] }).children[1] as { sizes: number[] };
    expect(column.sizes[0]).toBeCloseTo(0.55);
    expect(sizes(view.layout)[0]).toBeCloseTo(0.5);
    expect(nested.getAttribute('aria-valuenow')).toBe('55');
  });

  it('keeps focus on the divider when the panes are drawn again around it', async () => {
    const { view, container } = await make();
    view.render(two());
    (container.querySelector('.tile-divider') as HTMLElement).focus();
    view.render(three());
    const root = container.querySelector(':scope > .tile-split > .tile-divider') as HTMLElement;
    expect(document.activeElement).toBe(root);
  });
});

describe('dragging panes and workspaces', () => {
  const setup = async (overrides: Record<string, unknown> = {}) => {
    const made = await make(overrides);
    made.view.render(three());
    for (const id of [A, B, C]) sized(tile(made.container, id), 100, 100);
    return made;
  };

  it('starts a drag with the pane’s workspace', async () => {
    const { container } = await setup();
    const { event, transfer } = dragEvent('dragstart', {});
    tile(container, A).querySelector('.tile-head')?.dispatchEvent(event);
    expect(transfer.setData).toHaveBeenCalledWith('application/x-cw-pane', A);
    expect(transfer.effectAllowed).toBe('move');
    tile(container, A)
      .querySelector('.tile-head')
      ?.dispatchEvent(new Event('dragstart', { bubbles: true }));
  });

  it('shows where a dragged pane would land and hides it again', async () => {
    const { container } = await setup();
    const over = dragEvent('dragover', { 'application/x-cw-pane': A }, { x: 90, y: 50 });
    tile(container, B).dispatchEvent(over.event);
    const overlay = tile(container, B).querySelector('.tile-drop') as HTMLElement;
    expect(over.event.defaultPrevented).toBe(true);
    expect(overlay.hidden).toBe(false);
    expect(overlay.dataset.edge).toBe('right');
    tile(container, B).dispatchEvent(dragEvent('dragleave', {}).event);
    expect(overlay.hidden).toBe(true);
    tile(container, B).dispatchEvent(over.event);
    tile(container, A)
      .querySelector('.tile-head')
      ?.dispatchEvent(new Event('dragend', { bubbles: true }));
    expect(overlay.hidden).toBe(true);
  });

  it('keeps the overlay while the pointer moves over the pane’s own children', async () => {
    const { container } = await setup();
    tile(container, B).dispatchEvent(dragEvent('dragover', { 'application/x-cw-pane': A }, { x: 90, y: 50 }).event);
    const leave = dragEvent('dragleave', {});
    Object.defineProperty(leave.event, 'relatedTarget', { value: tile(container, B).querySelector('.tile-term') });
    tile(container, B).dispatchEvent(leave.event);
    expect((tile(container, B).querySelector('.tile-drop') as HTMLElement).hidden).toBe(false);
  });

  it('ignores drags that carry neither a pane nor a workspace', async () => {
    const { container, onLayout } = await setup();
    const over = dragEvent('dragover', { Files: '' });
    tile(container, B).dispatchEvent(over.event);
    expect(over.event.defaultPrevented).toBe(false);
    const drop = dragEvent('drop', { Files: '' });
    tile(container, B).dispatchEvent(drop.event);
    expect(drop.event.defaultPrevented).toBe(false);
    expect(onLayout).not.toHaveBeenCalled();
  });

  it('moves a pane onto another’s nearest edge', async () => {
    const { view, container, onLayout } = await setup();
    const drop = dragEvent('drop', { 'application/x-cw-pane': A }, { x: 50, y: 5 });
    tile(container, C).dispatchEvent(drop.event);
    expect(drop.event.defaultPrevented).toBe(true);
    // Closing A leaves B over C, and A then joins that column rather than nesting another.
    expect(view.layout.root).toMatchObject({ kind: 'split', direction: 'column', children: [{ id: B }, { id: A }, { id: C }] });
    expect(view.layout.focused).toBe(A);
    expect(onLayout).toHaveBeenCalledTimes(1);
  });

  it('adds a dragged workspace beside the pane it is dropped on, within the edges allowed', async () => {
    const D = 'ws-00000004';
    const { view, container } = await setup({ edges: ['top', 'bottom'] });
    tile(container, A).dispatchEvent(dragEvent('drop', { 'application/x-cw-workspace': D }, { x: 95, y: 40 }).event);
    expect(JSON.stringify(view.layout.root)).toContain(D);
    expect(view.layout.root).toMatchObject({ children: [{ kind: 'split', direction: 'column', children: [{ id: D }, { id: A }] }, expect.anything()] });
  });

  it('refuses a dragged workspace when no other pane fits, but not one that is already open', async () => {
    const D = 'ws-00000004';
    const onCrowded = vi.fn();
    const { view, container, onLayout } = await setup({ canAdd: () => false, onCrowded });
    tile(container, A).dispatchEvent(dragEvent('drop', { 'application/x-cw-workspace': D }).event);
    expect(onCrowded).toHaveBeenCalledWith(D);
    expect(JSON.stringify(view.layout.root)).not.toContain(D);
    tile(container, A).dispatchEvent(dragEvent('drop', { 'application/x-cw-workspace': B }).event);
    expect(view.layout.focused).toBe(B);
    expect(onLayout).toHaveBeenCalledTimes(1);
  });

  it('refuses quietly when no one is listening for crowding', async () => {
    const { view, container } = await setup({ canAdd: () => false });
    tile(container, A).dispatchEvent(dragEvent('drop', { 'application/x-cw-workspace': 'ws-00000004' }).event);
    expect(layoutIds(view.layout)).toEqual([A, B, C]);
  });

  it('does nothing when a pane is dropped on itself', async () => {
    const { container, onLayout } = await setup();
    tile(container, A).dispatchEvent(dragEvent('drop', { 'application/x-cw-pane': A }, { x: 50, y: 50 }).event);
    expect(onLayout).not.toHaveBeenCalled();
  });

  it('ignores a drag that has no data transfer at all', async () => {
    const { container, onLayout } = await setup();
    const over = new MouseEvent('dragover', { bubbles: true, cancelable: true });
    tile(container, A).dispatchEvent(over);
    tile(container, A).dispatchEvent(new MouseEvent('drop', { bubbles: true, cancelable: true }));
    expect(over.defaultPrevented).toBe(false);
    expect(onLayout).not.toHaveBeenCalled();
  });

  it('ignores a drop that carries an empty id', async () => {
    const { container, onLayout } = await setup();
    tile(container, A).dispatchEvent(dragEvent('drop', { 'application/x-cw-workspace': '' }).event);
    expect(onLayout).not.toHaveBeenCalled();
  });
});

describe('connection', () => {
  it('tries again after the helper drops the connection, clearing the screen when it is back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { view } = await make();
    view.render(singleLayout(A));
    await vi.advanceTimersByTimeAsync(0);
    sockets()[0].onclose?.();
    expect(terms[0].written.join('')).toContain('disconnected from helper');
    await vi.advanceTimersByTimeAsync(2000);
    expect(sockets()).toHaveLength(2);
    sockets()[1].onopen?.();
    expect(terms[0].resets).toBe(1);
  });

  it('tries again when the helper cannot be reached', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    helperResult = 'fail';
    const { view } = await make();
    view.render(singleLayout(A));
    await vi.advanceTimersByTimeAsync(0);
    expect(terms[0].written.join('')).toContain('could not reach the helper');
    helperResult = 'ok';
    await vi.advanceTimersByTimeAsync(2000);
    expect(sockets()).toHaveLength(1);
  });

  it('does not try again once its pane has gone', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { view } = await make();
    view.render(singleLayout(A));
    await vi.advanceTimersByTimeAsync(0);
    const first = sockets()[0];
    first.onclose?.();
    view.render(emptyLayout());
    await vi.advanceTimersByTimeAsync(5000);
    expect(sockets()).toHaveLength(1);
  });

  it('does not write a notice for a connection that drops after its pane has gone', async () => {
    const { view } = await make();
    view.render(singleLayout(A));
    await flush();
    const dropped = terms[0];
    // The pane is disposed while the link's own close is still to be reported.
    view.render(emptyLayout());
    sockets()[0].onclose?.();
    expect(dropped.written).toEqual([]);
  });
});

describe('theme', () => {
  it('applies to open panes and to panes opened later', async () => {
    const { view } = await make();
    view.render(singleLayout(A));
    const theme = { background: '#000' };
    view.setTheme(theme);
    expect(terms[0].options.theme).toBe(theme);
    view.render(two());
    expect(terms[1].options.theme).toBe(theme);
  });
});

import { layoutIds } from '../../../shared/workspaces/layout';
