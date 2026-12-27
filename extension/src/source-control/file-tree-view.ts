import { fileIcon, folderIcon } from '../../../shared/lib/file-icon';
import { ancestors, buildTree, type TreeNode } from '../../../shared/lib/file-tree';
import { fuzzyRank } from '../../../shared/lib/fuzzy';
import type { GitFile } from '../../../shared/protocol/git';
import type { ControlToClient, ControlToHelper } from '../../../shared/protocol/protocol';
import type { Workspace } from '../../../shared/protocol/workspace';
import { collapsible } from '../ui/collapsible';
import { $, caret, el, fileIconEl } from '../ui/dom';
import { keepFocus } from '../ui/focus';
import { carry, slideFold } from '../ui/motion';
import { fileRow, LETTER_TONE } from './git-diff';
import { statusLetter } from './status-letter';

// The most rows a filter shows; past that the query needs to be longer.
const MAX_MATCHES = 100;

/** The letters of a file that is no longer there, which asking for the tree again would not bring back. */
const GONE = new Set(['D']);

export interface FileTreeOptions {
  send(message: ControlToHelper): boolean;
  /** Opens a file in the viewer; `pin` keeps its tab, as a double-click does. */
  open(path: string, pin: boolean): void;
}

export interface FileTree {
  /** Points the section at the workspace in view; each workspace remembers which folders it had open. */
  setWorkspace(workspace: Workspace | undefined): void;
  setTree(message: Extract<ControlToClient, { type: 'fileTree' }>): void;
  /** The files git reports changed, so the tree marks them and picks up new ones. */
  setChanged(files: readonly GitFile[]): void;
  /** The files open in tabs and the one showing, which the tree marks as an editor's explorer does. */
  setOpen(open: readonly string[], active: string | null): void;
  refresh(): void;
}

/** The Files accordion: the repository's files as a tree, filtered by a fuzzy query, opening each in the viewer. */
export function createFileTree(options: FileTreeOptions): FileTree {
  const section = $<HTMLElement>('files');
  const search = $<HTMLInputElement>('files-search');
  const body = $<HTMLDivElement>('files-body');
  const refreshButton = $<HTMLButtonElement>('files-refresh');

  let workspaceId: string | null = null;
  let paths: string[] | null = null;
  let error: string | null = null;
  let changed = new Map<string, string>();
  let open = new Set<string>();
  let active: string | null = null;
  let expanded = new Set<string>();
  // Each workspace keeps the folders it had open while another is in view.
  const expandedSets = new Map<string, Set<string>>();
  const collapsed = () => section.classList.contains('collapsed');

  function refresh(): void {
    if (!workspaceId || collapsed()) return;
    options.send({ type: 'fileTree', id: workspaceId });
  }

  function letterOf(path: string): HTMLElement | null {
    const letter = changed.get(path);
    return letter ? el('span', letter, `git-letter ${LETTER_TONE[letter] ?? ''}`) : null;
  }

  /** Marks a row for a file open in a tab, and the one showing. */
  function markOpen(row: HTMLElement, path: string): void {
    row.classList.toggle('open', open.has(path));
    row.classList.toggle('selected', path === active);
    row.setAttribute('aria-selected', String(path === active));
  }

  function toggle(path: string): void {
    if (expanded.has(path)) expanded.delete(path);
    else expanded.add(path);
    slideFold(render);
  }

  function treeRows(nodes: TreeNode[], depth: number, into: HTMLElement[]): void {
    for (const node of nodes) {
      const expandedDir = node.kind === 'dir' && expanded.has(node.path);
      const row = el('div', '', `tree-row ${node.kind}`);
      row.style.setProperty('--depth', String(depth));
      row.tabIndex = 0;
      row.setAttribute('role', 'treeitem');
      row.dataset.path = node.path;
      row.dataset.focus = node.path;
      row.dataset.flip = `file:${node.path}`;
      row.title = node.path;
      if (node.kind === 'dir') {
        row.setAttribute('aria-expanded', String(expandedDir));
        row.append(caret(expandedDir), fileIconEl(folderIcon(expandedDir)));
      } else {
        row.append(fileIconEl(fileIcon(node.path)));
        markOpen(row, node.path);
      }
      row.append(el('span', node.name, 'tree-name'));
      const letter = node.kind === 'file' ? letterOf(node.path) : null;
      if (letter) {
        row.classList.add('changed');
        row.append(letter);
      }
      row.addEventListener('click', () => (node.kind === 'dir' ? toggle(node.path) : options.open(node.path, false)));
      if (node.kind === 'file') row.addEventListener('dblclick', () => options.open(node.path, true));
      row.addEventListener('keydown', (event) => {
        if (event.target !== row) return;
        if (event.key === 'Enter') row.click();
        else if (node.kind === 'dir' && ((event.key === 'ArrowRight' && !expandedDir) || (event.key === 'ArrowLeft' && expandedDir))) toggle(node.path);
        else return;
        event.preventDefault();
      });
      into.push(row);
      if (expandedDir) treeRows(node.children, depth + 1, into);
    }
  }

  /** Draws the tree. Every status poll does, so the row the keyboard is on keeps it. */
  function render(): void {
    carry(() => keepFocus(body, draw));
  }

  function draw(): void {
    if (error !== null) {
      body.replaceChildren(el('div', error, 'git-empty'));
      return;
    }
    if (paths === null) {
      body.replaceChildren(el('div', workspaceId ? 'Loading…' : 'No workspace.', 'git-empty'));
      return;
    }
    const query = search.value.trim();
    if (query) {
      const matches = fuzzyRank(query, paths, (path) => path).slice(0, MAX_MATCHES);
      body.replaceChildren(
        ...matches.map(({ item: path }) => {
          const row = fileRow(
            changed.get(path) ?? '',
            path,
            undefined,
            () => options.open(path, false),
            false,
            [],
            () => options.open(path, true),
          );
          markOpen(row, path);
          return row;
        }),
      );
      if (matches.length === 0) body.replaceChildren(el('div', 'No files match.', 'git-empty'));
      return;
    }
    const rows: HTMLElement[] = [];
    treeRows(buildTree(paths), 0, rows);
    body.replaceChildren(...rows);
    if (rows.length === 0) body.replaceChildren(el('div', 'No files.', 'git-empty'));
  }

  search.addEventListener('input', render);
  refreshButton.addEventListener('click', refresh);
  $<HTMLButtonElement>('files-collapse').addEventListener('click', () => {
    expanded.clear();
    slideFold(render);
  });
  collapsible({
    section,
    toggle: $<HTMLButtonElement>('files-toggle'),
    header: $<HTMLDivElement>('files-header'),
    storageKey: 'filesCollapsed',
    onChange: () => refresh(),
  });
  render();

  return {
    setWorkspace(workspace) {
      const id = workspace?.id ?? null;
      if (id === workspaceId) return;
      if (workspaceId) expandedSets.set(workspaceId, expanded);
      workspaceId = id;
      expanded = (id && expandedSets.get(id)) || new Set();
      paths = null;
      error = null;
      changed = new Map();
      open = new Set();
      active = null;
      search.value = '';
      render();
      refresh();
    },
    setTree(message) {
      if (message.id !== workspaceId) return;
      paths = message.error ? null : message.paths;
      error = message.error;
      render();
    },
    setChanged(files) {
      const before = changed;
      changed = new Map(files.map((file) => [file.path, statusLetter(file)]));
      // A file claude just made is not in the tree yet.
      const listed = new Set(paths);
      if (paths && files.some((file) => !listed.has(file.path) && !GONE.has(statusLetter(file)))) refresh();
      // The folders down to a file that just changed open, so the change shows where it is; folders closed since stay closed.
      for (const file of files) if (!before.has(file.path)) for (const dir of ancestors(file.path)) expanded.add(dir);
      render();
    },
    setOpen(paths, showing) {
      open = new Set(paths);
      active = showing;
      render();
    },
    refresh,
  };
}
