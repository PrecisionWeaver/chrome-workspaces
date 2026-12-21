import type { ITheme } from '@xterm/xterm';
import type { ShownStatus } from '../../../shared/workspaces/attention';
import {
  close,
  type Edge,
  edgeAt,
  emptyLayout,
  equalize,
  focus,
  focusNeighbour,
  type Layout,
  layoutIds,
  move,
  type Node as LayoutNode,
  resize,
  type Split,
  split,
} from '../../../shared/workspaces/layout';
import { connectSession, createSessionTerminal, type SessionTerminal, shiftEnterNewline, type SessionLink } from '../terminal/terminal-session';
import { isShortcut } from '../ui/dom';
import { keepFocus } from '../ui/focus';
import { PANE_DRAG, WORKSPACE_DRAG } from './drag-types';

/** How long a dropped connection waits before trying again; the same as the pop-out's. */
const RETRY_MS = 2000;

/** Ctrl+Alt+arrow moves focus between panes; ⌘⌥ arrows are Chrome's own tab switching. */
const NAVIGATION: Record<string, Edge> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'top', ArrowDown: 'bottom' };

/** How far one arrow press moves a divider, as a fraction of its split. */
const DIVIDER_STEP = 0.05;

/** The keys that move a divider, by the way its split runs; Home and End go as far as `resize` allows. */
const DIVIDER_KEYS: Record<Split['direction'], Record<string, number>> = {
  row: { ArrowLeft: -DIVIDER_STEP, ArrowRight: DIVIDER_STEP, Home: -1, End: 1 },
  column: { ArrowUp: -DIVIDER_STEP, ArrowDown: DIVIDER_STEP, Home: -1, End: 1 },
};

export interface TileViewOptions {
  /** Where the panes are drawn; it fills it. */
  container: HTMLElement;
  /** The edges a pane or workspace may be dropped on; the side panel only stacks, so it allows top and bottom. */
  edges?: readonly Edge[];
  /** What a header shows for a workspace, or for its shell; undefined while the helper has not listed it. */
  workspace(id: string): { name: string; status: ShownStatus; shell?: boolean } | undefined;
  /** Whether another pane fits; asked before a dragged workspace is added. */
  canAdd?(): boolean;
  /** A dragged workspace was refused because no other pane fits. */
  onCrowded?(id: string): void;
  /** The layout changed because of something done in the view. */
  onLayout(layout: Layout): void;
  /** A pane took focus, by being clicked into, typed in or reached from the keyboard. */
  onFocus(id: string): void;
  onDuplicate(id: string): void;
  /** A pane's Close was clicked, before it leaves the layout. */
  onClose?(id: string): void;
}

export interface TileView {
  readonly layout: Layout;
  /** Draws `layout`: panes for new workspaces are opened and attached, those that left are closed. */
  render(layout: Layout): void;
  /** Redraws each header's name and status. */
  refreshHeaders(): void;
  /** The helper replaced the workspace's session; its pane, if it has one, attaches to the new one. */
  reattach(id: string): void;
  /** Puts the keyboard in the focused pane's terminal. */
  focusTerminal(): void;
  setTheme(theme: ITheme): void;
}

interface Pane {
  id: string;
  el: HTMLElement;
  terminal: SessionTerminal;
  /** Opens the terminal and attaches; done once the pane is in the page, so xterm can measure it. */
  open(): void;
  /** Fits the terminal to the pane and tells the session its size. */
  refit(): void;
  reattach(): void;
  refresh(): void;
  setFocused(focused: boolean): void;
  hideDrop(): void;
  dispose(): void;
}

/** The structure of a tree without its sizes: while it stays the same, a redraw only changes sizes and no element moves. */
function shape(node: LayoutNode): string {
  return node.kind === 'leaf' ? node.id : `${node.direction === 'row' ? 'r' : 'c'}(${node.children.map(shape).join(',')})`;
}

const pathKey = (path: readonly number[]): string => path.join('.');

/** The share the first of a divider's two neighbours has of the pair, as a whole percentage, for a screen reader. */
function setDividerValue(bar: HTMLElement, sizes: readonly number[], index: number): void {
  const pair = sizes[index] + sizes[index + 1];
  bar.setAttribute('aria-valuenow', String(Math.round((sizes[index] / pair) * 100)));
}

function button(label: string, title: string, className: string): HTMLButtonElement {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = className;
  node.textContent = label;
  node.title = title;
  node.setAttribute('aria-label', title);
  return node;
}

/**
 * A layout drawn as nested splits, one terminal per pane, each attached to its workspace's session. It owns the
 * layout while it is showing: the host hands one in with `render`, and is told through `onLayout` of every change
 * made here (focus, dividers, closing a pane, dragging one onto another). A workspace has one pane at most, since
 * two views of one session would fight over its size.
 */
export function createTileView(options: TileViewOptions): TileView {
  const { container } = options;
  const panes = new Map<string, Pane>();
  /** Each split and pane element, by its path from the root, so a redraw that changes only sizes can find them. */
  const slots = new Map<string, HTMLElement>();
  /** Each divider, by its split's path and its index there, so a redraw that changes only sizes can update its value. */
  const bars = new Map<string, HTMLElement>();
  let layout: Layout = emptyLayout();
  let builtShape = '';
  let theme: ITheme | null = null;

  function commit(next: Layout): void {
    if (next === layout) return;
    layout = next;
    draw();
    options.onLayout(layout);
  }

  /** Focus moved to `id` by the user. */
  function takeFocus(id: string): void {
    const next = focus(layout, id);
    if (next === layout) return;
    layout = next;
    draw();
    options.onFocus(id);
    options.onLayout(layout);
  }

  function navigate(edge: Edge): void {
    const next = focusNeighbour(layout, edge);
    if (next === layout || next.focused === null) return;
    layout = next;
    draw();
    panes.get(next.focused)?.terminal.term.focus();
    options.onFocus(next.focused);
    options.onLayout(layout);
  }

  function createPane(id: string): Pane {
    const el = document.createElement('div');
    el.className = 'tile';
    const head = document.createElement('div');
    head.className = 'tile-head';
    head.draggable = true;
    const statusEl = document.createElement('span');
    statusEl.className = 'tile-status';
    statusEl.setAttribute('aria-hidden', 'true');
    const nameEl = document.createElement('span');
    nameEl.className = 'tile-name';
    const duplicate = button('⧉', 'Duplicate: a new workspace with the same setup, beside this one', 'tile-btn');
    const closeButton = button('×', 'Close this pane (the workspace keeps running)', 'tile-btn');
    head.append(statusEl, nameEl, duplicate, closeButton);
    const body = document.createElement('div');
    body.className = 'tile-term';
    const drop = document.createElement('div');
    drop.className = 'tile-drop';
    drop.hidden = true;
    el.append(head, body, drop);

    let link: SessionLink | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let opened = false;
    let disposed = false;

    const terminal = createSessionTerminal((message) => link?.send(message));
    const { term } = terminal;
    if (theme) term.options.theme = theme;
    term.attachCustomKeyEventHandler((event) => {
      // The palette's, the find box's and "focus the terminal" keys are the panel's own, so the terminal only declines them.
      if (isShortcut(event, 'k') || isShortcut(event, 'f') || isShortcut(event, 'i')) return false;
      const edge = event.ctrlKey && event.altKey && !event.metaKey && !event.shiftKey ? NAVIGATION[event.key] : undefined;
      if (edge) {
        if (event.type === 'keydown') navigate(edge);
        return false;
      }
      return shiftEnterNewline(event, (message) => link?.send(message));
    });

    // A pane that is hidden, or not yet laid out, has no size to fit to.
    const refit = (repaint = false): void => {
      if (opened && body.clientWidth > 0 && body.clientHeight > 0) terminal.refit(repaint);
    };
    const observer = new ResizeObserver(() => refit());

    function retry(notice: string): void {
      link = null;
      term.write(`\r\n\x1b[33m[${notice}]\x1b[0m\r\n`);
      // A pane that has gone clears this timer, so it never fires for one.
      timer = setTimeout(() => connect(true), RETRY_MS);
    }

    function connect(reconnecting = false): void {
      link = connectSession(id, terminal, {
        isCurrent: () => !disposed,
        onOpen() {
          // The helper replays the session's scrollback on attach, so what is on screen starts over.
          if (reconnecting) term.reset();
          refit(true);
          if (layout.focused === id) term.focus();
        },
        // The session ended (the shell exited), so the pane has nothing left to show.
        onMessage(message) {
          if (message.type === 'exit') commit(close(layout, id));
        },
        onDisconnect: () => retry('disconnected from helper — reconnecting'),
        onUnreachable: () => retry('could not reach the helper — retrying'),
      });
    }

    el.addEventListener('focusin', () => takeFocus(id));
    // On click, not on press: taking focus selects the workspace and redraws the panel, which would cancel a drag begun
    // from the header (and a right-click would take it too). A click does not happen when the press becomes a drag.
    head.addEventListener('click', () => takeFocus(id));
    duplicate.addEventListener('click', () => options.onDuplicate(id));
    closeButton.addEventListener('click', () => {
      options.onClose?.(id);
      commit(close(layout, id));
    });

    head.addEventListener('dragstart', (event) => {
      event.dataTransfer?.setData(PANE_DRAG, id);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    });
    head.addEventListener('dragend', () => {
      for (const pane of panes.values()) pane.hideDrop();
    });
    const carries = (event: DragEvent): boolean => {
      const types = [...(event.dataTransfer?.types ?? [])];
      return types.includes(PANE_DRAG) || types.includes(WORKSPACE_DRAG);
    };
    const edgeOf = (event: DragEvent): Edge => {
      const rect = el.getBoundingClientRect();
      return edgeAt(event.clientX - rect.left, event.clientY - rect.top, rect.width, rect.height, options.edges);
    };
    el.addEventListener('dragover', (event) => {
      if (!carries(event)) return;
      event.preventDefault();
      (event.dataTransfer as DataTransfer).dropEffect = 'move';
      drop.dataset.edge = edgeOf(event);
      drop.hidden = false;
    });
    el.addEventListener('dragleave', (event) => {
      if (!el.contains(event.relatedTarget as Node | null)) drop.hidden = true;
    });
    el.addEventListener('drop', (event) => {
      if (!carries(event)) return;
      event.preventDefault();
      drop.hidden = true;
      const edge = edgeOf(event);
      const pane = event.dataTransfer?.getData(PANE_DRAG);
      if (pane) return commit(move(layout, pane, id, edge));
      const workspace = event.dataTransfer?.getData(WORKSPACE_DRAG);
      if (!workspace) return;
      if (options.canAdd && !options.canAdd() && !layoutIds(layout).includes(workspace)) return options.onCrowded?.(workspace);
      commit(split(layout, id, workspace, edge));
    });

    return {
      id,
      el,
      terminal,
      open() {
        if (opened) return;
        opened = true;
        terminal.open(body);
        observer.observe(body);
        connect();
      },
      refit,
      reattach() {
        // A retry may be waiting, which would attach a second time.
        clearTimeout(timer);
        link?.close();
        connect(true);
      },
      refresh() {
        const info = options.workspace(id);
        nameEl.textContent = info?.name ?? id;
        head.title = info?.name ?? id;
        if (info?.status) statusEl.dataset.status = info.status;
        else delete statusEl.dataset.status;
        // A shell is not a workspace, so there is nothing to duplicate.
        duplicate.hidden = info?.shell === true;
      },
      setFocused(focused) {
        el.classList.toggle('focused', focused);
      },
      hideDrop() {
        drop.hidden = true;
      },
      dispose() {
        disposed = true;
        clearTimeout(timer);
        link?.close();
        link = null;
        observer.disconnect();
        term.dispose();
        el.remove();
      },
    };
  }

  /** Whether a split's dividers reach the outside of the panes at each end, rather than meeting a crossing divider partway. */
  function outerEnds(path: number[], direction: Split['direction']): [boolean, boolean] {
    let node = layout.root as LayoutNode;
    let start = true;
    let end = true;
    for (const i of path) {
      const parent = node as Split;
      if (parent.direction !== direction) {
        start &&= i === 0;
        end &&= i === parent.children.length - 1;
      }
      node = parent.children[i];
    }
    return [start, end];
  }

  function divider(parent: Split, path: number[], index: number, splitEl: HTMLElement): HTMLElement {
    const bar = document.createElement('div');
    bar.className = `tile-divider ${parent.direction} resizer ${parent.direction === 'row' ? 'vertical' : 'horizontal'}`;
    const [start, end] = outerEnds(path, parent.direction);
    bar.classList.toggle('outer-start', start);
    bar.classList.toggle('outer-end', end);
    bar.setAttribute('role', 'separator');
    // A row's divider is an upright line between panes side by side.
    bar.setAttribute('aria-orientation', parent.direction === 'row' ? 'vertical' : 'horizontal');
    bar.setAttribute('aria-label', parent.direction === 'row' ? 'Resize the panes either side' : 'Resize the panes above and below');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    setDividerValue(bar, parent.sizes, index);
    bar.tabIndex = 0;
    // So focus finds it again when a redraw builds the panes afresh.
    bar.dataset.focus = `divider:${pathKey(path)}:${index}`;
    bars.set(`${pathKey(path)}:${index}`, bar);
    bar.addEventListener('keydown', (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const delta = DIVIDER_KEYS[parent.direction][event.key];
      if (delta === undefined) return;
      event.preventDefault();
      // The same pure resize a drag uses, so the minimum holds and the host saves the layout the same way.
      commit(resize(layout, path, index, delta));
    });
    // Every pane of this split, not only the two beside the divider, gets the same share.
    bar.addEventListener('dblclick', () => commit(equalize(layout, path)));
    bar.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      bar.setPointerCapture?.(event.pointerId);
      const horizontal = parent.direction === 'row';
      const rect = splitEl.getBoundingClientRect();
      const total = horizontal ? rect.width : rect.height;
      if (total <= 0) return;
      const startAt = horizontal ? event.clientX : event.clientY;
      // Each move is measured from where the drag began, so a divider held at its limit does not drift from the pointer.
      const base = layout;
      const onMove = (moved: PointerEvent): void => {
        const at = horizontal ? moved.clientX : moved.clientY;
        commit(resize(base, path, index, (at - startAt) / total));
      };
      const onUp = (): void => {
        bar.removeEventListener('pointermove', onMove);
        bar.removeEventListener('pointerup', onUp);
        bar.removeEventListener('pointercancel', onUp);
      };
      bar.addEventListener('pointermove', onMove);
      bar.addEventListener('pointerup', onUp);
      bar.addEventListener('pointercancel', onUp);
    });
    return bar;
  }

  function build(node: LayoutNode, path: number[], size: number | null): HTMLElement {
    let element: HTMLElement;
    if (node.kind === 'leaf') element = (panes.get(node.id) as Pane).el;
    else {
      const splitEl = document.createElement('div');
      splitEl.className = `tile-split ${node.direction}`;
      node.children.forEach((child, i) => {
        if (i > 0) splitEl.append(divider(node, path, i - 1, splitEl));
        splitEl.append(build(child, [...path, i], node.sizes[i]));
      });
      element = splitEl;
    }
    element.style.flex = `${size ?? 1} 1 0px`;
    slots.set(pathKey(path), element);
    return element;
  }

  function applySizes(node: LayoutNode, path: number[]): void {
    if (node.kind === 'leaf') return;
    node.children.forEach((child, i) => {
      const slot = slots.get(pathKey([...path, i])) as HTMLElement;
      slot.style.flex = `${node.sizes[i]} 1 0px`;
      const bar = bars.get(`${pathKey(path)}:${i}`);
      if (bar) setDividerValue(bar, node.sizes, i);
      applySizes(child, [...path, i]);
    });
  }

  function draw(): void {
    const ids = layoutIds(layout);
    for (const [id, pane] of panes) {
      if (ids.includes(id)) continue;
      pane.dispose();
      panes.delete(id);
    }
    for (const id of ids) if (!panes.has(id)) panes.set(id, createPane(id));
    if (layout.root === null) {
      container.replaceChildren();
      slots.clear();
      bars.clear();
      builtShape = '';
    } else if (shape(layout.root) === builtShape) applySizes(layout.root, []);
    else {
      const root = layout.root;
      // A divider being moved from the keyboard is rebuilt with the rest, so focus is put back on its successor.
      keepFocus(container, () => {
        slots.clear();
        bars.clear();
        container.replaceChildren(build(root, [], null));
      });
      builtShape = shape(root);
    }
    for (const pane of panes.values()) {
      pane.open();
      pane.refresh();
      pane.setFocused(pane.id === layout.focused);
    }
  }

  // Another view (the side panel, a pop-out) may have shown a session at its own size; the last one in use sets it.
  window.addEventListener('focus', () => {
    for (const pane of panes.values()) pane.refit();
  });

  return {
    get layout() {
      return layout;
    },
    render(next) {
      layout = next;
      draw();
    },
    refreshHeaders() {
      for (const pane of panes.values()) pane.refresh();
    },
    reattach: (id) => panes.get(id)?.reattach(),
    focusTerminal() {
      if (layout.focused !== null) panes.get(layout.focused)?.terminal.term.focus();
    },
    setTheme(next) {
      theme = next;
      for (const pane of panes.values()) pane.terminal.term.options.theme = next;
    },
  };
}
