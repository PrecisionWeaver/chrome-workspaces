// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import type { ControlToHelper } from '../../../shared/protocol/protocol';
import type { HistoryEntry, WaitingOn, Workspace, WorkspaceStatus } from '../../../shared/protocol/workspace';
import type { LoopRun } from '../../../shared/workspaces/loops';
import { installChrome } from '../../testing/chrome-mock';
import { isolateDocumentListeners, loadPanelHtml, makeHistoryEntry, makeWorkspace } from '../../testing/fixtures';
import { closeMenu } from '../ui/menu';
import { createWorkspaceList, type WorkspaceList, type WorkspaceListOptions } from './workspace-list';

isolateDocumentListeners();

let fake: ReturnType<typeof installChrome>;
let windowId: number;
let list: WorkspaceList;
let sent: ControlToHelper[];
let data: {
  workspaces: Workspace[];
  statuses: Record<string, WorkspaceStatus>;
  waiting: Record<string, WaitingOn>;
  history: HistoryEntry[];
  loopRuns: Record<string, LoopRun>;
  codeModeDefault: boolean;
};
let currentId: string | null;
let jiraBase: string | null;
/** What the list asked the panel to do, as (action, argument) pairs. */
let actions: Mock<(action: string, detail?: string, extra?: string) => void>;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const flush = () => vi.advanceTimersByTimeAsync(0);
const sentOfType = <T extends ControlToHelper['type']>(type: T) =>
  sent.filter((message): message is Extract<ControlToHelper, { type: T }> => message.type === type);
const rows = () => [...document.querySelectorAll<HTMLElement>('#workspaces li.ws[data-id]')];
const names = () => rows().map((row) => row.querySelector('.name')!.textContent);
const ws = (id: string, overrides: Partial<Workspace> = {}) => makeWorkspace({ id, name: `acme/${id}`, windowId, ...overrides });

beforeEach(() => {
  vi.useFakeTimers();
  fake = installChrome();
  windowId = fake.addWindow('https://example.com/start').windowId;
  loadPanelHtml();
  sent = [];
  data = { workspaces: [], statuses: {}, waiting: {}, history: [], loopRuns: {}, codeModeDefault: false };
  currentId = null;
  jiraBase = null;
  actions = vi.fn();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Builds the list over the test's data; the first workspace is the current one unless said otherwise. */
async function build(overrides: Partial<WorkspaceListOptions> = {}) {
  list = createWorkspaceList({
    send: (message) => void sent.push(message),
    state: () => data,
    current: () => data.workspaces.find((w) => w.id === (currentId ?? data.workspaces[0]?.id)),
    windowId: () => windowId,
    ticketLink: (ticket) => (ticket && jiraBase ? `${jiraBase}/browse/${ticket}` : null),
    open: (w) => actions('open', w.id),
    openShell: (w) => actions('openShell', w.id),
    popOut: (w) => actions('popOut', w.id),
    duplicate: (w) => actions('duplicate', w.id),
    showBeside: (w, edge) => actions('showBeside', w.id, edge),
    onReselect: () => actions('reselect'),
    reorder: (next) => {
      data.workspaces = next;
      actions('reorder', next.map((w) => w.id).join(','));
    },
    ...overrides,
  });
  await flush();
}

/** What the panel does on every state message. */
function state(workspaces: Workspace[], statuses: Record<string, WorkspaceStatus> = {}, waiting: Record<string, WaitingOn> = {}) {
  data = { ...data, workspaces, statuses, waiting };
  list.render();
}
function history(entries: HistoryEntry[]) {
  data = { ...data, history: entries };
  list.render();
}

describe('the rows', () => {
  it('shows each workspace, numbered, with its name and what it is doing', async () => {
    await build();
    state([ws('a'), ws('b')], { a: 'working', b: 'needs_input' });
    expect(names()).toEqual(['acme/a', 'acme/b']);
    expect(rows().map((row) => row.querySelector('.badge')!.textContent)).toEqual(['1', '2']);
    expect(rows().map((row) => row.querySelector<HTMLElement>('.badge')!.dataset.status)).toEqual(['working', 'needs_input']);
    expect(rows()[1]!.getAttribute('aria-label')).toBe('acme/b, needs input');
    expect(rows()[0]!.title).toContain('/Users/me/acme');
  });

  it('says what a waiting workspace is waiting on', async () => {
    await build();
    state([ws('a')], { a: 'needs_input' }, { a: { type: 'permission_prompt', message: 'Claude needs your permission to use Bash' } });
    expect(rows()[0]!.getAttribute('aria-label')).toBe('acme/a, needs permission');
    expect(rows()[0]!.title).toContain('Claude needs your permission to use Bash');
  });

  it('says in the title how many need you and how many finished, each count apart from its words', async () => {
    await build();
    const idle: WaitingOn = { type: 'idle_prompt', message: 'Claude is waiting for your input' };
    const all = [ws('a'), ws('b'), ws('c')];
    const statuses = { a: 'needs_input', b: 'needs_input', c: 'needs_input' } as const;
    const notices = () => [...$('list-title').querySelectorAll<HTMLElement>('.notice')].map((n) => [n.dataset.status, n.textContent]);
    state(all, statuses, { b: idle, c: idle });
    expect(notices()).toEqual([
      ['needs_input', '1 needs you'],
      ['finished', '2 finished'],
    ]);
    expect($('list-title').querySelector('.count')!.textContent).toBe('1');
    expect($('list-title').title).toBe('1 needs you, 2 finished');
    // As many in all, but one more is a question.
    state(all, statuses, { c: idle });
    expect(notices()).toEqual([
      ['needs_input', '2 need you'],
      ['finished', '1 finished'],
    ]);
    state(all, { c: 'needs_input' }, { c: idle });
    expect(notices()).toEqual([['finished', '1 finished']]);
    state([ws('a')]);
    expect($('list-title').textContent).toBe('');
    expect($('list-title').title).toBe('');
  });

  it('marks the current workspace, pinned ones, a windowless one, and the colour it was given', async () => {
    await build();
    state([ws('a', { pinned: true, color: 'blue' }), ws('b', { windowId: null })]);
    expect(rows()[0]!.classList.contains('current')).toBe(true);
    expect(rows()[0]!.getAttribute('aria-current')).toBe('true');
    expect(rows()[0]!.querySelector('.pin')).not.toBeNull();
    expect(rows()[0]!.getAttribute('aria-label')).toContain('pinned');
    expect(rows()[0]!.querySelector<HTMLElement>('.badge')!.dataset.group).toBe('blue');
    expect(rows()[1]!.querySelector('.pin')).toBeNull();
    expect(rows()[1]!.hasAttribute('aria-current')).toBe(false);
    expect(rows()[1]!.querySelector('.name')!.classList.contains('windowless')).toBe(true);
  });

  it('wears the tab group’s colour when the workspace is in one, and follows the group as it changes', async () => {
    const tab = fake.addTab(windowId, 'https://example.com/a');
    const groupId = fake.addGroup([tab.id]);
    await fake.mock.tabGroups.update(groupId, { color: 'red' as chrome.tabGroups.Color });
    await build();
    state([ws('a', { groupId, color: 'blue' })]);
    const badge = () => rows()[0]!.querySelector<HTMLElement>('.badge')!;
    expect(badge().dataset.group).toBe('red');
    expect(rows()[0]!.title).toContain('Tab group');
    await fake.mock.tabGroups.update(groupId, { color: 'green' as chrome.tabGroups.Color });
    fake.events.tabGroups.onUpdated.emit(fake.group(groupId)!);
    await flush();
    expect(badge().dataset.group).toBe('green');
  });

  it('says there is nothing yet', async () => {
    await build();
    state([]);
    expect(document.querySelector('#workspaces .list-empty')!.textContent).toBe('No workspaces yet');
  });
});

describe('the filter', () => {
  it('shows – for a row hidden by the search, keeping each workspace’s own number', async () => {
    await build();
    state(['a', 'b', 'c', 'd', 'e'].map((id) => ws(id)));
    expect($('list-search').hidden).toBe(false);
    $<HTMLInputElement>('list-search').value = 'acme/d';
    $('list-search').dispatchEvent(new Event('input'));
    expect(names()).toEqual(['acme/d']);
    expect(rows()[0]!.querySelector('.badge')!.textContent).toBe('4');
  });

  it('hides the box until there are five, and says when nothing matches', async () => {
    await build();
    state([ws('a')]);
    expect($('list-search').hidden).toBe(true);
    state(['a', 'b', 'c', 'd', 'e'].map((id) => ws(id)));
    $<HTMLInputElement>('list-search').value = 'zzz';
    $('list-search').dispatchEvent(new Event('input'));
    expect(rows()).toHaveLength(0);
    expect(document.querySelector('#workspaces .list-empty')!.textContent).toBe('No workspace matches');
    // The box stays while it holds a filter, even once the list is short again.
    state([ws('a')]);
    expect($('list-search').hidden).toBe(false);
  });

  it('clears the filter on Escape', async () => {
    await build();
    state(['a', 'b', 'c', 'd', 'e'].map((id) => ws(id)));
    $<HTMLInputElement>('list-search').value = 'acme/d';
    $('list-search').dispatchEvent(new Event('input'));
    $('list-search').dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
    expect(names()).toEqual(['acme/d']);
    $('list-search').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect($<HTMLInputElement>('list-search').value).toBe('');
    expect(names()).toHaveLength(5);
  });
});

describe('clicking a row', () => {
  it('opens another workspace, and tells the panel when the current one is clicked again', async () => {
    await build();
    state([ws('a'), ws('b')]);
    rows()[1]!.click();
    expect(actions).toHaveBeenLastCalledWith('open', 'b');
    rows()[0]!.click();
    expect(actions).toHaveBeenLastCalledWith('reselect');
  });

  it('opens a workspace in its own window from its row, without selecting it', async () => {
    await build();
    state([ws('a'), ws('b')]);
    const popOut = rows()[1]!.querySelector<HTMLButtonElement>('.pop-out')!;
    expect(popOut.querySelector('use')?.getAttribute('href')).toBe('#i-external');
    popOut.click();
    expect(actions).toHaveBeenCalledWith('popOut', 'b');
    expect(actions).not.toHaveBeenCalledWith('open', 'b');
  });
});

describe('archiving', () => {
  const remove = () => rows()[0]!.querySelector<HTMLButtonElement>('.remove')!;

  it('asks twice, and the first click disarms after three seconds', async () => {
    await build();
    state([ws('a')]);
    remove().click();
    expect(remove().textContent).toBe('archive?');
    expect(remove().classList.contains('armed')).toBe(true);
    expect(sentOfType('remove')).toEqual([]);
    vi.advanceTimersByTime(3000);
    expect(remove().textContent).toBe('');
    expect(remove().querySelector('use')?.getAttribute('href')).toBe('#i-x');
    remove().click();
    remove().click();
    expect(sentOfType('remove')).toEqual([{ type: 'remove', id: 'a' }]);
    expect(actions).not.toHaveBeenCalledWith('open', 'a');
  });

  it('keeps the confirmation through a redraw, so the second click still lands', async () => {
    await build();
    state([ws('a')]);
    remove().click();
    state([ws('a')]);
    expect(remove().textContent).toBe('archive?');
    remove().click();
    expect(sentOfType('remove')).toEqual([{ type: 'remove', id: 'a' }]);
  });
});

describe('the context menu', () => {
  const menuButtons = () => [...document.querySelectorAll<HTMLButtonElement>('.ctx-menu > button')];
  const openMenu = async (workspace: Workspace) => {
    await build();
    state([workspace]);
    rows()[0]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
  };

  it('offers pin, archive, archive and close, rename, a shell, earlier conversations and the other mode', async () => {
    await openMenu(ws('a'));
    expect(menuButtons().map((b) => b.textContent)).toEqual([
      'Pin to top',
      'Archive',
      'Archive & close tabs',
      'Rename',
      'Open a shell here',
      'Duplicate',
      'Resume an earlier conversation…',
      'Switch to Code Mode',
    ]);
  });

  it('offers to open a workspace that has no window in this one, as a tab group', async () => {
    await openMenu(ws('a', { windowId: null }));
    expect(menuButtons().map((b) => b.textContent)).toContain('Open in this window');
    menuButtons()
      .find((b) => b.textContent === 'Open in this window')!
      .click();
    expect(sentOfType('join')).toEqual([{ type: 'join', id: 'a', windowId }]);
  });

  it('duplicates the workspace', async () => {
    await openMenu(ws('a'));
    menuButtons()
      .find((b) => b.textContent === 'Duplicate')!
      .click();
    expect(actions).toHaveBeenCalledWith('duplicate', 'a');
  });

  it('offers to show another workspace below or to the right of the one in view, but not the one in view itself', async () => {
    await build();
    state([ws('a'), ws('b')]);
    rows()[1]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    menuButtons()
      .find((b) => b.textContent === 'Show below current')!
      .click();
    expect(actions).toHaveBeenCalledWith('showBeside', 'b', 'bottom');
    rows()[1]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    menuButtons()
      .find((b) => b.textContent === 'Show right of current')!
      .click();
    expect(actions).toHaveBeenCalledWith('showBeside', 'b', 'right');
    rows()[0]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    expect(menuButtons().map((b) => b.textContent)).not.toContain('Show below current');
  });

  it('offers only the mode a workspace is not in, and asks the helper to switch to it', async () => {
    const offered = () => menuButtons().filter((b) => b.textContent?.startsWith('Switch to'));
    await openMenu(ws('a', { codeMode: true }));
    expect(offered().map((b) => b.textContent)).toEqual(['Switch to Chrome tools']);
    offered()[0]!.click();
    expect(sentOfType('switchCodeMode')).toEqual([{ type: 'switchCodeMode', id: 'a', codeMode: false }]);

    state([ws('a', { codeMode: false })]);
    rows()[0]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(offered().map((b) => b.textContent)).toEqual(['Switch to Code Mode']);
    offered()[0]!.click();
    expect(sentOfType('switchCodeMode').at(-1)).toEqual({ type: 'switchCodeMode', id: 'a', codeMode: true });

    // A workspace that picked none is in the mode claude's own settings give it.
    data = { ...data, codeModeDefault: true };
    state([ws('a')]);
    rows()[0]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(offered().map((b) => b.textContent)).toEqual(['Switch to Chrome tools']);
  });

  it('marks a row that picked Chrome tools with a Chrome icon and Code Mode with a terminal, and leaves no pick bare', async () => {
    await build();
    const fromOlderHelper = { ...ws('d'), codeMode: undefined } as unknown as Workspace;
    state([ws('a', { codeMode: true }), ws('b', { codeMode: false }), ws('c'), fromOlderHelper]);
    expect(rows().map((row) => row.querySelector('.mode')?.textContent ?? null)).toEqual(['', '', null, null]);
    const code = rows()[0]!.querySelector('.mode')!;
    expect(code.querySelector('use')?.getAttribute('href')).toBe('#i-terminal');
    expect(code.getAttribute('aria-label')).toBe('Code Mode');
    const chrome = rows()[1]!.querySelector('.mode')!;
    expect(chrome.querySelector('use')?.getAttribute('href')).toBe('#i-chrome');
    expect(chrome.getAttribute('aria-label')).toBe('Chrome tools');
  });

  it('tags a row running a loop with the step it is on, beside the Chrome icon, and marks a run waiting on you', async () => {
    await build();
    const run = (sent: number, state: LoopRun['state']): LoopRun => ({
      loop: 'PR review',
      steps: [
        { prompt: 'review', gate: false },
        { prompt: 'draft', gate: false },
        { prompt: 'post it', gate: true },
      ],
      sent,
      state,
      sentAt: '2026-01-01T00:00:00.000Z',
    });
    data = { ...data, loopRuns: { a: run(2, 'running'), b: run(3, 'gate') } };
    state([ws('a'), ws('b', { codeMode: false }), ws('c')]);
    const tags = rows().map((row) => row.querySelector<HTMLElement>('.loop-tag'));
    expect(tags.map((tag) => tag?.textContent ?? null)).toEqual(['2/3', '3/3', null]);
    expect(tags[0]!.title).toBe('Loop "PR review": Step 2 of 3 is with Claude');
    expect(tags.map((tag) => tag?.dataset.state ?? null)).toEqual(['running', 'gate', null]);
    expect([...rows()[1]!.querySelector('.marks')!.children].map((mark) => mark.className)).toEqual(['loop-tag', 'mode chrome']);

    data = { ...data, loopRuns: {} };
    list.render();
    expect(rows()[0]!.querySelector('.marks')).toBeNull();
  });

  it('marks a row a loop made with the loop icon between runs, and leaves it to the step tag while one runs', async () => {
    await build();
    state([ws('a', { loop: 'PR review', codeMode: true }), ws('b')]);
    const made = rows()[0]!.querySelector('.mode.loop')!;
    expect(made.querySelector('use')?.getAttribute('href')).toBe('#i-repeat');
    expect(made.getAttribute('aria-label')).toBe('Loop PR review');
    expect([...rows()[0]!.querySelector('.marks')!.children].map((mark) => mark.className)).toEqual(['mode loop', 'mode code']);
    expect(rows()[1]!.querySelector('.marks')).toBeNull();

    data = {
      ...data,
      loopRuns: { a: { loop: 'PR review', steps: [{ prompt: 'review', gate: false }], sent: 1, state: 'running', sentAt: '2026-01-01T00:00:00.000Z' } },
    };
    list.render();
    expect(rows()[0]!.querySelector('.mode.loop')).toBeNull();
    expect(rows()[0]!.querySelector('.loop-tag')!.textContent).toBe('1/1');
  });

  it('nests what a workspace started under it, unnumbered, and folds them away, remembering it', async () => {
    await build();
    state([ws('w'), ws('a'), ws('r1', { parent: 'w' }), ws('r2', { parent: 'w' })]);
    expect(names()).toEqual(['acme/w', 'acme/r1', 'acme/r2', 'acme/a']);
    expect(rows().map((row) => row.querySelector('.badge')!.textContent)).toEqual(['1', '', '', '2']);
    expect(rows().map((row) => row.classList.contains('nested'))).toEqual([false, true, true, false]);
    const fold = rows()[0]!.querySelector<HTMLButtonElement>('.fold')!;
    // The caret comes before the name, and the count is only in its tip.
    expect(fold.nextElementSibling!.classList.contains('name')).toBe(true);
    expect(fold.title).toBe('Fold away the 2 workspaces it started');
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    fold.click();
    expect(actions).not.toHaveBeenCalledWith('open', 'w');
    expect(names()).toEqual(['acme/w', 'acme/a']);
    expect(rows()[0]!.querySelector('.fold')!.getAttribute('aria-expanded')).toBe('false');
    await flush();
    expect(await chrome.storage.local.get('foldedParents')).toEqual({ foldedParents: ['w'] });

    // A panel opened later starts with them folded.
    await build();
    state([ws('w'), ws('a'), ws('r1', { parent: 'w' }), ws('r2', { parent: 'w' })]);
    expect(names()).toEqual(['acme/w', 'acme/a']);
  });

  it('moves a nested workspace out from under its parent, and offers it only on a nested one', async () => {
    await build();
    state([ws('w', { name: 'Conductor' }), ws('r1', { parent: 'w' })]);
    rows()[1]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    const item = menuButtons().find((b) => b.textContent === 'Move out of “Conductor”');
    expect(item).toBeDefined();
    item!.click();
    expect(sentOfType('mark')).toEqual([{ type: 'mark', id: 'r1', parent: null }]);
    rows()[0]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    expect(menuButtons().some((b) => b.textContent?.startsWith('Move out of'))).toBe(false);
  });

  it('pins and unpins', async () => {
    await openMenu(ws('a'));
    menuButtons()[0]!.click();
    expect(sentOfType('mark')).toEqual([{ type: 'mark', id: 'a', pinned: true }]);
    state([ws('a', { pinned: true })]);
    rows()[0]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(menuButtons()[0]!.textContent).toBe('Unpin');
    menuButtons()[0]!.click();
    expect(sentOfType('mark').at(-1)).toEqual({ type: 'mark', id: 'a', pinned: false });
  });

  it('archives with or without closing the tabs', async () => {
    await openMenu(ws('a'));
    menuButtons()[1]!.click();
    rows()[0]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    menuButtons()[2]!.click();
    expect(sentOfType('remove')).toEqual([
      { type: 'remove', id: 'a' },
      { type: 'remove', id: 'a', closeTabs: true },
    ]);
  });

  it('starts a rename, and opens a shell in the workspace’s directory', async () => {
    await openMenu(ws('a'));
    menuButtons()[3]!.click();
    expect(document.querySelector<HTMLInputElement>('input.rename')!.value).toBe('acme/a');
    rows()[0]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    menuButtons()
      .find((b) => b.textContent === 'Open a shell here')!
      .click();
    expect(actions).toHaveBeenCalledWith('openShell', 'a');
  });

  it('asks for earlier conversations, lists them where the menu was, and resumes the one picked', async () => {
    await openMenu(ws('a'));
    menuButtons()
      .find((b) => b.textContent === 'Resume an earlier conversation…')!
      .click();
    expect(sentOfType('listSessions')).toEqual([{ type: 'listSessions', id: 'a' }]);
    list.showSessions({
      type: 'sessions',
      id: 'a',
      sessions: [
        { id: '22222222-2222-2222-2222-222222222222', startedAt: '2026-02-01T10:00:00Z', status: 'idle', firstPrompt: 'and the tests', codeMode: true },
        { id: '11111111-1111-1111-1111-111111111111', startedAt: '2026-01-01T10:00:00Z', status: null, firstPrompt: null, codeMode: null },
      ],
    });
    const menu = document.querySelector<HTMLElement>('.ctx-menu')!;
    expect(menu.style.left).toBe('10px');
    const labels = menuButtons().map((b) => b.textContent);
    expect(labels[0]).toContain('and the tests');
    expect(labels[0]).toContain('· Code Mode');
    expect(labels[1]).not.toContain('Code Mode');
    expect(labels[0]).toContain('current');
    expect(menuButtons()[0]!.disabled).toBe(true);
    expect(menuButtons()[0]!.title).toBe('The conversation this workspace is on now');
    expect(labels[1]).toContain('no prompt recorded');
    expect(menuButtons()[1]!.title).toBe('End the current session and resume this one, in the mode it was started in');
    menuButtons()[1]!.click();
    expect(sentOfType('resumeSession')).toEqual([{ type: 'resumeSession', id: 'a', sessionId: '11111111-1111-1111-1111-111111111111' }]);
    list.showSessions({ type: 'sessions', id: 'a', sessions: [] });
    expect(menuButtons().map((b) => b.textContent)).toEqual(['No earlier conversation is recorded']);
    expect(menuButtons()[0]!.disabled).toBe(true);
  });

  it('offers the ticket once the Jira site is known', async () => {
    await openMenu(ws('a', { ticket: 'PROJ-123' }));
    expect(menuButtons().map((b) => b.textContent)).not.toContain('Open PROJ-123');
    jiraBase = 'https://jira.example.com';
    rows()[0]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    menuButtons()
      .find((b) => b.textContent === 'Open PROJ-123')!
      .click();
    expect(fake.mock.tabs.create).toHaveBeenCalledWith({ url: 'https://jira.example.com/browse/PROJ-123' });
  });

  it('colours a workspace, and its tab group too', async () => {
    const tab = fake.addTab(windowId, 'https://example.com/a');
    const groupId = fake.addGroup([tab.id]);
    await openMenu(ws('a', { groupId }));
    const swatches = [...document.querySelectorAll<HTMLButtonElement>('.ctx-swatches .swatch')];
    expect(swatches).toHaveLength(10);
    expect(swatches[0]!.textContent).toBe('×');
    expect(swatches[0]!.title).toBe('No color');
    // In a tab group the group's colour is the one shown, so that is the one marked.
    expect(swatches.find((s) => s.classList.contains('selected'))!.title).toBe('grey');
    swatches[2]!.click();
    await flush();
    expect(sentOfType('mark')).toEqual([{ type: 'mark', id: 'a', color: 'blue' }]);
    expect(fake.group(groupId)?.color).toBe('blue');
    expect(rows()[0]!.querySelector<HTMLElement>('.badge')!.dataset.group).toBe('blue');
  });

  it('clears a colour without touching the tab group, and recolours a group that has gone quietly', async () => {
    await openMenu(ws('a', { color: 'red' as chrome.tabGroups.Color }));
    const swatches = () => [...document.querySelectorAll<HTMLButtonElement>('.ctx-swatches .swatch')];
    expect(swatches().find((s) => s.classList.contains('selected'))!.title).toBe('red');
    swatches()[0]!.click();
    expect(sentOfType('mark')).toEqual([{ type: 'mark', id: 'a', color: null }]);
    expect(fake.mock.tabGroups.update).not.toHaveBeenCalled();

    state([ws('a', { groupId: 999 })]);
    rows()[0]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    swatches()[2]!.click();
    await flush();
    expect(sentOfType('mark').at(-1)).toEqual({ type: 'mark', id: 'a', color: 'blue' });
  });
});

describe('selecting several', () => {
  const click = (index: number, init: MouseEventInit = {}) =>
    rows()[index]!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
  const rightClick = (index: number) => rows()[index]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  const press = (target: Element, key: string, shiftKey = false) => {
    const event = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
  };
  const selected = () =>
    rows()
      .filter((row) => row.classList.contains('selected'))
      .map((row) => row.dataset.id);
  const menuButtons = () => [...document.querySelectorAll<HTMLButtonElement>('.ctx-menu > button')];
  const choose = (label: string) =>
    menuButtons()
      .find((b) => b.textContent === label)!
      .click();
  const four = () => [ws('a'), ws('b'), ws('c'), ws('d')];
  // A menu a test leaves open takes the next one's Escape.
  beforeEach(closeMenu);

  it('picks rows with ⌘-click without opening them, and a plain click ends it', async () => {
    await build();
    state(four());
    click(1, { metaKey: true });
    click(3, { metaKey: true });
    expect(selected()).toEqual(['b', 'd']);
    expect(rows()[1]!.getAttribute('aria-description')).toBe('Selected');
    expect(actions).not.toHaveBeenCalled();
    click(1, { metaKey: true });
    expect(selected()).toEqual(['d']);
    expect(rows()[1]!.hasAttribute('aria-description')).toBe(false);
    click(2);
    expect(selected()).toEqual([]);
    expect(actions).toHaveBeenLastCalledWith('open', 'c');
  });

  it('ends with a click on the empty space of the list, but not a ⌘- or Shift-click that misses a row', async () => {
    await build();
    state(four());
    click(1, { metaKey: true });
    click(2, { metaKey: true });
    const miss = (init: MouseEventInit = {}) => $('workspaces').dispatchEvent(new MouseEvent('click', { bubbles: true, ...init }));
    miss({ metaKey: true });
    miss({ shiftKey: true });
    expect(selected()).toEqual(['b', 'c']);
    miss();
    expect(selected()).toEqual([]);
    expect(actions).not.toHaveBeenCalled();
  });

  it('picks a range with Shift-click, from the workspace in view or the last one clicked', async () => {
    await build();
    state(four());
    click(2, { shiftKey: true });
    expect(selected()).toEqual(['a', 'b', 'c']);
    click(3);
    click(2, { shiftKey: true });
    expect(selected()).toEqual(['c', 'd']);
  });

  it('keeps the selection through a redraw, and drops a workspace the filter hides', async () => {
    await build();
    state(four());
    click(1, { metaKey: true });
    click(2, { metaKey: true });
    state(four(), { b: 'working' });
    expect(selected()).toEqual(['b', 'c']);
    $<HTMLInputElement>('list-search').value = 'acme/b';
    $('list-search').dispatchEvent(new Event('input'));
    $<HTMLInputElement>('list-search').value = '';
    $('list-search').dispatchEvent(new Event('input'));
    expect(selected()).toEqual(['b']);
  });

  it('offers what fits them all, counted, and archives each', async () => {
    await build();
    state(four());
    click(1, { metaKey: true });
    click(2, { metaKey: true });
    rightClick(2);
    expect(menuButtons().map((b) => b.textContent)).toEqual(['Pin 2 to top', 'Archive 2', 'Archive 2 & close tabs']);
    choose('Archive 2');
    expect(sentOfType('remove')).toEqual([
      { type: 'remove', id: 'b' },
      { type: 'remove', id: 'c' },
    ]);
    expect(selected()).toEqual([]);
  });

  it('leaves out one that went while the menu was open, and closes tabs when asked', async () => {
    await build();
    state(four());
    click(1, { metaKey: true });
    click(2, { metaKey: true });
    rightClick(1);
    state([ws('a'), ws('c'), ws('d')]);
    choose('Archive 2 & close tabs');
    expect(sentOfType('remove')).toEqual([{ type: 'remove', id: 'c', closeTabs: true }]);
  });

  it('pins those that are not pinned, and unpins when all are', async () => {
    await build();
    state([ws('a', { pinned: true }), ws('b')]);
    click(0, { metaKey: true });
    click(1, { metaKey: true });
    rightClick(0);
    choose('Pin 2 to top');
    expect(sentOfType('mark')).toEqual([{ type: 'mark', id: 'b', pinned: true }]);
    sent = [];
    state([ws('a', { pinned: true }), ws('b', { pinned: true })]);
    click(0, { metaKey: true });
    click(1, { metaKey: true });
    rightClick(0);
    choose('Unpin 2');
    expect(sentOfType('mark')).toEqual([
      { type: 'mark', id: 'b', pinned: false },
      { type: 'mark', id: 'a', pinned: false },
    ]);
  });

  it('colours them all, marking a colour only when they share it', async () => {
    await build();
    state([ws('a', { color: 'red' }), ws('b', { color: 'red' }), ws('c')]);
    const swatches = () => [...document.querySelectorAll<HTMLButtonElement>('.ctx-swatches .swatch')];
    const marked = () =>
      swatches()
        .filter((s) => s.classList.contains('selected'))
        .map((s) => s.title);
    click(0, { metaKey: true });
    click(1, { metaKey: true });
    rightClick(0);
    expect(marked()).toEqual(['red']);
    click(2, { metaKey: true });
    rightClick(0);
    expect(marked()).toEqual([]);
    swatches()
      .find((s) => s.title === 'blue')!
      .click();
    expect(sentOfType('mark')).toEqual(['a', 'b', 'c'].map((id) => ({ type: 'mark', id, color: 'blue' })));
  });

  it('gives a row outside the selection its own menu, and ends the selection', async () => {
    await build();
    state(four());
    click(1, { metaKey: true });
    click(2, { metaKey: true });
    rightClick(3);
    expect(menuButtons().map((b) => b.textContent)).toContain('Rename');
    expect(selected()).toEqual([]);
  });

  it('gives a lone selected row the full menu', async () => {
    await build();
    state(four());
    click(1, { metaKey: true });
    rightClick(1);
    expect(menuButtons().map((b) => b.textContent)).toContain('Rename');
  });

  it('works from the keyboard: Shift+Space, Shift with the arrows, and Escape', async () => {
    await build();
    state(four());
    history([makeHistoryEntry({ id: 'h1' })]);
    document.querySelector<HTMLElement>('.archived-toggle')!.click();
    rows()[1]!.focus();
    press(rows()[1]!, 'ArrowDown', true);
    press(rows()[2]!, 'ArrowDown', true);
    expect(selected()).toEqual(['b', 'c', 'd']);
    expect(document.activeElement).toBe(rows()[3]!);
    // The archived ones below are not part of it.
    press(rows()[3]!, 'ArrowDown', true);
    expect(document.activeElement).toBe(rows()[3]!);
    press(rows()[3]!, 'ArrowUp', true);
    expect(selected()).toEqual(['b', 'c']);
    press(rows()[0]!, ' ', true);
    expect(selected()).toEqual(['a', 'b', 'c']);
    expect(actions).not.toHaveBeenCalled();
    const outside = vi.fn();
    document.body.addEventListener('keydown', outside);
    press(rows()[0]!, 'Escape');
    expect(selected()).toEqual([]);
    expect(outside).not.toHaveBeenCalled();
    press(rows()[0]!, 'Escape');
    expect(outside).toHaveBeenCalledTimes(1);
    document.body.removeEventListener('keydown', outside);
  });

  it('does not take two quick ⌘-clicks on a name for a rename', async () => {
    await build();
    state(four());
    rows()[1]!
      .querySelector('.name')!
      .dispatchEvent(new MouseEvent('dblclick', { bubbles: true, metaKey: true }));
    expect(document.querySelector('input.rename')).toBeNull();
  });
});

describe('renaming', () => {
  const startRename = async (workspace = ws('a')) => {
    await build();
    state([workspace]);
    rows()[0]!
      .querySelector('.name')!
      .dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    return document.querySelector<HTMLInputElement>('input.rename')!;
  };

  it('swaps the name for a box holding it, and sends the new one on Enter', async () => {
    const input = await startRename();
    expect(input.value).toBe('acme/a');
    expect(document.activeElement).toBe(input);
    input.value = ' acme/renamed ';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(sentOfType('rename')).toEqual([{ type: 'rename', id: 'a', name: 'acme/renamed' }]);
    expect(document.querySelector('input.rename')).toBeNull();
    expect(actions).not.toHaveBeenCalledWith('open', 'a');
  });

  it('sends nothing on Escape, for an unchanged or blank name, and only once if blur follows', async () => {
    let input = await startRename();
    input.value = 'changed';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    input.dispatchEvent(new Event('blur'));
    expect(sentOfType('rename')).toEqual([]);
    input = await startRename();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    input = await startRename();
    input.value = '   ';
    input.dispatchEvent(new Event('blur'));
    expect(sentOfType('rename')).toEqual([]);
  });

  it('keeps the list from redrawing while the name is being edited, and catches up after', async () => {
    const input = await startRename();
    state([ws('a'), ws('b')]);
    expect(rows()).toHaveLength(1);
    expect(document.querySelector('input.rename')).toBe(input);
    input.dispatchEvent(new Event('blur'));
    expect(names()).toEqual(['acme/a', 'acme/b']);
  });

  it('does not select the row when the box is clicked, nor let its keys reach the list', async () => {
    const input = await startRename();
    input.click();
    expect(actions).not.toHaveBeenCalled();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(input);
  });
});

describe('the keyboard in the list', () => {
  const key = (target: Element, key: string) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
  };

  // A list rather than a listbox: an option's children are presentational, so its pop-out, archive and fold buttons were out of reach.
  it('is a list with one tab stop, the current workspace', async () => {
    await build();
    currentId = 'b';
    state([ws('a'), ws('b'), ws('c')]);
    expect($('workspaces').getAttribute('role')).toBe('list');
    expect(rows().map((row) => row.tabIndex)).toEqual([-1, 0, -1]);
    expect(rows().map((row) => row.getAttribute('role'))).toEqual([null, null, null]);
  });

  it('falls back to the first row as the tab stop when none is current', async () => {
    await build({ current: () => undefined });
    state([ws('a'), ws('b')]);
    expect(rows().map((row) => row.tabIndex)).toEqual([0, -1]);
  });

  it('moves focus with the arrows, stopping at the ends', async () => {
    await build();
    state([ws('a'), ws('b'), ws('c')]);
    rows()[0]!.focus();
    expect(key(rows()[0]!, 'ArrowDown').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(rows()[1]!);
    key(rows()[1]!, 'End');
    expect(document.activeElement).toBe(rows()[2]!);
    key(rows()[2]!, 'ArrowDown');
    expect(document.activeElement).toBe(rows()[2]!);
    key(rows()[2]!, 'Home');
    expect(document.activeElement).toBe(rows()[0]!);
    expect(key(rows()[0]!, 'a').defaultPrevented).toBe(false);
  });

  it('keeps focus on a row through redraws', async () => {
    await build();
    state([ws('a'), ws('b')]);
    rows()[1]!.focus();
    state([ws('a'), ws('b')], { a: 'working' });
    expect(document.activeElement).toBe(rows()[1]!);
  });

  it('opens on Enter or Space, and starts a rename on F2', async () => {
    await build();
    state([ws('a'), ws('b')]);
    expect(key(rows()[1]!, 'Enter').defaultPrevented).toBe(true);
    expect(actions).toHaveBeenLastCalledWith('open', 'b');
    key(rows()[0]!, ' ');
    expect(actions).toHaveBeenLastCalledWith('reselect');
    key(rows()[1]!, 'F2');
    expect(document.querySelector<HTMLInputElement>('input.rename')!.value).toBe('acme/b');
  });

  it('leaves Enter and Space on a row’s own button to that button', async () => {
    await build();
    state([ws('a'), ws('b')]);
    const remove = rows()[1]!.querySelector<HTMLElement>('.remove')!;
    expect(key(remove, 'Enter').defaultPrevented).toBe(false);
    expect(key(remove, ' ').defaultPrevented).toBe(false);
    expect(actions).not.toHaveBeenCalled();
    // The arrows still move among the rows from there.
    key(remove, 'ArrowUp');
    expect(document.activeElement).toBe(rows()[0]!);
  });

  it('ignores Enter and F2 from outside a row', async () => {
    await build();
    state([ws('a')]);
    key($('workspaces'), 'Enter');
    key($('workspaces'), 'F2');
    expect(actions).not.toHaveBeenCalled();
    expect(document.querySelector('input.rename')).toBeNull();
  });
});

describe('reordering by dragging', () => {
  const drag = (type: string, target: Element, init: { clientY?: number } = {}) => {
    const event = new Event(type, { bubbles: true, cancelable: true }) as Event & Record<string, unknown>;
    event.dataTransfer = { setData() {}, effectAllowed: '' };
    event.clientY = init.clientY ?? 0;
    target.dispatchEvent(event);
    return event;
  };

  it('moves a workspace after the one it is dropped on, in the lower half', async () => {
    await build();
    state([ws('a'), ws('b'), ws('c')]);
    const [a, , c] = rows() as [HTMLElement, HTMLElement, HTMLElement];
    expect(a.draggable).toBe(true);
    drag('dragstart', a);
    expect(a.classList.contains('dragging')).toBe(true);
    c.getBoundingClientRect = () => ({ top: 0, height: 10 }) as DOMRect;
    expect(drag('dragover', c, { clientY: 9 }).defaultPrevented).toBe(true);
    expect(c.classList.contains('drop-after')).toBe(true);
    drag('drop', c);
    expect(actions).toHaveBeenCalledWith('reorder', 'b,c,a');
    expect(sentOfType('move')).toEqual([{ type: 'move', id: 'a', index: 2 }]);
    drag('dragend', a);
    expect(names()).toEqual(['acme/b', 'acme/c', 'acme/a']);
  });

  it('moves it before the one dropped on, in the upper half', async () => {
    await build();
    state([ws('a'), ws('b'), ws('c')]);
    const [, , c] = rows() as [HTMLElement, HTMLElement, HTMLElement];
    drag('dragstart', c);
    const a = rows()[0]!;
    a.getBoundingClientRect = () => ({ top: 0, height: 10 }) as DOMRect;
    drag('dragover', a, { clientY: 1 });
    expect(a.classList.contains('drop-before')).toBe(true);
    drag('drop', a);
    expect(sentOfType('move')).toEqual([{ type: 'move', id: 'c', index: 0 }]);
  });

  it('ignores a drop on itself, and a dragover when nothing is being dragged', async () => {
    await build();
    state([ws('a'), ws('b')]);
    const a = rows()[0]!;
    expect(drag('dragover', a).defaultPrevented).toBe(false);
    drag('dragstart', a);
    drag('drop', a);
    expect(sentOfType('move')).toEqual([]);
    expect(actions).not.toHaveBeenCalledWith('reorder', expect.anything());
  });

  it('clears the drop marks when the drag leaves a row', async () => {
    await build();
    state([ws('a'), ws('b')]);
    const [a, b] = rows() as [HTMLElement, HTMLElement];
    drag('dragstart', a);
    drag('dragover', b);
    drag('dragleave', b);
    expect(b.classList.contains('drop-before') || b.classList.contains('drop-after')).toBe(false);
  });

  it('holds off redrawing during a drag', async () => {
    await build();
    state([ws('a'), ws('b')]);
    drag('dragstart', rows()[0]!);
    state([ws('a'), ws('b'), ws('c')]);
    expect(names()).toEqual(['acme/a', 'acme/b']);
    drag('dragend', rows()[0]!);
    expect(names()).toEqual(['acme/a', 'acme/b', 'acme/c']);
  });
});

describe('archived workspaces', () => {
  const entries: HistoryEntry[] = [makeHistoryEntry({ id: 'h1', name: 'old/one', resumeId: 'r1' }), makeHistoryEntry({ id: 'h2', name: 'old/two' })];
  const toggle = () => document.querySelector<HTMLElement>('.archived-toggle');
  const closed = () => [...document.querySelectorAll<HTMLElement>('.ws.closed')];

  it('folds them under a count, and opens the list on click', async () => {
    await build();
    history(entries);
    expect(toggle()!.textContent).toBe('Archived (2)');
    expect(toggle()!.querySelector('.caret.open')).toBeNull();
    expect(closed()).toHaveLength(0);
    toggle()!.click();
    expect(toggle()!.textContent).toContain('Archived (2)');
    expect(toggle()!.querySelector('.caret.open')).not.toBeNull();
    expect(closed().map((row) => row.querySelector('.name')!.textContent)).toEqual(['old/one', 'old/two']);
    expect(closed()[0]!.title).toContain('Resumes its conversation');
    expect(closed()[1]!.title).not.toContain('Resumes');
    expect(closed()[0]!.getAttribute('aria-label')).toBe('old/one, archived. Press Enter to restore.');
    toggle()!.click();
    expect(closed()).toHaveLength(0);
  });

  it('opens from a real button, which keeps focus when the list redraws, inside a plain list item', async () => {
    await build();
    history(entries);
    const button = () => toggle()!.querySelector<HTMLButtonElement>('button.archived-label')!;
    expect(toggle()!.hasAttribute('role')).toBe(false);
    expect(button().getAttribute('aria-expanded')).toBe('false');
    button().focus();
    // A button's Enter and Space are a click, as Chrome makes them.
    button().click();
    expect(button().getAttribute('aria-expanded')).toBe('true');
    expect(closed()).toHaveLength(2);
    expect(document.activeElement).toBe(button());
    expect(closed().map((row) => row.getAttribute('role'))).toEqual([null, null]);
    button().click();
    expect(closed()).toHaveLength(0);
  });

  it('shows nothing when there is nothing archived', async () => {
    await build();
    history([]);
    expect(toggle()).toBeNull();
  });

  it('restores into a new window when this one holds no workspace', async () => {
    await build();
    history(entries);
    toggle()!.click();
    closed()[0]!.click();
    expect(sentOfType('restore')).toEqual([{ type: 'restore', historyId: 'h1', windowId: null }]);
  });

  it('restores into this window, as a tab group, when it already holds a workspace', async () => {
    await build();
    state([ws('a')]);
    history(entries);
    toggle()!.click();
    closed()[1]!.click();
    expect(sentOfType('restore')).toEqual([{ type: 'restore', historyId: 'h2', windowId }]);
  });

  it('restores from outside the list too, such as the palette', async () => {
    await build();
    state([ws('a')]);
    list.restore(entries[0]!);
    expect(sentOfType('restore')).toEqual([{ type: 'restore', historyId: 'h1', windowId }]);
  });

  it('forgets one with ×, without restoring it', async () => {
    await build();
    history(entries);
    toggle()!.click();
    closed()[0]!.querySelector<HTMLButtonElement>('.remove')!.click();
    expect(sentOfType('forget')).toEqual([{ type: 'forget', historyId: 'h1' }]);
    expect(sentOfType('restore')).toEqual([]);
  });

  it('clears them all after asking twice, and disarms after three seconds', async () => {
    await build();
    history(entries);
    toggle()!.click();
    const clear = () => document.querySelector<HTMLButtonElement>('.archived-clear')!;
    clear().click();
    expect(clear().textContent).toBe('Forget all?');
    expect(sentOfType('forgetAll')).toEqual([]);
    expect(closed()).toHaveLength(2);
    vi.advanceTimersByTime(3000);
    expect(clear().textContent).toBe('Clear all');
    clear().click();
    clear().click();
    expect(sentOfType('forgetAll')).toHaveLength(1);
  });

  it('keeps Clear all armed through a redraw', async () => {
    await build();
    history(entries);
    toggle()!.click();
    const clear = () => document.querySelector<HTMLButtonElement>('.archived-clear')!;
    clear().click();
    history(entries);
    expect(clear().textContent).toBe('Forget all?');
    clear().click();
    expect(sentOfType('forgetAll')).toHaveLength(1);
  });

  it('is searched along with the list, and shown while a filter matches it', async () => {
    await build();
    state(['a', 'b', 'c', 'd', 'e'].map((id) => ws(id)));
    history(entries);
    $<HTMLInputElement>('list-search').value = 'two';
    $('list-search').dispatchEvent(new Event('input'));
    expect(closed().map((row) => row.querySelector('.name')!.textContent)).toEqual(['old/two']);
    expect(toggle()!.textContent).toContain('Archived (1)');
    expect(document.querySelector('.archived-clear')).not.toBeNull();
    $<HTMLInputElement>('list-search').value = 'nothing';
    $('list-search').dispatchEvent(new Event('input'));
    expect(toggle()).toBeNull();
    expect(document.querySelector('#workspaces .list-empty')!.textContent).toBe('No workspace matches');
  });
});

// Every hook event can send a state message, several a second while subagents run; only the rows that changed are drawn again.
describe('redrawing on a state message', () => {
  /** Every change made under the list and its title while `run` runs. */
  function changes(run: () => void): MutationRecord[] {
    const observer = new MutationObserver(() => {});
    for (const id of ['workspaces', 'list-title']) observer.observe($(id), { subtree: true, childList: true, attributes: true, characterData: true });
    run();
    const records = observer.takeRecords();
    observer.disconnect();
    return records;
  }
  const waitingOn = (message: string): WaitingOn => ({ type: 'permission_prompt', message });

  it('leaves the list alone when nothing it shows changed', async () => {
    await build();
    history([makeHistoryEntry({ id: 'h1', name: 'old/one' })]);
    const draw = () => state([ws('a', { pinned: true }), ws('b'), ws('c', { parent: 'b' })], { a: 'working', b: 'needs_input' }, { b: waitingOn('Bash') });
    draw();
    expect(changes(draw)).toEqual([]);
  });

  it('slides the rows of a new order from where they were, and fades a new one in', async () => {
    await build();
    state([ws('a'), ws('b')], {});
    // happy-dom lays nothing out: a row stands 30px below the one before it, and records its animation.
    const animated: string[] = [];
    const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
    const rect = proto.getBoundingClientRect;
    const animate = proto.animate;
    proto.getBoundingClientRect = function (this: HTMLElement) {
      return { left: 0, top: [...(this.parentElement?.children ?? [])].indexOf(this) * 30 } as DOMRect;
    };
    proto.animate = function (this: HTMLElement, frames: Keyframe[]) {
      animated.push(`${this.dataset.flip} ${frames[0].transform}`);
    };
    try {
      state([ws('b'), ws('a'), ws('c')], {});
      expect(animated.sort()).toEqual(['ws:a translate(0px, -30px)', 'ws:b translate(0px, 30px)', 'ws:c translateY(-4px)']);
    } finally {
      proto.getBoundingClientRect = rect;
      proto.animate = animate;
    }
  });

  it('replaces only the row whose status changed', async () => {
    await build();
    state([ws('a'), ws('b'), ws('c')], { a: 'working', b: 'working', c: 'idle' });
    const [a, b, c] = rows();
    state([ws('a'), ws('b'), ws('c')], { a: 'working', b: 'needs_input', c: 'idle' });
    expect(rows()[0]).toBe(a);
    expect(rows()[1]).not.toBe(b);
    expect(rows()[2]).toBe(c);
    expect(rows()[1]!.querySelector<HTMLElement>('.badge')!.dataset.status).toBe('needs_input');
    expect(rows()[1]!.getAttribute('aria-label')).toBe('acme/b, needs input');
  });

  it('gives a workspace whose turn is over the finished dot at once, and counts it', async () => {
    await build();
    state([ws('a'), ws('b')], { a: 'idle', b: 'idle' }, { a: { type: 'turn_over', message: '' } });
    const badges = rows().map((row) => row.querySelector<HTMLElement>('.badge')!.dataset.status);
    expect(badges).toEqual(['finished', 'idle']);
    expect(rows()[0]!.getAttribute('aria-label')).toBe('acme/a, finished');
    expect($('list-title').title).toBe('1 finished');
  });

  it('redraws a row when what it waits on, its loop or its name changes, and every row whose number moved', async () => {
    await build();
    const statuses: Record<string, WorkspaceStatus> = { b: 'needs_input' };
    state([ws('a'), ws('b'), ws('c')], statuses, { b: waitingOn('Bash') });
    const first = rows();
    state([ws('a'), ws('b'), ws('c')], statuses, { b: waitingOn('Edit') });
    expect(rows().map((row, i) => row === first[i])).toEqual([true, false, true]);
    expect(rows()[1]!.title).toContain('Edit');
    const second = rows();
    data.loopRuns = { c: { loop: 'PR review', steps: [{ prompt: 'review', gate: false }], sent: 1, state: 'running', sentAt: '2026-01-01T00:00:00.000Z' } };
    state([ws('a', { name: 'acme/renamed' }), ws('b'), ws('c')], statuses, { b: waitingOn('Edit') });
    expect(rows().map((row, i) => row === second[i])).toEqual([false, true, false]);
    expect(names()[0]).toBe('acme/renamed');
    expect(rows()[2]!.querySelector('.loop-tag')!.textContent).toBe('1/1');
    // Moving a workspace to the top numbers every row anew.
    const third = rows();
    state([ws('c'), ws('a', { name: 'acme/renamed' }), ws('b')], statuses, { b: waitingOn('Edit') });
    expect(names()).toEqual(['acme/c', 'acme/renamed', 'acme/b']);
    expect(rows().map((row) => row.querySelector('.badge')!.textContent)).toEqual(['1', '2', '3']);
    expect(rows().some((row) => third.includes(row))).toBe(false);
  });

  it('moves a row whose content is unchanged rather than drawing it again', async () => {
    await build();
    // Nested rows carry no number, so two of them can swap places and look just as they did.
    state([ws('p'), ws('x', { parent: 'p' }), ws('y', { parent: 'p' })]);
    const [p, x, y] = rows();
    state([ws('p'), ws('y', { parent: 'p' }), ws('x', { parent: 'p' })]);
    expect(rows().map((row) => [p, x, y].indexOf(row))).toEqual([0, 2, 1]);
  });

  it('keeps focus on a row while another is redrawn, and keeps one tab stop', async () => {
    await build();
    currentId = 'b';
    state([ws('a'), ws('b'), ws('c')]);
    const c = rows()[2]!;
    c.focus();
    state([ws('a'), ws('b'), ws('c')], { a: 'working' });
    expect(rows()[2]).toBe(c);
    expect(document.activeElement).toBe(c);
    expect(rows().map((row) => row.tabIndex)).toEqual([-1, 0, -1]);
    // Another workspace becoming current redraws the rows it moved between; the tab stop follows, and focus stays put.
    currentId = 'c';
    state([ws('a'), ws('b'), ws('c')], { a: 'working' });
    expect(rows().map((row) => row.tabIndex)).toEqual([-1, -1, 0]);
    expect(rows()[2]!.classList.contains('current')).toBe(true);
    expect(document.activeElement).toBe(rows()[2]);
  });

  it('draws the rows afresh once a drag ends, so no drag marks stay behind', async () => {
    await build();
    state([ws('a'), ws('b')]);
    const [a, b] = rows() as [HTMLElement, HTMLElement];
    const fire = (type: string, target: Element) => {
      const event = new Event(type, { bubbles: true, cancelable: true }) as Event & Record<string, unknown>;
      event.dataTransfer = { setData() {}, effectAllowed: '' };
      event.clientY = 9;
      target.dispatchEvent(event);
    };
    b.getBoundingClientRect = () => ({ top: 0, height: 10 }) as DOMRect;
    fire('dragstart', a);
    fire('dragover', b);
    fire('dragend', a);
    expect(document.querySelector('#workspaces .dragging, #workspaces .drop-before, #workspaces .drop-after')).toBeNull();
  });

  it('puts the name back once a rename is cancelled', async () => {
    await build();
    state([ws('a')]);
    rows()[0]!
      .querySelector('.name')!
      .dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    document.querySelector<HTMLInputElement>('input.rename')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(document.querySelector('input.rename')).toBeNull();
    expect(names()).toEqual(['acme/a']);
  });

  it('keeps an armed archive button armed through a state message, and draws it again when it disarms', async () => {
    await build();
    state([ws('a'), ws('b')]);
    const remove = () => rows()[1]!.querySelector<HTMLButtonElement>('.remove')!;
    remove().click();
    state([ws('a'), ws('b')]);
    expect(remove().textContent).toBe('archive?');
    vi.advanceTimersByTime(3000);
    expect(remove().textContent).toBe('');
    expect(remove().querySelector('svg')).not.toBeNull();
  });
});
