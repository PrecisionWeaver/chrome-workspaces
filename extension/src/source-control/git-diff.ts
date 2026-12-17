import { type DiffGap, type DiffRow, diffGaps, parseDiff } from '../../../shared/lib/diff-lines';
import { fileIcon } from '../../../shared/lib/file-icon';
import { languageFor } from '../../../shared/lib/language';
import type { GitCommit, GitCommitFile } from '../../../shared/protocol/git';
import { el, fileIconEl } from '../ui/dom';
import { highlightCode } from './highlight';
import type { GitViewContext } from './git-view';

const MAX_DIFF_LINES = 4000;
/** Lines shown per click on a hidden stretch, as GitHub shows them; a stretch this short or shorter opens whole. */
const EXPAND_STEP = 20;

/** The diff row each drawn line of code stands for, so a selection can be read back as rows. */
const drawnRows = new WeakMap<Element, DiffRow>();

/** The diff row a drawn line stands for: context, added or removed code with its number; none for headers and expanders. */
export const drawnRow = (line: Element): DiffRow | undefined => drawnRows.get(line);

export const LETTER_TONE: Record<string, string> = { M: 'mod', A: 'add', U: 'add', D: 'del', R: 'ren', C: 'ren', T: 'mod' };

/** A file in a list, as an editor's source control shows one: its icon, name and folder, and the status letter, with optional actions that show on hover. */
export function fileRow(
  letter: string,
  path: string,
  from: string | undefined,
  onClick: () => void,
  fresh = false,
  actions: HTMLElement[] = [],
  onPin?: () => void,
): HTMLElement {
  const tone = LETTER_TONE[letter];
  const row = el('div', '', `git-file${tone ? ` ${tone}` : ''}${fresh ? ' fresh' : ''}`);
  row.tabIndex = 0;
  row.setAttribute('role', 'button');
  const slash = path.lastIndexOf('/');
  const name = el('span', path.slice(slash + 1), 'git-file-name');
  const dir = el('span', slash === -1 ? '' : path.slice(0, slash), 'git-file-dir');
  row.title = from ? `${from} → ${path}` : path;
  row.append(fileIconEl(fileIcon(path)), name, dir);
  if (actions.length) {
    const box = el('span', '', 'git-file-actions');
    box.append(...actions);
    box.addEventListener('click', (event) => event.stopPropagation());
    row.append(box);
  }
  row.append(el('span', letter, `git-letter ${tone ?? ''}`));
  row.addEventListener('click', onClick);
  if (onPin) row.addEventListener('dblclick', onPin);
  row.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target === row) onClick();
  });
  return row;
}

/** Opens the diff section with a title and a loading body, telling the panel if it was closed. */
export function showDiffView(ctx: GitViewContext, title: string, meta: string): void {
  ctx.diffTitle.textContent = title;
  ctx.diffMeta.textContent = meta;
  ctx.diffMeta.title = meta;
  ctx.diffFiles.replaceChildren();
  ctx.diffFiles.hidden = true;
  // Only a working-tree file has tabs; opening one draws the strip again.
  ctx.diffTabs.hidden = true;
  ctx.diffBody.replaceChildren(el('div', 'Loading…', 'git-empty'));
  ctx.diffSection.hidden = false;
  const wasOpen = ctx.isOpen;
  ctx.isOpen = true;
  if (!wasOpen) ctx.onToggle();
}

/** A working-tree file against HEAD. */
export function openWorking(ctx: GitViewContext, path: string): void {
  if (!ctx.workspaceId) return;
  ctx.comparing = false;
  ctx.openSha = null;
  ctx.openPath = path;
  ctx.openKind = 'diff';
  showDiffView(ctx, path, 'Working tree against HEAD');
  ctx.send({ type: 'gitDiff', id: ctx.workspaceId, path });
}

/** A commit: its files are asked for, and the first one's diff shows once they arrive. */
export function openCommit(ctx: GitViewContext, commit: GitCommit): void {
  if (!ctx.workspaceId) return;
  ctx.comparing = false;
  ctx.openSha = commit.sha;
  ctx.openPath = null;
  ctx.openKind = 'diff';
  showDiffView(ctx, commit.subject, `${commit.short} · ${commit.author} · ${new Date(commit.date).toLocaleString()}`);
  ctx.send({ type: 'gitCommit', id: ctx.workspaceId, sha: commit.sha });
}

/** Everything the branch changes since it forked from its main branch. */
export function openCompare(ctx: GitViewContext): void {
  if (!ctx.workspaceId) return;
  ctx.openSha = null;
  ctx.openPath = null;
  ctx.openKind = 'diff';
  showDiffView(ctx, `${ctx.state?.branch ?? 'This branch'} vs main`, 'Everything this branch changes since it forked');
  ctx.comparing = true;
  ctx.send({ type: 'gitCompare', id: ctx.workspaceId });
}

/** Picks a file of the open commit or comparison and asks for its diff. */
export function selectCommitFile(ctx: GitViewContext, file: GitCommitFile): void {
  if (!ctx.workspaceId || (!ctx.openSha && !ctx.comparing)) return;
  ctx.openPath = file.path;
  for (const button of ctx.diffFiles.querySelectorAll<HTMLElement>('.git-file')) button.classList.toggle('selected', button.dataset.path === file.path);
  ctx.diffBody.replaceChildren(el('div', 'Loading…', 'git-empty'));
  ctx.send({ type: 'gitDiff', id: ctx.workspaceId, path: file.path, ...(ctx.openSha ? { sha: ctx.openSha } : { base: true }) });
}

/** Lists the files of the open commit or comparison and shows the first one's diff, or `whenEmpty` if there are none. */
export function listDiffFiles(ctx: GitViewContext, files: GitCommitFile[], whenEmpty: string): void {
  ctx.diffFiles.hidden = files.length === 0;
  ctx.diffFiles.replaceChildren(
    ...files.map((file) => {
      const row = fileRow(file.status, file.path, file.from, () => selectCommitFile(ctx, file));
      row.dataset.path = file.path;
      return row;
    }),
  );
  if (files[0]) selectCommitFile(ctx, files[0]);
  else ctx.diffBody.replaceChildren(el('div', whenEmpty, 'git-empty'));
}

/** A line of the file the diff left out, drawn as a context line. */
function contextLine(number: number, code: string, language: string | null): HTMLElement {
  const line = el('div', '', 'diff-line ctx');
  const text = el('span', '', 'diff-text');
  if (code) text.innerHTML = highlightCode(code, language);
  else text.textContent = ' ';
  line.append(el('span', String(number), 'diff-num'), text);
  drawnRows.set(line, { kind: 'ctx', text: code, number });
  return line;
}

/**
 * A stretch of the file the diff left out, as GitHub shows one: a row to show 20 more lines below the change above it
 * (↓), above the change below it (↑), or all of a short stretch (↕). Once it is all shown, the hunk header it sat before
 * goes too, since the two hunks read as one.
 */
function gapView(gap: DiffGap, file: readonly string[], language: string | null, edge: 'top' | 'between' | 'bottom', header: HTMLElement | null): HTMLElement {
  let { from, to } = gap;
  const view = el('div', '', 'diff-gap');
  const above = el('div', '', 'diff-gap-lines');
  const below = el('div', '', 'diff-gap-lines');
  const expander = el('div', '', 'diff-line expand');
  const buttons = el('span', '', 'diff-num');
  const label = el('span', '', 'diff-text');
  expander.append(buttons, label);
  view.append(above, expander, below);
  const lines = (start: number, end: number) => file.slice(start - 1, end).map((code, i) => contextLine(start + i, code, language));
  const showDown = (count: number) => {
    above.append(...lines(from, from + count - 1));
    from += count;
  };
  const showUp = (count: number) => {
    below.prepend(...lines(to - count + 1, to));
    to -= count;
  };
  const button = (glyph: string, title: string, run: () => void) => {
    const node = el('button', glyph, 'diff-expand-btn');
    node.type = 'button';
    node.title = title;
    node.setAttribute('aria-label', title);
    node.addEventListener('click', () => {
      run();
      draw();
    });
    return node;
  };
  const draw = () => {
    const left = to - from + 1;
    if (left <= 0) {
      expander.remove();
      if (header) header.hidden = true;
      return;
    }
    label.textContent = `${left} hidden line${left === 1 ? '' : 's'}`;
    const step = Math.min(EXPAND_STEP, left);
    if (left <= EXPAND_STEP) buttons.replaceChildren(button('↕', `Show ${left} line${left === 1 ? '' : 's'}`, () => showDown(left)));
    else
      buttons.replaceChildren(
        ...(edge === 'top' ? [] : [button('↓', `Show ${step} lines below`, () => showDown(step))]),
        ...(edge === 'bottom' ? [] : [button('↑', `Show ${step} lines above`, () => showUp(step))]),
      );
  };
  draw();
  return view;
}

/**
 * Draws a unified diff line by line, with headers, hunks, additions and removals told apart; a long one is cut. With
 * `context`, the new side of the file whole, the stretches the diff leaves out can be shown a few lines at a time.
 */
export function renderDiff(ctx: GitViewContext, diff: string, truncated: boolean, context: string | null = null): void {
  if (!diff.trim()) {
    ctx.diffBody.replaceChildren(el('div', 'No textual changes (binary file, mode change or empty).', 'git-empty'));
    return;
  }
  const rows = parseDiff(diff);
  const shown = rows.slice(0, MAX_DIFF_LINES);
  // The gutter is as wide as the largest line number.
  const widest = shown.reduce((max, row) => Math.max(max, row.number ?? 0), 0);
  ctx.diffBody.style.setProperty('--diff-gutter', `${Math.max(2, String(widest).length)}ch`);
  // Each line is coloured on its own, as a diff has no whole file to parse; a comment or string that spans lines may lose its colour.
  const language = ctx.openPath ? languageFor(ctx.openPath) : null;
  const fragment = document.createDocumentFragment();
  // A cut diff does not reach the end of the file, so what lies past it cannot be placed.
  const file = context !== null && !truncated && rows.length === shown.length ? context.split('\n') : null;
  // The newline a file ends with is not a line of its own.
  if (file?.at(-1) === '') file.pop();
  const gaps = file ? diffGaps(shown, file.length) : [];
  const gapAt = (index: number, header: HTMLElement | null) => {
    const gap = gaps.find((g) => g.before === index);
    if (!gap || !file) return;
    const edge = index === shown.length ? 'bottom' : shown.slice(0, index).some((row) => row.kind === 'hunk') ? 'between' : 'top';
    fragment.append(gapView(gap, file, language, edge, header));
  };
  shown.forEach((row, index) => {
    const line = el('div', '', `diff-line ${row.kind}`);
    const text = el('span', '', 'diff-text');
    if (row.kind === 'hunk' || row.kind === 'meta' || !row.text) text.textContent = row.text || ' ';
    else text.innerHTML = highlightCode(row.text, language);
    line.append(el('span', row.number === null ? '' : String(row.number), 'diff-num'), text);
    if (row.number !== null) drawnRows.set(line, row);
    gapAt(index, line);
    fragment.append(line);
  });
  gapAt(shown.length, null);
  if (truncated || rows.length > shown.length) fragment.append(el('div', 'Diff truncated.', 'git-empty'));
  ctx.diffBody.replaceChildren(fragment);
}

export function hideRefCard(ctx: GitViewContext): void {
  ctx.refCard?.remove();
  ctx.refCard = null;
}

/** Lists every ref of a commit in a card by its chips, replacing any card already showing. */
export function showRefCard(ctx: GitViewContext, anchor: HTMLElement, refs: readonly string[]): void {
  hideRefCard(ctx);
  const card = el('div', '', 'ref-card');
  for (const ref of refs) {
    const tone = ref.startsWith('HEAD') ? ' head' : ref.startsWith('tag:') ? ' tag' : '';
    card.append(el('span', ref.replace('HEAD -> ', ''), `git-ref${tone}`));
  }
  document.body.append(card);
  const box = anchor.getBoundingClientRect();
  const left = Math.max(4, Math.min(box.left, window.innerWidth - card.offsetWidth - 4));
  // Below the chips, or above them when there is no room.
  const below = box.bottom + 4;
  const top = below + card.offsetHeight > window.innerHeight - 4 ? Math.max(4, box.top - card.offsetHeight - 4) : below;
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
  ctx.refCard = card;
}
