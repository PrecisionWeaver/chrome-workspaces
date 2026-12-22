// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ControlToClient } from '../../../shared/protocol/protocol';
import { installChrome } from '../../testing/chrome-mock';
import { loadPanelHtml, makeSnapshot, makeWorkspace } from '../../testing/fixtures';
import { createMessageHandler } from './messages';
import { createPanelState, type PanelState } from './state';

let state: PanelState;
let handle: (message: ControlToClient) => void;
let attachedId: string | null;
const windowId = 1;
const views = {
  creator: { setPrompts: vi.fn(), setLoops: vi.fn(), setTemplates: vi.fn(), setRepos: vi.fn(), setPrDetails: vi.fn(), setPrThreads: vi.fn() },
  git: {
    setState: vi.fn(),
    setCommit: vi.fn(),
    setDiff: vi.fn(),
    setFile: vi.fn(),
    setResult: vi.fn(),
    setBranches: vi.fn(),
    setChecks: vi.fn(),
    setCompare: vi.fn(),
    refresh: vi.fn(),
  },
  files: { setTree: vi.fn(), setChanged: vi.fn() },
  settings: {
    setTimeline: vi.fn(),
    setUpdates: vi.fn(),
    setSystem: vi.fn(),
    setResult: vi.fn(),
    setLog: vi.fn(),
    setConfigEdit: vi.fn(),
    setConfigSaved: vi.fn(),
    download: vi.fn(),
    warningCount: 0,
    setupRemaining: 0,
  },
  activity: { setActivity: vi.fn() },
  workspaceList: { render: vi.fn(), showSessions: vi.fn() },
  loopsView: { setEdit: vi.fn(), setResult: vi.fn(), setRuns: vi.fn(), setCommands: vi.fn() },
  conversations: { receive: vi.fn() },
};
const session = { attachedId: () => attachedId, detach: vi.fn() };
const tiling = { workspacesChanged: vi.fn(), reattach: vi.fn() };
const showNotice = vi.fn();
const render = vi.fn();
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const ws = (id: string, overrides = {}) => makeWorkspace({ id, name: `acme/${id}`, windowId, ...overrides });
const REVIEWS = { items: [], error: null, fetchedAt: null, refreshing: false };
const stateMessage = (workspaces = [ws('a')], statuses = {}): ControlToClient => ({
  type: 'state',
  workspaces,
  statuses,
  waiting: {},
  reviews: REVIEWS,
  codeModeDefault: false,
});

beforeEach(() => {
  installChrome();
  loadPanelHtml();
  for (const view of Object.values(views)) for (const fn of Object.values(view)) if (typeof fn === 'function') fn.mockClear();
  views.settings.warningCount = 0;
  views.settings.setupRemaining = 0;
  tiling.workspacesChanged.mockClear();
  session.detach.mockClear();
  showNotice.mockClear();
  render.mockClear();
  attachedId = null;
  state = createPanelState();
  state.windowId = windowId;
  handle = createMessageHandler({ state, views, session, tiling, showNotice, render });
});

describe('routing', () => {
  it.each<[ControlToClient, () => ReturnType<typeof vi.fn>, unknown[]]>([
    [{ type: 'prompts', prompts: [], error: null }, () => views.creator.setPrompts, [[], null]],
    [{ type: 'loopsEdit', edit: null, error: 'bad' }, () => views.loopsView.setEdit, [{ type: 'loopsEdit', edit: null, error: 'bad' }]],
    [{ type: 'loopsResult', ok: true, message: 'Saved.' }, () => views.loopsView.setResult, [{ type: 'loopsResult', ok: true, message: 'Saved.' }]],
    [{ type: 'templates', templates: [], error: 'bad' }, () => views.creator.setTemplates, [[], 'bad']],
    [{ type: 'repos', repos: [] }, () => views.creator.setRepos, [[]]],
    [{ type: 'conversationResults', query: 'proj', hits: [] }, () => views.conversations.receive, [{ type: 'conversationResults', query: 'proj', hits: [] }]],
    [{ type: 'prDetails', url: 'u', details: null, error: 'gone' }, () => views.creator.setPrDetails, ['u', null, 'gone']],
    [{ type: 'adminResult', action: 'restartHelper', ok: true, message: 'done' }, () => views.settings.setResult, undefined as unknown as unknown[]],
    [{ type: 'systemLog', text: 'log' }, () => views.settings.setLog, ['log']],
    [{ type: 'configEdit', edit: null, error: 'x' }, () => views.settings.setConfigEdit, undefined as unknown as unknown[]],
    [{ type: 'configSaved', ok: true, message: 'Saved.', edit: null }, () => views.settings.setConfigSaved, undefined as unknown as unknown[]],
    [{ type: 'exportData', json: '{}' }, () => views.settings.download, ['{}']],
    [{ type: 'git', id: 'a', state: null, error: null }, () => views.git.setState, undefined as unknown as unknown[]],
    [{ type: 'gitResult', id: 'a', action: 'commit', ok: true, message: '' }, () => views.git.setResult, undefined as unknown as unknown[]],
    [{ type: 'createError', name: 'acme/app', message: 'no such repo' }, () => showNotice, ['no such repo']],
  ])('sends %o to its view', (message, target, args) => {
    handle(message);
    const fn = target();
    expect(fn).toHaveBeenCalledTimes(1);
    if (args) expect(fn).toHaveBeenCalledWith(...args);
    else expect(fn).toHaveBeenCalledWith(message);
    expect(render).not.toHaveBeenCalled();
  });

  it('keeps the prompts for the palette', () => {
    const prompts = [{ section: 'Follow-ups', text: 'yes, continue' }];
    handle({ type: 'prompts', prompts, error: null });
    expect(state.prompts).toEqual(prompts);
  });

  it('keeps each workspace’s slash commands for the palette', () => {
    const commands = [{ name: 'acme-kit:quest', kind: 'command' as const, description: '', argumentHint: '<TICKET>' }];
    handle({ type: 'commands', id: 'a', commands, error: null });
    handle({ type: 'commands', id: 'b', commands: [], error: 'No such workspace.' });
    expect(state.commands).toEqual({ a: commands, b: [] });
  });

  it('says why a prompt could not be pasted, and nothing when it was', () => {
    handle({ type: 'sent', id: 'a', ok: true, message: 'Pasted 13 characters into its terminal, not submitted.' });
    expect(showNotice).not.toHaveBeenCalled();
    handle({ type: 'sent', id: 'a', ok: false, message: 'That workspace has no running terminal.' });
    expect(showNotice).toHaveBeenCalledWith('That workspace has no running terminal.');
  });

  it('passes timeline, activity, updates, the other git answers, PR threads and sessions through whole', () => {
    const messages = [
      { type: 'timeline', id: 'a', entries: [], error: null },
      { type: 'activity', id: 'a', turns: [], error: null },
      { type: 'updates', info: null, error: null },
      { type: 'gitCommit', id: 'a', sha: 's', commit: null, error: null },
      { type: 'gitDiff', id: 'a', ref: null, path: 'p', diff: '', error: null },
      { type: 'fileTree', id: 'a', paths: ['p'], error: null },
      { type: 'commandsIn', cwd: '~/code', commands: [], error: null },
      { type: 'fileRead', id: 'a', path: 'p', content: '', truncated: false, binary: false, error: null },
      { type: 'gitBranches', id: 'a', branches: [], error: null },
      { type: 'gitChecks', id: 'a', branch: 'b', pr: null, checks: null, error: null },
      { type: 'gitCompare', id: 'a', base: 'main', files: [], error: null },
      { type: 'prThreads', url: 'u', threads: [], error: null },
      { type: 'sessions', id: 'a', sessions: [], error: null },
    ] as unknown as ControlToClient[];
    for (const message of messages) handle(message);
    expect(views.settings.setTimeline).toHaveBeenCalledWith(messages[0]);
    expect(views.activity.setActivity).toHaveBeenCalledWith(messages[1]);
    expect(views.settings.setUpdates).toHaveBeenCalledWith(messages[2]);
    expect(views.git.setCommit).toHaveBeenCalledWith(messages[3]);
    expect(views.git.setDiff).toHaveBeenCalledWith(messages[4]);
    expect(views.files.setTree).toHaveBeenCalledWith(messages[5]);
    expect(views.loopsView.setCommands).toHaveBeenCalledWith(messages[6]);
    expect(views.git.setFile).toHaveBeenCalledWith(messages[7]);
    expect(views.git.setBranches).toHaveBeenCalledWith(messages[8]);
    expect(views.git.setChecks).toHaveBeenCalledWith(messages[9]);
    expect(views.git.setCompare).toHaveBeenCalledWith(messages[10]);
    expect(views.creator.setPrThreads).toHaveBeenCalledWith(messages[11]);
    expect(views.workspaceList.showSessions).toHaveBeenCalledWith(messages[12]);
  });

  it('hands the changed files of a status answer to the Files tree as well', () => {
    const files = [{ path: 'src/a.ts', index: ' ', worktree: 'M' }];
    handle({ type: 'git', id: 'a', state: { files }, error: null } as unknown as ControlToClient);
    expect(views.files.setChanged).toHaveBeenCalledWith(files);
    handle({ type: 'git', id: 'a', state: null, error: 'not a repository' } as unknown as ControlToClient);
    expect(views.files.setChanged).toHaveBeenLastCalledWith([]);
  });

  it('keeps the history and redraws the list', () => {
    const entries = [{ id: 'h', name: 'old/one', cwd: '/Users/me/acme', ticket: null, closedAt: '2026-01-01T00:00:00.000Z', resumeId: null }];
    handle({ type: 'history', entries } as unknown as ControlToClient);
    expect(state.history).toBe(entries);
    expect(views.workspaceList.render).toHaveBeenCalled();
  });
});

describe('a state message', () => {
  it('keeps what the helper sent and redraws', () => {
    const message = stateMessage([ws('a'), ws('b')], { a: 'working' });
    handle(message);
    expect(state.workspaces).toEqual([ws('a'), ws('b')]);
    expect(state.statuses).toEqual({ a: 'working' });
    expect(state.reviews).toBe(REVIEWS);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it('lets the tiled layout drop panes for workspaces that are gone, once the list is kept and before redrawing', () => {
    tiling.workspacesChanged.mockImplementation(() => {
      expect(state.workspaces).toEqual([ws('a'), ws('b')]);
      expect(render).not.toHaveBeenCalled();
    });
    handle(stateMessage([ws('a'), ws('b')]));
    expect(tiling.workspacesChanged).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenCalledTimes(1);
    tiling.workspacesChanged.mockReset();
  });

  it('notices a workspace joining this window', () => {
    const selectJoiners = vi.spyOn(state, 'selectJoiners');
    handle(stateMessage());
    expect(selectJoiners).toHaveBeenCalledWith([ws('a')]);
  });

  it('refreshes source control when claude starts or stops working, not otherwise', () => {
    handle(stateMessage([ws('a')], { a: 'idle' }));
    handle(stateMessage([ws('a')], { a: 'working' }));
    expect(views.git.refresh).toHaveBeenCalledTimes(1);
    handle(stateMessage([ws('a')], { a: 'working' }));
    expect(views.git.refresh).toHaveBeenCalledTimes(1);
  });
});

describe('a system message', () => {
  it('learns the Jira site, and keeps it when a snapshot is missing', () => {
    const snapshot = makeSnapshot({ config: { ...makeSnapshot().config, jiraBaseUrl: 'https://jira.example.com' } });
    handle({ type: 'system', snapshot, error: null });
    expect(views.settings.setSystem).toHaveBeenCalled();
    expect(state.jiraBase).toBe('https://jira.example.com');
    handle({ type: 'system', snapshot: null, error: 'timeout' });
    expect(state.jiraBase).toBe('https://jira.example.com');
  });

  it('flags the settings button when something needs a look, and says how many', () => {
    views.settings.warningCount = 1;
    views.settings.setupRemaining = 1;
    handle({ type: 'system', snapshot: makeSnapshot(), error: null });
    expect($('settings-open').classList.contains('has-warning')).toBe(true);
    expect($('settings-open').title).toBe('Settings · 2 to look at');
    views.settings.warningCount = 0;
    views.settings.setupRemaining = 0;
    handle({ type: 'system', snapshot: makeSnapshot(), error: null });
    expect($('settings-open').classList.contains('has-warning')).toBe(false);
    expect($('settings-open').title).toBe('Settings');
  });

  it('names each figure for the widened rail, with the plan limits claude has reported and how near they are', () => {
    const limit = (id: string, label: string, percent: number) => ({ id, label, percent, resetsAt: '2026-03-10T14:10:00.000Z' });
    const limits = [limit('five_hour', 'Current session', 41.6), limit('seven_day', 'Current week', 72), limit('spend_limit', 'Spend limit', 10)];
    handle({ type: 'system', snapshot: makeSnapshot({ plan: { limits, updatedAt: null } }), error: null });
    const figures = [...$('list-usage').children].map((span) => [(span as HTMLElement).dataset.label, span.textContent, span.className]);
    expect(figures.slice(2)).toEqual([
      ['Session', '42%', 'plan'],
      ['Week', '72%', 'plan warn'],
    ]);
    expect(figures.slice(0, 2).map(([label]) => label)).toEqual(['Memory', 'CPU']);
    expect(($('list-usage').children[2] as HTMLElement).title).toBe("Current session: 42% of the plan's limit used\nResets in 2h 10m");
  });

  it('rolls the helper and every workspace up into memory and CPU in the list header', () => {
    expect($('list-usage').hidden).toBe(true);
    const snapshot = makeSnapshot();
    const session = snapshot.sessions[0]!;
    handle({
      type: 'system',
      snapshot: { ...snapshot, sessions: [session, { ...session, processes: [{ ...session.processes[0]!, cpu: 3, rssKb: 1024 * 1024 }] }] },
      error: null,
    });
    // Helper 50 MB + 2 MB + 1 GB, and 1.5% + 0.1% + 3%.
    expect($('list-usage').hidden).toBe(false);
    expect($('list-usage').textContent).toBe('1.1 GB5%');
    expect($('list-usage').title).toContain('Helper 50.0 MB + workspaces 1.00 GB');
    handle({ type: 'system', snapshot: null, error: 'timeout' });
    expect($('list-usage').hidden).toBe(true);
  });
});

describe('a session reset', () => {
  it('detaches and redraws when it is the attached workspace’s', () => {
    attachedId = 'a';
    handle({ type: 'sessionReset', id: 'a' });
    expect(session.detach).toHaveBeenCalled();
    expect(render).toHaveBeenCalled();
  });

  it('is ignored for any other workspace', () => {
    attachedId = 'a';
    handle({ type: 'sessionReset', id: 'other' });
    expect(session.detach).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();
  });

  it('reaches the workspace’s pane, which has a connection of its own', () => {
    attachedId = null;
    handle({ type: 'sessionReset', id: 'a' });
    expect(tiling.reattach).toHaveBeenCalledWith('a');
  });
});

describe('loops', () => {
  const REVIEW = { name: 'Review PR', steps: [{ prompt: 'post it', gate: true }] };

  it('keeps the loops for the palette and hands them to the new-workspace view', () => {
    handle({ type: 'loops', loops: [REVIEW], error: null });
    expect(state.loops).toEqual([REVIEW]);
    expect(views.creator.setLoops).toHaveBeenCalledWith([REVIEW], null);
  });

  it('keeps the runs and redraws, so the strip follows them', () => {
    const runs = { a: { loop: 'Review PR', steps: REVIEW.steps, sent: 1, state: 'gate' as const, sentAt: '2026-01-01T00:00:00.000Z' } };
    handle({ type: 'loopRuns', runs });
    expect(state.loopRuns).toEqual(runs);
    expect(views.loopsView.setRuns).toHaveBeenCalled();
    expect(render).toHaveBeenCalled();
  });
});
