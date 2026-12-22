// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ControlToHelper } from '../../../shared/protocol/protocol';
import { installChrome } from '../../testing/chrome-mock';
import { loadPanelHtml, makeWorkspace } from '../../testing/fixtures';
import { gitFile } from '../../testing/git-fixtures';
import { createFileTree, type FileTree } from './file-tree-view';

let sent: ControlToHelper[];
let opened: [string, boolean][];
let tree: FileTree;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const rows = () => [...document.querySelectorAll<HTMLElement>('#files-body .tree-row')];
const names = () => rows().map((row) => `${'  '.repeat(Number(row.style.getPropertyValue('--depth')))}${row.querySelector('.tree-name')!.textContent}`);
const row = (path: string) => rows().find((r) => r.dataset.path === path)!;
const answer = (paths: string[], id = 'ws-a', error: string | null = null) => tree.setTree({ type: 'fileTree', id, paths, error });
const PATHS = ['src/app.ts', 'src/lib/util.ts', 'README.md', 'package.json'];

beforeEach(() => {
  installChrome();
  loadPanelHtml();
  sent = [];
  opened = [];
  tree = createFileTree({ send: (message) => (sent.push(message), true), open: (path, pin) => void opened.push([path, pin]) });
});
afterEach(() => vi.unstubAllGlobals());

describe('the Files tree', () => {
  it('asks again for a new file it does not list, not for one that was deleted', () => {
    tree.setWorkspace(makeWorkspace({ id: 'ws-a' }));
    answer(PATHS);
    sent.length = 0;
    tree.setChanged([gitFile('gone.ts', 'D', ' ')]);
    expect(sent).toEqual([]);
    tree.setChanged([gitFile('new.ts', '?', '?')]);
    expect(sent).toEqual([{ type: 'fileTree', id: 'ws-a' }]);
  });

  it('keeps the keyboard on its row through a status poll', () => {
    tree.setWorkspace(makeWorkspace({ id: 'ws-a' }));
    answer(PATHS);
    row('README.md').focus();
    tree.setChanged([gitFile('README.md')]);
    expect((document.activeElement as HTMLElement).dataset.path).toBe('README.md');
  });

  it('asks for the tree when a workspace is shown, and draws it folders first and closed', () => {
    expect($('files-body').textContent).toBe('No workspace.');
    tree.setWorkspace(makeWorkspace({ id: 'ws-a' }));
    expect(sent).toEqual([{ type: 'fileTree', id: 'ws-a' }]);
    expect($('files-body').textContent).toBe('Loading…');
    answer(PATHS);
    expect(names()).toEqual(['src', 'package.json', 'README.md']);
    expect(row('src').getAttribute('aria-expanded')).toBe('false');
  });

  it('opens and closes a folder on click or with the arrow keys, and opens a file on click, pinned on a double-click', () => {
    tree.setWorkspace(makeWorkspace({ id: 'ws-a' }));
    answer(PATHS);
    row('src').click();
    expect(names()).toEqual(['src', '  lib', '  app.ts', 'package.json', 'README.md']);
    row('src/lib').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(names()).toEqual(['src', '  lib', '    util.ts', '  app.ts', 'package.json', 'README.md']);
    row('src/lib').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(names()).toEqual(['src', '  lib', '  app.ts', 'package.json', 'README.md']);
    row('src/app.ts').click();
    row('src/app.ts').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    row('README.md').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(opened).toEqual([
      ['src/app.ts', false],
      ['src/app.ts', true],
      ['README.md', false],
    ]);
  });

  it('filters to a flat list of fuzzy matches, best first, that open the same way', () => {
    tree.setWorkspace(makeWorkspace({ id: 'ws-a' }));
    answer(PATHS);
    const search = $<HTMLInputElement>('files-search');
    search.value = 'util';
    search.dispatchEvent(new Event('input'));
    const matches = [...document.querySelectorAll<HTMLElement>('#files-body .git-file')];
    expect(matches.map((m) => m.title)).toEqual(['src/lib/util.ts']);
    matches[0]!.click();
    expect(opened).toEqual([['src/lib/util.ts', false]]);
    search.value = 'zzz';
    search.dispatchEvent(new Event('input'));
    expect($('files-body').textContent).toBe('No files match.');
    search.value = '';
    search.dispatchEvent(new Event('input'));
    expect(names()).toEqual(['src', 'package.json', 'README.md']);
  });

  it('marks changed files with their status letter, opens the folders down to a file that just changed, and asks again for a new file', () => {
    tree.setWorkspace(makeWorkspace({ id: 'ws-a' }));
    answer(PATHS);
    sent.length = 0;
    tree.setChanged([gitFile('src/lib/util.ts')]);
    expect(names()).toEqual(['src', '  lib', '    util.ts', '  app.ts', 'package.json', 'README.md']);
    expect(row('src/lib/util.ts').querySelector('.git-letter')!.textContent).toBe('M');
    expect(sent).toEqual([]);
    // Closing the folder again holds through the next poll, which only opens folders for files that newly changed.
    row('src/lib').click();
    tree.setChanged([gitFile('src/lib/util.ts')]);
    expect(names()).toEqual(['src', '  lib', '  app.ts', 'package.json', 'README.md']);
    tree.setChanged([gitFile('src/lib/util.ts'), gitFile('src/new.ts', '?', '?')]);
    expect(sent).toEqual([{ type: 'fileTree', id: 'ws-a' }]);
  });

  it('shows an error, refreshes on the button, and ignores an answer for another workspace', () => {
    tree.setWorkspace(makeWorkspace({ id: 'ws-a' }));
    answer([], 'ws-b');
    expect($('files-body').textContent).toBe('Loading…');
    answer([], 'ws-a', 'not a git repository');
    expect($('files-body').textContent).toBe('not a git repository');
    sent.length = 0;
    $('files-refresh').click();
    expect(sent).toEqual([{ type: 'fileTree', id: 'ws-a' }]);
    answer([]);
    expect($('files-body').textContent).toBe('No files.');
  });

  it('gives every row an icon for its kind, folders open or closed', () => {
    tree.setWorkspace(makeWorkspace({ id: 'ws-a' }));
    answer(PATHS);
    const iconOf = (path: string) => row(path).querySelector<SVGSVGElement>('.file-icon')!;
    expect(iconOf('src').querySelector('use')!.getAttribute('href')).toBe('#i-folder');
    expect(iconOf('package.json').querySelector('use')!.getAttribute('href')).toBe('#i-braces');
    expect(iconOf('package.json').dataset.tone).toBe('yellow');
    row('src').click();
    expect(iconOf('src').querySelector('use')!.getAttribute('href')).toBe('#i-folder-open');
    expect(iconOf('src/app.ts').dataset.tone).toBe('blue');
  });

  it('marks the files open in tabs and highlights the one showing, in the tree and in a filter', () => {
    tree.setWorkspace(makeWorkspace({ id: 'ws-a' }));
    answer(PATHS);
    row('src').click();
    tree.setOpen(['src/app.ts', 'README.md'], 'README.md');
    expect(
      rows()
        .filter((r) => r.classList.contains('open'))
        .map((r) => r.dataset.path),
    ).toEqual(['src/app.ts', 'README.md']);
    expect(
      rows()
        .filter((r) => r.classList.contains('selected'))
        .map((r) => r.dataset.path),
    ).toEqual(['README.md']);
    expect(row('README.md').getAttribute('aria-selected')).toBe('true');
    const search = $<HTMLInputElement>('files-search');
    search.value = 'readme';
    search.dispatchEvent(new Event('input'));
    const match = document.querySelector<HTMLElement>('#files-body .git-file')!;
    expect(match.className).toBe('git-file open selected');
    expect(match.querySelector('.file-icon')).not.toBeNull();
    // Switching workspaces forgets the marks until the view reports again.
    tree.setWorkspace(makeWorkspace({ id: 'ws-b' }));
    answer(PATHS, 'ws-b');
    expect(rows().some((r) => r.classList.contains('open'))).toBe(false);
  });

  it('closes every folder from the header’s Collapse folders button', () => {
    tree.setWorkspace(makeWorkspace({ id: 'ws-a' }));
    answer(PATHS);
    row('src').click();
    row('src/lib').click();
    expect(names()).toEqual(['src', '  lib', '    util.ts', '  app.ts', 'package.json', 'README.md']);
    $('files-collapse').click();
    expect(names()).toEqual(['src', 'package.json', 'README.md']);
  });

  it('remembers which folders each workspace had open', () => {
    tree.setWorkspace(makeWorkspace({ id: 'ws-a' }));
    answer(PATHS);
    row('src').click();
    tree.setWorkspace(makeWorkspace({ id: 'ws-b' }));
    answer(PATHS, 'ws-b');
    expect(names()).toEqual(['src', 'package.json', 'README.md']);
    tree.setWorkspace(makeWorkspace({ id: 'ws-a' }));
    answer(PATHS);
    expect(names()).toEqual(['src', '  lib', '  app.ts', 'package.json', 'README.md']);
  });
});
