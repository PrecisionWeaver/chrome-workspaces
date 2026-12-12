import type { GitFile } from '../../../shared/protocol/git';
import { fileIcon } from '../../../shared/lib/file-icon';
import { el, fileIconEl } from '../ui/dom';
import { openFile } from './file-view';
import { LETTER_TONE, openWorking } from './git-diff';
import type { GitViewContext } from './git-view';

/** What a tab shows of its file: its diff against HEAD, or the file itself. */
export type TabKind = 'diff' | 'file';

/** A file opened in the diff view. A preview tab is the one the next file opened replaces, like VS Code's preview tab. */
export interface DiffTab {
  kind: TabKind;
  path: string;
  preview: boolean;
}

/** One workspace's open tabs, and the key of the one showing. */
export interface TabSet {
  tabs: DiffTab[];
  active: string | null;
}

export const emptyTabs = (): TabSet => ({ tabs: [], active: null });

/** What tells one tab from another: a file can be open as a diff and as a file at once. */
export const tabKey = (kind: TabKind, path: string): string => `${kind}:${path}`;

/** The view shows the active tab's file; commits and comparisons have no tabs. */
const showingTab = (ctx: GitViewContext): boolean =>
  ctx.isOpen && !ctx.openSha && !ctx.comparing && ctx.openPath !== null && tabKey(ctx.openKind, ctx.openPath) === ctx.tabs.active;

/** The status letter a tab shows: the working-tree change, else the staged one. */
function statusLetter(file: GitFile): string {
  if (file.index === '?') return 'U';
  return file.worktree !== ' ' ? file.worktree : file.index;
}

const show = (ctx: GitViewContext, tab: DiffTab): void => (tab.kind === 'file' ? openFile(ctx, tab.path) : openWorking(ctx, tab.path));

/**
 * Opens a file in a tab and shows its diff, or the file itself for a `file` tab. A tab already open is just shown; a new
 * one replaces the preview tab if there is one, else is added at the end. `pin` keeps the tab, so the next file opens beside it.
 */
export function openTab(ctx: GitViewContext, path: string, pin = false, kind: TabKind = 'diff'): void {
  const set = ctx.tabs;
  let tab = set.tabs.find((other) => other.kind === kind && other.path === path);
  if (tab) {
    if (pin) tab.preview = false;
  } else {
    tab = { kind, path, preview: !pin };
    const replaced = set.tabs.findIndex((other) => other.preview);
    if (replaced === -1) set.tabs.push(tab);
    else set.tabs[replaced] = tab;
  }
  set.active = tabKey(kind, path);
  show(ctx, tab);
  renderTabs(ctx);
}

/** Closes a tab. Closing the one showing moves to its right neighbour, else its left, and closing the last closes the diff view. */
export function closeTab(ctx: GitViewContext, tab: DiffTab): void {
  const set = ctx.tabs;
  const index = set.tabs.indexOf(tab);
  if (index === -1) return;
  const wasShowing = showingTab(ctx);
  set.tabs.splice(index, 1);
  if (set.active !== tabKey(tab.kind, tab.path)) {
    renderTabs(ctx);
    return;
  }
  const next = set.tabs[index] ?? set.tabs[index - 1];
  set.active = next ? tabKey(next.kind, next.path) : null;
  if (wasShowing && next) show(ctx, next);
  renderTabs(ctx);
  if (wasShowing && !next) ctx.closeDiff();
}

/** Draws the strip, which only shows while a working-tree file is. A tab whose file no longer differs from HEAD is dimmed. */
export function renderTabs(ctx: GitViewContext): void {
  const strip = ctx.diffTabs;
  const { tabs, active } = ctx.tabs;
  const fileTabs = tabs.filter((tab) => tab.kind === 'file');
  ctx.onTabs?.(
    fileTabs.map((tab) => tab.path),
    ctx.isOpen && ctx.openKind === 'file' && ctx.openPath !== null && fileTabs.some((tab) => tabKey('file', tab.path) === active) ? ctx.openPath : null,
  );
  strip.hidden = !(ctx.isOpen && !ctx.openSha && !ctx.comparing && tabs.length > 0);
  if (strip.hidden) {
    strip.replaceChildren();
    return;
  }
  strip.replaceChildren(
    ...tabs.map((tab) => {
      const file = ctx.state?.files.find((f) => f.path === tab.path);
      const isActive = tabKey(tab.kind, tab.path) === active;
      // A diff tab whose file no longer differs from HEAD is dimmed; a file tab shows the file either way.
      const clean = tab.kind === 'diff' && !file;
      const item = el('div', '', `diff-tab ${tab.kind}${isActive ? ' active' : ''}${tab.preview ? ' preview' : ''}${clean ? ' clean' : ''}`);
      item.setAttribute('role', 'tab');
      item.setAttribute('aria-selected', String(isActive));
      item.tabIndex = isActive ? 0 : -1;
      item.title = clean ? `${tab.path} (no changes)` : tab.path;
      const close = el('button', '×', 'diff-tab-close');
      close.type = 'button';
      close.title = 'Close';
      close.setAttribute('aria-label', `Close ${tab.path}`);
      close.addEventListener('click', (event) => {
        event.stopPropagation();
        closeTab(ctx, tab);
      });
      item.append(fileIconEl(fileIcon(tab.path)), el('span', tab.path.slice(tab.path.lastIndexOf('/') + 1), 'diff-tab-name'));
      if (file) {
        const letter = statusLetter(file);
        item.append(el('span', letter, `git-letter ${LETTER_TONE[letter] ?? ''}`));
      }
      item.append(close);
      item.addEventListener('click', () => openTab(ctx, tab.path, false, tab.kind));
      item.addEventListener('dblclick', () => openTab(ctx, tab.path, true, tab.kind));
      // A middle click closes, as in an editor; its mousedown would otherwise start the browser's autoscroll.
      item.addEventListener('mousedown', (event) => event.button === 1 && event.preventDefault());
      item.addEventListener('auxclick', (event) => {
        if (event.button !== 1) return;
        event.preventDefault();
        closeTab(ctx, tab);
      });
      item.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openTab(ctx, tab.path, false, tab.kind);
          return;
        }
        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
        const neighbour = step ? ctx.tabs.tabs[ctx.tabs.tabs.indexOf(tab) + step] : undefined;
        if (!neighbour) return;
        event.preventDefault();
        openTab(ctx, neighbour.path, false, neighbour.kind);
        strip.querySelector<HTMLElement>('.diff-tab.active')?.focus();
      });
      return item;
    }),
  );
}

/**
 * After a status answer: redraws the strip, and brings the diff showing up to date. A file whose status changed has a new
 * diff to ask for; one that no longer differs from HEAD has nothing left to show.
 */
export function syncTabs(ctx: GitViewContext, before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): void {
  renderTabs(ctx);
  if (!showingTab(ctx) || ctx.openKind !== 'diff') return;
  const path = ctx.openPath as string;
  const now = after.get(path);
  if (now === before.get(path)) return;
  if (now === undefined) ctx.diffBody.replaceChildren(el('div', 'No changes: this file now matches HEAD.', 'git-empty'));
  else if (ctx.workspaceId) ctx.send({ type: 'gitDiff', id: ctx.workspaceId, path });
}
