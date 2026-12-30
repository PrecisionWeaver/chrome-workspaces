import { attentionCounts, describeWaiting, shownStatus, statusLabel } from '../../../shared/workspaces/attention';
import { nextIndex } from '../../../shared/lib/keynav';
import { filterList, type ListRow } from '../../../shared/workspaces/list-filter';
import type { ControlToClient, ControlToHelper } from '../../../shared/protocol/protocol';
import { type HistoryEntry, type WaitingOn, type Workspace, type WorkspaceStatus, WORKSPACE_COLORS } from '../../../shared/protocol/workspace';
import { describeRun, type LoopRun, runStep } from '../../../shared/workspaces/loops';
import { $, caret, confirmButton, createArming, el, icon } from '../ui/dom';
import { keepFocus } from '../ui/focus';
import { slide } from '../ui/motion';
import { closeMenu, menuItem, openMenu } from '../ui/menu';
import { createWorkspaceDrag } from './workspace-drag';
import { startRename } from './workspace-rename';
import { createWorkspaceSelection } from './workspace-selection';

// An archive button asks twice; the first click disarms after this long.
const ARM_MS = 3000;
// The workspaces whose nested workspaces are folded away, kept across panel loads.
const FOLDED_KEY = 'foldedParents';

export interface WorkspaceListOptions {
  send(message: ControlToHelper): void;
  /** The panel owns this data: the terminal, the picker and the palette read it too. */
  state(): {
    workspaces: Workspace[];
    statuses: Record<string, WorkspaceStatus>;
    waiting: Record<string, WaitingOn>;
    history: HistoryEntry[];
    /** The loops running, by workspace id. */
    loopRuns: Record<string, LoopRun>;
    /** Whether a workspace that picks no Code Mode starts in it. */
    codeModeDefault: boolean;
  };
  /** The workspace this window is showing. */
  current(): Workspace | undefined;
  windowId(): number | undefined;
  ticketLink(ticket: string | null): string | null;
  /** Shows a workspace: its window, its tab group, its terminal. */
  open(ws: Workspace): void;
  /** Opens a login shell in the workspace's directory, beside its claude. */
  openShell(ws: Workspace): void;
  /** Opens the workspace's terminal in a window of its own. */
  popOut(ws: Workspace): void;
  /** Makes a copy of the workspace (same directory, model and settings, a new session) and shows it beside the original. */
  duplicate(ws: Workspace): void;
  /** Shows the workspace in a pane on `edge` of the one in view. */
  showBeside(ws: Workspace, edge: 'bottom' | 'right'): void;
  /** The current workspace was clicked again: close whatever view covers its terminal. */
  onReselect(): void;
  /** A drag moved a workspace; the panel keeps the new order until the helper confirms it. */
  reorder(next: Workspace[]): void;
}

export interface WorkspaceList {
  render(): void;
  /** The helper's answer to `listSessions`: a menu of earlier conversations to resume. */
  showSessions(message: Extract<ControlToClient, { type: 'sessions' }>): void;
  /** Brings an archived workspace back, into this window as a tab group when it already holds one, resuming `sessionId` when given. */
  restore(entry: HistoryEntry, sessionId?: string): void;
}

/** The workspace list in the side panel: rows, filter, archived workspaces, context menu, drag to reorder and rename. */
export function createWorkspaceList(options: WorkspaceListOptions): WorkspaceList {
  const listEl = $<HTMLUListElement>('workspaces');
  // Chrome's tab group colors by group id, shown on the badges of workspaces that have a group.
  const groupColors = new Map<number, string>();

  async function loadGroupColors(): Promise<void> {
    groupColors.clear();
    for (const group of await chrome.tabGroups.query({})) groupColors.set(group.id, group.color);
    renderList();
  }

  // While a name is being edited or a workspace dragged the list isn't redrawn (status updates
  // arrive constantly and would discard the input or the drag); it catches up when that ends.
  let editing = false;
  const drag = createWorkspaceDrag({
    workspaces: () => options.state().workspaces,
    reorder: (next) => options.reorder(next),
    move: (id, index) => options.send({ type: 'move', id, index }),
    // A dragged row carries drag marks of its own, so the rows are all drawn afresh.
    onEnd: () => redrawAll(),
  });
  // Archiving asks twice; the first click stays armed through the state updates that redraw the list.
  // The first click repaints its button in place, so disarming draws every row afresh rather than trusting what was drawn.
  const arming = createArming(() => redrawAll(), ARM_MS);

  // The workspaces picked with ⌘ or Shift, which the right-click menu then acts on together.
  const selection = createWorkspaceSelection();
  /** Marks the selected rows in place, so picking one does not draw its row again. */
  function paintSelection(): void {
    for (const row of listEl.querySelectorAll<HTMLElement>('.ws[data-id]:not(.closed)')) {
      const on = selection.has(row.dataset.id as string);
      if (row.classList.contains('selected') === on) continue;
      row.classList.toggle('selected', on);
      if (on) row.setAttribute('aria-description', 'Selected');
      else row.removeAttribute('aria-description');
    }
  }
  function clearSelection(anchor?: string): void {
    selection.clear(anchor);
    paintSelection();
  }

  // Parents whose nested workspaces are folded away.
  const folded = new Set<string>();
  void chrome.storage.local.get(FOLDED_KEY).then((stored) => {
    const ids = (stored as { [FOLDED_KEY]?: unknown })[FOLDED_KEY];
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string') folded.add(id);
    if (folded.size) renderList();
  });
  function toggleFold(id: string): void {
    if (!folded.delete(id)) folded.add(id);
    // A parent that is gone is not kept.
    const ids = new Set(options.state().workspaces.map((ws) => ws.id));
    void chrome.storage.local.set({ [FOLDED_KEY]: [...folded].filter((kept) => ids.has(kept)) });
    renderList();
  }

  const listSearch = $<HTMLInputElement>('list-search');
  let closedOpen = false;
  listSearch.addEventListener('input', renderList);
  listSearch.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    listSearch.value = '';
    renderList();
  });

  // Every hook event can send a state message, several a second while subagents run, and most change one row or none.
  // Each row is kept with what it was drawn from, and only a row whose inputs differ is built again.
  let drawn = new Map<string, { key: string; row: HTMLLIElement }>();
  let drawnCounts = '';

  /** Draws every row anew, for when a row's element was changed in place (a drag's marks, a rename's box). */
  function redrawAll(): void {
    drawn = new Map();
    renderList();
  }

  function renderList(): void {
    const { workspaces, statuses, waiting: wanted, history, loopRuns } = options.state();
    const counts = attentionCounts(
      statuses,
      wanted,
      workspaces.map((ws) => ws.id),
    );
    const countsKey = `${counts.needs_input} ${counts.finished}`;
    if (countsKey !== drawnCounts) {
      drawnCounts = countsKey;
      const notices = [
        { status: 'needs_input', count: counts.needs_input, word: counts.needs_input === 1 ? 'needs you' : 'need you' },
        { status: 'finished', count: counts.finished, word: 'finished' },
      ].filter(({ count }) => count > 0);
      const title = $<HTMLSpanElement>('list-title');
      title.replaceChildren(
        ...notices.map(({ status, count, word }) => {
          const notice = el('span', '', 'notice');
          notice.dataset.status = status;
          // The count and the words are apart so a narrow list can show the count alone.
          notice.append(el('span', String(count), 'count'), el('span', ` ${word}`, 'word'));
          return notice;
        }),
      );
      title.title = notices.map(({ count, word }) => `${count} ${word}`).join(', ');
    }
    if (editing || drag.active) return;
    // A filter box earns its room once the list is long enough to need one.
    const hideSearch = workspaces.length < 5 && listSearch.value === '';
    if (listSearch.hidden !== hideSearch) listSearch.hidden = hideSearch;
    const here = options.current();
    const next = new Map<string, { key: string; row: HTMLLIElement }>();
    /** The row drawn last time for `id` when it was drawn from the same `inputs`, else a new one from `build`. */
    const reuse = (id: string, inputs: unknown, build: () => HTMLLIElement): HTMLLIElement => {
      const key = JSON.stringify(inputs);
      const old = drawn.get(id);
      const kept = old && old.key === key ? old.row : null;
      const row = kept ?? build();
      // Followed across redraws, so a row that moves is seen moving; a kept row has its key already.
      if (!kept) row.dataset.flip = id;
      next.set(id, { key, row });
      return row;
    };
    const listed = filterList(workspaces, statuses, listSearch.value, wanted, folded);
    selection.show(listed.map(({ ws }) => ws.id));
    const rows = listed.map((row) => {
      const { ws, number, nested, children } = row;
      // Everything workspaceRow reads; a row's listeners use only these and the live state.
      const inputs = [
        ws,
        nested ? null : number,
        nested,
        children,
        children > 0 && folded.has(ws.id),
        ws.id === here?.id,
        statuses[ws.id] ?? null,
        wanted[ws.id] ?? null,
        ws.groupId === null ? null : (groupColors.get(ws.groupId) ?? null),
        loopRuns[ws.id] ?? null,
        arming.isArmed(`remove:${ws.id}`),
      ];
      return reuse(`ws:${ws.id}`, inputs, () => workspaceRow(row, here));
    });
    // Archived workspaces, kept so one can be brought back with its conversation.
    const closed = history.filter((entry) => !listSearch.value.trim() || entry.name.toLowerCase().includes(listSearch.value.trim().toLowerCase()));
    if (closed.length)
      rows.push(reuse('archived', [closed.length, closedOpen, !!listSearch.value.trim(), arming.isArmed('forgetAll')], () => archivedToggle(closed.length)));
    if (closed.length && (closedOpen || listSearch.value.trim()))
      rows.push(...closed.map((entry) => reuse(`closed:${entry.id}`, entry, () => closedRow(entry))));
    if (rows.length === 0) {
      const text = listSearch.value ? 'No workspace matches' : 'No workspaces yet';
      rows.push(
        reuse('empty', text, () => {
          const empty = el('li', text, 'list-empty');
          return empty;
        }),
      );
    }
    drawn = next;
    const children = listEl.children;
    const same = children.length === rows.length && rows.every((row, i) => children[i] === row);
    // Status updates redraw the list constantly; a row being navigated to, or a button waiting for its second press, must keep focus through that.
    // Rows are put in place one by one, so a row that is kept is moved at most, never rebuilt.
    const place = () =>
      keepFocus(listEl, () => {
        // Rows that go are taken out first, so the rows after a replaced one stay where they are.
        const kept = new Set<Node>(rows);
        for (const node of [...listEl.childNodes]) if (!kept.has(node)) node.remove();
        rows.forEach((row, i) => {
          const at = listEl.childNodes[i];
          if (at !== row) listEl.insertBefore(row, at ?? null);
        });
      });
    // Rows slide to a new order and a new one fades in; not while filtering, where every key press would set the list moving.
    if (!same) listSearch.value ? place() : slide(listEl, place);
    paintSelection();
    // One row is a tab stop (the current one, else the first), and the arrow keys move among the rest.
    const stops = [...listEl.querySelectorAll<HTMLElement>('.ws[data-id]')];
    const stop = stops.find((row) => row.classList.contains('current')) ?? stops[0];
    for (const row of stops) {
      const tabIndex = row === stop ? 0 : -1;
      if (row.tabIndex !== tabIndex) row.tabIndex = tabIndex;
    }
  }

  /** The item over the `count` archived workspaces, which opens and closes them. */
  function archivedToggle(count: number): HTMLLIElement {
    const toggle = el('li', '', 'archived-toggle');
    // The item stays a list item; the button in it opens and closes the archived workspaces, with Enter and Space its own.
    const label = el('button', '', 'archived-label');
    label.type = 'button';
    label.setAttribute('aria-expanded', String(closedOpen));
    label.dataset.focus = 'archived';
    label.append(caret(closedOpen), `Archived (${count})`);
    toggle.append(label);
    toggle.addEventListener('click', () => {
      closedOpen = !closedOpen;
      renderList();
    });
    if (closedOpen || listSearch.value.trim()) toggle.append(clearArchivedButton());
    return toggle;
  }

  // A list, not a listbox: an option's children are presentational, which hid each row's buttons from a screen reader.
  listEl.setAttribute('role', 'list');
  listEl.setAttribute('aria-label', 'Workspaces');
  // The empty space under the rows ends a selection; a ⌘- or Shift-click that lands between two rows is a miss, not that.
  listEl.addEventListener('click', (event) => {
    if (event.target === listEl && !event.metaKey && !event.shiftKey) clearSelection();
  });
  listEl.addEventListener('keydown', (event) => {
    const target = event.target as HTMLElement;
    // Typing in the rename box must not move focus away.
    if (target.tagName === 'INPUT') return;
    const rows = [...listEl.querySelectorAll<HTMLElement>('.ws[data-id]')];
    const at = rows.indexOf(target.closest<HTMLElement>('.ws[data-id]') as HTMLElement);
    // A live workspace's row, not an archived one's.
    const focused = at >= 0 && !rows[at].classList.contains('closed') ? (rows[at].dataset.id as string) : undefined;
    if (event.key === 'Escape' && selection.ids().length) {
      // It clears the selection alone, not the view beside the list, which Escape closes too.
      event.stopPropagation();
      clearSelection();
      return;
    }
    if (event.key === ' ' && event.shiftKey && focused && !target.closest('button')) {
      event.preventDefault();
      selection.toggle(focused);
      paintSelection();
      return;
    }
    if (event.shiftKey && focused && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      const to = rows[at + (event.key === 'ArrowDown' ? 1 : -1)];
      if (!to || to.classList.contains('closed')) return;
      // With nothing selected the range starts at the row with focus, wherever the last click was.
      if (!selection.ids().length) selection.clear(focused);
      selection.extendTo(to.dataset.id as string, focused);
      paintSelection();
      to.focus();
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      // A row's own buttons (Archive, the pop-out) press themselves; only the row opens the workspace.
      if (at >= 0 && !target.closest('button')) {
        event.preventDefault();
        rows[at].click();
      }
      return;
    }
    if (event.key === 'F2' && at >= 0) {
      event.preventDefault();
      rows[at].querySelector<HTMLElement>('.name')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      return;
    }
    const next = nextIndex(event.key, at, rows.length);
    if (next === null) return;
    event.preventDefault();
    rows[next].focus();
  });

  function restoreWorkspace(entry: HistoryEntry, sessionId?: string): void {
    const windowId = options.windowId();
    // Into this window as a group when it already holds a workspace; otherwise a window of its own.
    options.send({
      type: 'restore',
      historyId: entry.id,
      windowId: options.current() && windowId !== undefined ? windowId : null,
      ...(sessionId ? { sessionId } : {}),
    });
  }

  /** Forgets every archived workspace. Two clicks, like removing one: it can't be undone. */
  function clearArchivedButton(): HTMLButtonElement {
    const clear = el('button', '', 'archived-clear');
    return confirmButton(
      arming,
      'forgetAll',
      clear,
      (armed) => (clear.textContent = armed ? 'Forget all?' : 'Clear all'),
      () => options.send({ type: 'forgetAll' }),
    );
  }

  function closedRow(entry: HistoryEntry): HTMLLIElement {
    const item = el('li', '', 'ws archived closed');
    item.dataset.id = entry.id;
    item.setAttribute('aria-label', `${entry.name}, archived. Press Enter to restore.`);
    item.title = `${entry.name}\n${entry.cwd}\nArchived ${new Date(entry.closedAt).toLocaleString()}${entry.resumeId ? '\nResumes its conversation' : ''}\nClick to restore`;
    const badge = el('span', '↺', 'badge');
    const name = el('span', entry.name, 'name');
    const forget = el('button', '', 'remove');
    forget.title = 'Forget this workspace';
    forget.append(icon('x'));
    forget.addEventListener('click', (event) => {
      event.stopPropagation();
      options.send({ type: 'forget', historyId: entry.id });
    });
    item.append(badge, name, forget);
    item.addEventListener('click', () => restoreWorkspace(entry));
    return item;
  }

  function workspaceRow({ ws, number, nested, children }: ListRow, here: Workspace | undefined): HTMLLIElement {
    const item = el('li', '', `ws${ws.id === here?.id ? ' current' : ''}${nested ? ' nested' : ''}`);
    item.dataset.id = ws.id;
    if (ws.id === here?.id) item.setAttribute('aria-current', 'true');
    const { statuses, waiting } = options.state();
    const live = statuses[ws.id];
    const wanted = live === 'needs_input' ? describeWaiting(ws.name, waiting[ws.id]) : null;
    item.setAttribute('aria-label', `${ws.name}${live ? `, ${statusLabel(live, waiting[ws.id])}` : ''}${ws.pinned ? ', pinned' : ''}`);
    item.title = `${ws.name}\n${ws.cwd}${ws.groupId === null ? '' : '\nTab group'}${wanted ? `\n${wanted.message}` : ''}\nRight-click for more`;

    const badge = el('span', '', 'badge');
    // A nested workspace goes by its parent, so it has no number of its own.
    badge.textContent = nested ? '' : number === null ? '–' : String(number);
    const status = shownStatus(statuses[ws.id], waiting[ws.id]);
    if (status) badge.dataset.status = status;
    // A workspace in a tab group wears the group's color; otherwise the one it was marked with.
    const color = (ws.groupId === null ? undefined : groupColors.get(ws.groupId)) ?? ws.color ?? undefined;
    if (color) badge.dataset.group = color;

    const name = el('span', ws.name, `name${ws.windowId === null ? ' windowless' : ''}`);
    name.title = 'Double-click to rename';
    name.addEventListener('dblclick', (event) => {
      event.stopPropagation();
      // Two quick clicks that pick rows are not a rename.
      if (event.metaKey || event.shiftKey) return;
      rename(ws, name);
    });

    const popOut = el('button', '', 'pop-out');
    popOut.title = 'Open in its own window';
    popOut.setAttribute('aria-label', `Open ${ws.name} in its own window`);
    popOut.append(icon('external'));
    popOut.addEventListener('click', (event) => {
      event.stopPropagation();
      options.popOut(ws);
    });

    const removeKey = `remove:${ws.id}`;
    const remove = el('button', '', 'remove');
    remove.title = 'Archive workspace';
    // Two clicks: the first arms it, so a stray click can't end a running session.
    confirmButton(
      arming,
      removeKey,
      remove,
      (armed) => (armed ? remove.replaceChildren('archive?') : remove.replaceChildren(icon('x'))),
      () => options.send({ type: 'remove', id: ws.id }),
    );

    item.append(badge);
    // A parent's caret comes before its name, as a tree's does; how many it started is in its tip.
    if (children) {
      const open = !folded.has(ws.id);
      const fold = el('button', '', 'fold');
      fold.type = 'button';
      fold.title = `${open ? 'Fold away' : 'Show'} the ${children === 1 ? 'workspace' : `${children} workspaces`} it started`;
      fold.setAttribute('aria-expanded', String(open));
      fold.setAttribute('aria-label', fold.title);
      fold.append(caret(open));
      fold.addEventListener('click', (event) => {
        event.stopPropagation();
        toggleFold(ws.id);
      });
      item.append(fold, name);
    } else item.append(name);
    // Marks rest at the row's right edge and give way to the hover buttons: where a loop is (or the loop that made it), and the mode icon.
    const marks: HTMLElement[] = [];
    const run = options.state().loopRuns[ws.id];
    if (run) {
      const step = el('span', `${runStep(run)}/${run.steps.length}`, 'loop-tag');
      step.dataset.state = run.state;
      step.title = `Loop "${run.loop}": ${describeRun(run)}`;
      step.setAttribute('aria-label', `Loop step ${runStep(run)} of ${run.steps.length}`);
      marks.push(step);
    } else if (ws.loop) {
      // Between runs, a workspace a loop made wears the loop's icon; while one runs, its step tag says as much.
      const made = el('span', '', 'mode loop');
      made.title = `Made by the loop "${ws.loop}"; its card in the Loops view lists it.`;
      made.setAttribute('role', 'img');
      made.setAttribute('aria-label', `Loop ${ws.loop}`);
      made.append(icon('repeat'));
      marks.push(made);
    }
    // A workspace that picked a mode wears its mark: the browser's for Chrome tools, a terminal's for Code Mode.
    if (ws.codeMode === false || ws.codeMode === true) {
      const chromeTools = ws.codeMode === false;
      const mode = el('span', '', `mode ${chromeTools ? 'chrome' : 'code'}`);
      mode.title = chromeTools
        ? 'Chrome tools: Code Mode is off, so Claude in Chrome and computer use work here; right-click to switch.'
        : 'Code Mode: Claude in Chrome and computer use are off here; right-click to switch.';
      mode.setAttribute('role', 'img');
      mode.setAttribute('aria-label', chromeTools ? 'Chrome tools' : 'Code Mode');
      mode.append(icon(chromeTools ? 'chrome' : 'terminal'));
      marks.push(mode);
    }
    if (marks.length) {
      const holder = el('span', '', 'marks');
      holder.append(...marks);
      item.append(holder);
    }
    if (ws.pinned) {
      const pin = el('span', '', 'pin');
      pin.append(icon('pin'));
      pin.title = 'Pinned';
      item.append(pin);
    }
    item.append(popOut, remove);
    item.addEventListener('click', (event) => {
      if (event.metaKey || event.shiftKey) {
        if (event.metaKey) selection.toggle(ws.id);
        else selection.extendTo(ws.id, options.current()?.id);
        paintSelection();
        return;
      }
      clearSelection(ws.id);
      if (ws.id !== here?.id) options.open(ws);
      else options.onReselect();
    });
    item.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      const picked = selection.ids();
      if (picked.length > 1 && selection.has(ws.id)) {
        showSelectionMenu(event.clientX, event.clientY, picked);
        return;
      }
      // The menu is for this row alone, so a selection elsewhere does not stay lit beside it.
      if (!selection.has(ws.id)) clearSelection(ws.id);
      showContextMenu(event.clientX, event.clientY, ws, name);
    });
    drag.attach(item, ws);
    return item;
  }

  // ---- right-click menu ----

  // Where the last context menu opened, so the sessions menu that answers it opens in the same place.
  let menuAt = { x: 0, y: 0 };

  function showSessions(message: Extract<ControlToClient, { type: 'sessions' }>): void {
    const items = message.sessions.map((session) =>
      menuItem(
        `${new Date(session.startedAt).toLocaleString()} · ${session.firstPrompt ?? 'no prompt recorded'}${session.codeMode === null ? '' : session.codeMode ? ' · Code Mode' : ' · Chrome tools'}${session.status ? ' (current)' : ''}`,
        () => options.send({ type: 'resumeSession', id: message.id, sessionId: session.id }),
        {
          disabled: session.status !== null,
          title: session.status ? 'The conversation this workspace is on now' : 'End the current session and resume this one, in the mode it was started in',
        },
      ),
    );
    openMenu(menuAt.x, menuAt.y, items.length ? items : [menuItem('No earlier conversation is recorded', () => {}, { disabled: true })], 'ctx-menu');
  }

  /** The color a workspace shows: its tab group's when it has one, as its badge does, else the one it was marked with. */
  const shownColor = (ws: Workspace): string | null => (ws.groupId === null ? undefined : groupColors.get(ws.groupId)) ?? ws.color ?? null;

  function setColor(ws: Workspace, color: (typeof WORKSPACE_COLORS)[number] | null): void {
    options.send({ type: 'mark', id: ws.id, color });
    // The badge follows the tab group's color when there is one, so recolor the group too, as Chrome's own picker does.
    if (!color || ws.groupId === null) return;
    const groupId = ws.groupId;
    void chrome.tabGroups
      .update(groupId, { color: color as chrome.tabGroups.Color })
      .then(() => {
        groupColors.set(groupId, color);
        renderList();
      })
      .catch(() => {});
  }

  /** The row of colors at a menu's foot. The one marked is the one every workspace in `targets` shows, if they agree. */
  function colorSwatches(targets: readonly Workspace[], pick: (color: (typeof WORKSPACE_COLORS)[number] | null) => void): HTMLElement {
    const swatches = el('div', '', 'ctx-swatches');
    for (const color of [null, ...WORKSPACE_COLORS]) {
      const swatch = el('button');
      swatch.type = 'button';
      const selected = targets.every((ws) => shownColor(ws) === color);
      swatch.className = `swatch${selected ? ' selected' : ''}`;
      swatch.title = color ?? 'No color';
      swatch.setAttribute('aria-label', color ?? 'No color');
      swatch.setAttribute('aria-pressed', String(selected));
      if (color) swatch.dataset.group = color;
      else swatch.textContent = '×';
      swatch.addEventListener('click', () => {
        closeMenu();
        pick(color);
      });
      swatches.append(swatch);
    }
    return swatches;
  }

  /** The menu for several selected workspaces: only what makes sense for them all, each item saying how many it is for. */
  function showSelectionMenu(x: number, y: number, ids: readonly string[]): void {
    const live = () => options.state().workspaces.filter((ws) => ids.includes(ws.id));
    /** Does `act` to each that is still there, as one may have gone while the menu was open, and ends the selection. */
    const each =
      (act: (ws: Workspace) => void, order: 'down' | 'up' = 'down') =>
      () => {
        const targets = order === 'up' ? live().reverse() : live();
        clearSelection();
        for (const ws of targets) act(ws);
      };
    const targets = live();
    const count = targets.length;
    const pinned = targets.every((ws) => ws.pinned);
    openMenu(
      x,
      y,
      [
        menuItem(
          pinned ? `Unpin ${count}` : `Pin ${count} to top`,
          each(
            (ws) => {
              if (ws.pinned === pinned) options.send({ type: 'mark', id: ws.id, pinned: !pinned });
              // The helper puts each it unpins first among the rest, so the last goes first and they keep their order.
            },
            pinned ? 'up' : 'down',
          ),
        ),
        menuItem(
          `Archive ${count}`,
          each((ws) => options.send({ type: 'remove', id: ws.id })),
        ),
        menuItem(
          `Archive ${count} & close tabs`,
          each((ws) => options.send({ type: 'remove', id: ws.id, closeTabs: true })),
        ),
        colorSwatches(targets, (color) => each((ws) => setColor(ws, color))()),
      ],
      'ctx-menu',
    );
  }

  function showContextMenu(x: number, y: number, ws: Workspace, nameEl: HTMLElement): void {
    const ticket = options.ticketLink(ws.ticket);
    openMenu(
      x,
      y,
      [
        menuItem(ws.pinned ? 'Unpin' : 'Pin to top', () => options.send({ type: 'mark', id: ws.id, pinned: !ws.pinned })),
        menuItem('Archive', () => options.send({ type: 'remove', id: ws.id })),
        menuItem('Archive & close tabs', () => options.send({ type: 'remove', id: ws.id, closeTabs: true })),
        menuItem('Rename', () => rename(ws, nameEl)),
        // A workspace a `cw trigger` in another's terminal made sits under that one; this lets it stand on its own.
        ...(() => {
          const parent = ws.parent ? options.state().workspaces.find((other) => other.id === ws.parent) : undefined;
          return parent
            ? [
                menuItem(`Move out of “${parent.name}”`, () => options.send({ type: 'mark', id: ws.id, parent: null }), {
                  title: 'Lists it on its own instead of under the workspace that started it',
                }),
              ]
            : [];
        })(),
        // A workspace with no window, one a loop started or whose window was closed, would open a window of its own; this adds it here instead.
        ...(ws.windowId === null && options.windowId() !== undefined
          ? [
              menuItem('Open in this window', () => options.send({ type: 'join', id: ws.id, windowId: options.windowId() as number }), {
                title: 'Adds its tabs to this window as a tab group, instead of opening a window of its own',
              }),
            ]
          : []),
        menuItem('Open a shell here', () => options.openShell(ws)),
        menuItem('Duplicate', () => options.duplicate(ws), { title: 'A new workspace with the same directory, model and settings, shown beside this one' }),
        ...(options.current() && options.current()?.id !== ws.id
          ? [
              menuItem('Show below current', () => options.showBeside(ws, 'bottom'), { title: 'Both terminals at once, stacked' }),
              menuItem('Show right of current', () => options.showBeside(ws, 'right'), { title: 'Both terminals at once, side by side' }),
            ]
          : []),
        menuItem('Resume an earlier conversation…', () => {
          menuAt = { x, y };
          options.send({ type: 'listSessions', id: ws.id });
        }),
        // One item, for the mode it is not in; a workspace that picked none is in whatever claude's own settings say.
        // claude cannot move a conversation between the two, so a switch starts a new one that reads where the last left off.
        (ws.codeMode ?? options.state().codeModeDefault)
          ? menuItem('Switch to Chrome tools', () => options.send({ type: 'switchCodeMode', id: ws.id, codeMode: false }), {
              title: 'Ends this conversation and starts a new one with Code Mode off, picking up from this one',
            })
          : menuItem('Switch to Code Mode', () => options.send({ type: 'switchCodeMode', id: ws.id, codeMode: true }), {
              title: 'Ends this conversation and starts a new one with Code Mode on, picking up from this one',
            }),
        ...(ticket ? [menuItem(`Open ${ws.ticket}`, () => void chrome.tabs.create({ url: ticket }))] : []),
        colorSwatches([ws], (color) => setColor(ws, color)),
      ],
      'ctx-menu',
    );
  }

  function rename(ws: Workspace, nameEl: HTMLElement): void {
    editing = true;
    startRename(
      ws,
      nameEl,
      (name) => options.send({ type: 'rename', id: ws.id, name }),
      () => {
        editing = false;
        // The row's name was swapped for the box, so it is drawn again.
        redrawAll();
      },
    );
  }

  void loadGroupColors();
  chrome.tabGroups.onCreated.addListener(() => void loadGroupColors());
  chrome.tabGroups.onUpdated.addListener(() => void loadGroupColors());
  chrome.tabGroups.onRemoved.addListener(() => void loadGroupColors());

  return { render: renderList, showSessions, restore: restoreWorkspace };
}
