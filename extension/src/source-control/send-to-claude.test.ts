// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isolateDocumentListeners } from '../../testing/fixtures';
import { GIT_NOW, type GitViewHarness, gitFile, gitState, mountGitView } from '../../testing/git-fixtures';

isolateDocumentListeners();

let h: GitViewHarness;

const body = () => document.getElementById('diff-body') as HTMLDivElement;
const menuButtons = () => [...document.querySelectorAll<HTMLButtonElement>('.popup-menu button')];

/** The text node and offset `offset` characters into `root`'s text. */
function point(root: Node, offset: number): [Node, number] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let left = offset;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    if (left <= length) return [node, left];
    left -= length;
  }
  throw new Error(`no character ${offset}`);
}

/** Selects from `from` to `to` characters into `root`'s text, or into another root for the end. */
function select(root: Node, from: number, to: number, endRoot: Node = root): void {
  const range = document.createRange();
  range.setStart(...point(root, from));
  range.setEnd(...point(endRoot, to));
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

function rightClick(): MouseEvent {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 });
  body().dispatchEvent(event);
  return event;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(GIT_NOW);
  h = mountGitView();
  document.getSelection()?.removeAllRanges();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Send to Claude from a file', () => {
  const content = 'const a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\nexport { a };\n';

  async function openFile(): Promise<HTMLElement> {
    await h.ready();
    h.view.openFile('src/app.ts');
    h.view.setFile({ type: 'fileRead', id: 'ws-a', path: 'src/app.ts', content, truncated: false, binary: false, error: null });
    return body().querySelector<HTMLElement>('.code-text')!;
  }

  it('pastes the whole lines a selection touches, headed by the path and their numbers, and goes back to the terminal', async () => {
    const code = await openFile();
    // From inside line 2 to inside line 4.
    select(code, 18, 40);
    const event = rightClick();
    expect(event.defaultPrevented).toBe(true);
    expect(menuButtons().map((b) => b.textContent)).toEqual(['Send to Claude']);
    expect(document.activeElement).toBe(menuButtons()[0]);
    const toggled = h.toggled;
    menuButtons()[0]!.click();
    expect(h.sentOfType('sendText')).toEqual([{ type: 'sendText', id: 'ws-a', text: 'src/app.ts:2-4\nconst b = 2;\nconst c = 3;\nconst d = 4;\n' }]);
    // Closing the view is what hands the keyboard back to the terminal.
    expect(h.view.isOpen).toBe(false);
    expect(h.toggled).toBe(toggled + 1);
  });

  it('names one line by its number, and does not take the line a triple click ends at the start of', async () => {
    const code = await openFile();
    select(code, 13, 26);
    rightClick();
    menuButtons()[0]!.click();
    expect(h.sentOfType('sendText')[0]!.text).toBe('src/app.ts:2\nconst b = 2;\n');
  });

  it('offers nothing, and leaves Chrome’s own menu, with nothing selected or a selection outside the code', async () => {
    await openFile();
    expect(rightClick().defaultPrevented).toBe(false);
    expect(menuButtons()).toEqual([]);
    select(document.getElementById('diff-title')!, 0, 3);
    expect(rightClick().defaultPrevented).toBe(false);
    expect(menuButtons()).toEqual([]);
  });

  it('opens from the keyboard, with the context-menu key or Shift+F10, from the focusable view', async () => {
    const code = await openFile();
    expect(body().tabIndex).toBe(0);
    select(code, 0, 5);
    const key = new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true });
    body().dispatchEvent(key);
    expect(key.defaultPrevented).toBe(true);
    expect(menuButtons().map((b) => b.textContent)).toEqual(['Send to Claude']);
    // Escape closes the menu and leaves the file showing.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(menuButtons()).toEqual([]);
    expect(h.view.isOpen).toBe(true);
    const shifted = new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true });
    body().dispatchEvent(shifted);
    expect(shifted.defaultPrevented).toBe(true);
    expect(menuButtons()).toHaveLength(1);
    menuButtons()[0]!.click();
    expect(h.sentOfType('sendText')[0]!.text).toBe('src/app.ts:1\nconst a = 1;\n');
  });

  it('ignores other keys, and the keyboard with nothing selected', async () => {
    await openFile();
    const plain = new KeyboardEvent('keydown', { key: 'F10', bubbles: true, cancelable: true });
    body().dispatchEvent(plain);
    const empty = new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true });
    body().dispatchEvent(empty);
    expect([plain.defaultPrevented, empty.defaultPrevented]).toEqual([false, false]);
    expect(menuButtons()).toEqual([]);
  });
});

describe('Send to Claude from a diff', () => {
  const diff = ['@@ -10,4 +10,4 @@', ' const a = 1;', '-const b = 2;', '-const c = 3;', '+const b = 20;', '+const c = 30;', ' return a;', ''].join('\n');
  const lines = () => [...body().querySelectorAll<HTMLElement>('.diff-line')];

  async function openDiff(context: string | null = null): Promise<void> {
    await h.ready(gitState({ files: [gitFile('src/app.ts')] }));
    document.querySelector<HTMLElement>('#git-changes .git-file')!.click();
    h.view.setDiff({ type: 'gitDiff', id: 'ws-a', path: 'src/app.ts', sha: null, diff, truncated: false, context, error: null });
  }

  it('pastes the rows with their markers, numbered by the new file', async () => {
    await openDiff();
    // From inside the context line to inside the first added line; the hunk header is not code.
    const rows = lines();
    select(rows[1]!.querySelector('.diff-text')!, 3, 4, rows[4]!.querySelector('.diff-text')!);
    rightClick();
    menuButtons()[0]!.click();
    expect(h.sentOfType('sendText')).toEqual([
      { type: 'sendText', id: 'ws-a', text: 'src/app.ts:10-11\n const a = 1;\n-const b = 2;\n-const c = 3;\n+const b = 20;\n' },
    ]);
    expect(h.view.isOpen).toBe(false);
  });

  it('numbers removed lines alone by the old file and says so', async () => {
    await openDiff();
    const rows = lines();
    select(rows[2]!.querySelector('.diff-text')!, 0, 2, rows[3]!.querySelector('.diff-text')!);
    rightClick();
    menuButtons()[0]!.click();
    expect(h.sentOfType('sendText')[0]!.text).toBe('src/app.ts (removed):11-12\n-const b = 2;\n-const c = 3;\n');
  });

  it('takes lines shown from a hidden stretch as context', async () => {
    await openDiff(['l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8', 'l9', 'const a = 1;', 'const b = 20;', 'const c = 30;', 'return a;', ''].join('\n'));
    body().querySelector<HTMLButtonElement>('.diff-expand-btn')!.click();
    const shown = body().querySelectorAll<HTMLElement>('.diff-gap-lines .diff-line');
    expect(shown).toHaveLength(9);
    select(shown[8]!.querySelector('.diff-text')!, 0, 2);
    rightClick();
    menuButtons()[0]!.click();
    expect(h.sentOfType('sendText')[0]!.text).toBe('src/app.ts:9\n l9\n');
  });

  it('offers nothing for a selection in the hunk header alone', async () => {
    await openDiff();
    select(lines()[0]!.querySelector('.diff-text')!, 0, 5);
    expect(rightClick().defaultPrevented).toBe(false);
    expect(menuButtons()).toEqual([]);
  });
});
