// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isolateDocumentListeners } from '../../testing/fixtures';
import { GIT_NOW, type GitViewHarness, gitFile, gitState, mountGitView } from '../../testing/git-fixtures';

isolateDocumentListeners();

let h: GitViewHarness;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const tabs = () => [...document.querySelectorAll<HTMLElement>('#diff-tabs .diff-tab')];
const numbers = () => [...document.querySelectorAll('#diff-body .code-num')].map((n) => n.textContent);
const answer = (path: string, content: string, extra: Partial<{ truncated: boolean; binary: boolean; error: string | null }> = {}) =>
  h.view.setFile({ type: 'fileRead', id: 'ws-a', path, content, truncated: false, binary: false, error: null, ...extra });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(GIT_NOW);
  h = mountGitView();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('viewing a file', () => {
  it('opens the view with the path in its bar, asks for the file, and draws it with line numbers and syntax colour', async () => {
    await h.ready();
    h.view.openFile('src/app.ts');
    expect(h.view.isOpen).toBe(true);
    expect($('diff-title').textContent).toBe('src/app.ts');
    expect(h.sentOfType('fileRead')).toEqual([{ type: 'fileRead', id: 'ws-a', path: 'src/app.ts' }]);
    answer('src/app.ts', 'const a = 1;\nexport { a };\n');
    expect(numbers()).toEqual(['1', '2']);
    expect($('diff-meta').textContent).toBe('2 lines · typescript');
    expect($('diff-body').querySelector('.hljs-keyword')!.textContent).toBe('const');
    expect($('diff-body').style.getPropertyValue('--diff-gutter')).toBe('2ch');
  });

  it('escapes a file with no known language, and says when a file is binary or cut short', async () => {
    await h.ready();
    h.view.openFile('notes.txt');
    answer('notes.txt', '<b>not html</b>');
    expect($('diff-body').querySelector('.code-text')!.innerHTML).toBe('&lt;b&gt;not html&lt;/b&gt;');
    expect($('diff-meta').textContent).toBe('1 line · plain text');
    h.view.openFile('pic.png');
    answer('pic.png', '', { binary: true });
    expect($('diff-body').textContent).toBe('A binary file; nothing to show as text.');
    expect($('diff-meta').textContent).toBe('Binary');
    h.view.openFile('big.log');
    answer('big.log', 'x\n', { truncated: true });
    expect($('diff-body').textContent).toContain('File truncated.');
  });

  it('shows a read error, and ignores answers for another file, workspace or a diff of the same path', async () => {
    await h.ready(gitState({ files: [gitFile('a.ts')] }));
    h.view.openFile('a.ts');
    answer('b.ts', 'other');
    answer('a.ts', 'other', { error: null });
    expect(numbers()).toEqual(['1']);
    h.view.setFile({ type: 'fileRead', id: 'ws-b', path: 'a.ts', content: 'x', truncated: false, binary: false, error: null });
    expect(numbers()).toEqual(['1']);
    answer('a.ts', '', { error: 'not a file' });
    expect($('diff-body').textContent).toBe('Could not read the file: not a file');
    // A diff answer for the path is not what the file tab asked for.
    h.view.setDiff({ type: 'gitDiff', id: 'ws-a', path: 'a.ts', sha: null, diff: '+x', truncated: false, context: null, error: null });
    expect($('diff-body').textContent).toBe('Could not read the file: not a file');
  });

  it('tells the Files tree which files are in tabs and which one shows, and puts an icon on each tab', async () => {
    await h.ready(gitState({ files: [gitFile('a.ts')] }));
    h.view.openFile('src/app.ts', true);
    h.view.openFile('README.md');
    expect(h.fileTabs).toEqual({ open: ['src/app.ts', 'README.md'], active: 'README.md' });
    expect(tabs().map((tab) => tab.querySelector<SVGSVGElement>('.file-icon')!.dataset.tone)).toEqual(['blue', 'cyan']);
    // A diff tab showing is not a file showing.
    document.querySelector<HTMLElement>('#git-changes .git-file')!.click();
    expect(h.fileTabs).toEqual({ open: ['src/app.ts'], active: null });
    h.view.close();
    expect(h.fileTabs).toEqual({ open: ['src/app.ts'], active: null });
    h.view.openFile('src/app.ts');
    expect(h.fileTabs).toEqual({ open: ['src/app.ts'], active: 'src/app.ts' });
  });

  it('keeps a file tab apart from the diff tab of the same path, each showing its own thing', async () => {
    await h.ready(gitState({ files: [gitFile('a.ts')] }));
    // The diff tab is pinned, or the file tab would take its place as a new tab takes a preview's.
    document.querySelector<HTMLElement>('#git-changes .git-file')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    h.view.openFile('a.ts', true);
    expect(tabs().map((tab) => tab.className)).toEqual(['diff-tab diff', 'diff-tab file active']);
    expect(h.sentOfType('fileRead')).toHaveLength(1);
    tabs()[0]!.click();
    expect(tabs().map((tab) => tab.classList.contains('active'))).toEqual([true, false]);
    expect(h.sentOfType('gitDiff').map((m) => m.path)).toEqual(['a.ts', 'a.ts']);
    // A status poll that changes the file refreshes the diff tab only when it is the one showing.
    tabs()[1]!.click();
    h.setState(gitState({ files: [gitFile('a.ts', 'M', ' ')] }));
    expect(h.sentOfType('gitDiff')).toHaveLength(2);
    // The file tab is, though: what it shows may have changed with it.
    expect(h.sentOfType('fileRead')).toHaveLength(3);
    // Closing the file tab moves to the diff tab beside it.
    tabs()[1]!.querySelector<HTMLElement>('.diff-tab-close')!.click();
    expect(tabs().map((tab) => tab.className)).toEqual(['diff-tab diff active']);
    expect(h.sentOfType('gitDiff')).toHaveLength(3);
  });
});
