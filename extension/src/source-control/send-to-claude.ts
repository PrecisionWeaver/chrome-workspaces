import { MAX_SEND_TEXT } from '../../../shared/protocol/protocol';
import { diffExcerpt, fileExcerpt, spannedLines } from '../../../shared/lib/code-excerpt';
import type { DiffRow } from '../../../shared/lib/diff-lines';
import { menuItem, openMenu } from '../ui/menu';
import { drawnRow } from './git-diff';
import type { GitViewContext } from './git-view';

function selectedRange(): Range | null {
  const selection = document.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  return selection.getRangeAt(0);
}

/** The part of `range` inside `node`, or null when they do not meet. */
function within(range: Range, node: Node): Range | null {
  if (!range.intersectsNode(node)) return null;
  const part = document.createRange();
  part.selectNodeContents(node);
  if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(range.startContainer, range.startOffset);
  if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset);
  return part;
}

/** The whole lines of the file view a selection touches; the file is one block of text, so lines are found by counting newlines. */
function fileText(body: HTMLElement, path: string, range: Range): string | null {
  const code = body.querySelector('.code-text');
  const part = code && within(range, code);
  if (!code || !part) return null;
  const before = document.createRange();
  before.setStart(code, 0);
  before.setEnd(part.startContainer, part.startOffset);
  const spanned = spannedLines(before.toString(), part.toString());
  if (!spanned) return null;
  const lines = (code.textContent ?? '').split('\n').slice(spanned.first, spanned.last + 1);
  return fileExcerpt(
    path,
    lines.map((text, index) => ({ number: spanned.first + index + 1, text })),
  );
}

/** The code rows of the diff view a selection touches, whole; a row the selection only ends at the start of is not one. */
function diffText(body: HTMLElement, path: string, range: Range): string | null {
  const rows: DiffRow[] = [];
  for (const line of body.querySelectorAll('.diff-line')) {
    const row = drawnRow(line);
    if (row && within(range, line)?.toString()) rows.push(row);
  }
  return diffExcerpt(path, rows);
}

/** What Send to Claude would paste for the selection in the view, or null when it holds no line of code. */
function selectedExcerpt(ctx: GitViewContext): string | null {
  const range = selectedRange();
  if (!range || !ctx.workspaceId || !ctx.isOpen || !ctx.openPath) return null;
  return ctx.openKind === 'file' ? fileText(ctx.diffBody, ctx.openPath, range) : diffText(ctx.diffBody, ctx.openPath, range);
}

/**
 * Right-click (or the context-menu key, or Shift+F10) on lines selected in the diff or file view offers Send to Claude:
 * the lines, under their path and numbers, are pasted into the workspace's terminal, not submitted, and the view closes
 * so the keyboard is back with claude for the question. Without a selection of code, Chrome's own menu shows.
 */
export function wireSendToClaude(ctx: GitViewContext): void {
  const body = ctx.diffBody;
  // Focusable, so the keyboard can reach the text and open the menu from it.
  body.tabIndex = 0;

  function open(x: number, y: number): boolean {
    const text = selectedExcerpt(ctx);
    const id = ctx.workspaceId;
    if (!text || !id) return false;
    const send = () => {
      ctx.send({ type: 'sendText', id, text: text.slice(0, MAX_SEND_TEXT) });
      ctx.closeDiff();
    };
    openMenu(x, y, [menuItem('Send to Claude', send, { title: 'Paste these lines into the terminal, without sending them' })], 'ctx-menu');
    return true;
  }

  body.addEventListener('contextmenu', (event) => {
    if (open(event.clientX, event.clientY)) event.preventDefault();
  });
  body.addEventListener('keydown', (event) => {
    if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
    // Under the selection, as there is no pointer to open at.
    const box = (selectedRange() ?? body).getBoundingClientRect();
    if (open(box.left, box.bottom)) event.preventDefault();
  });
}
