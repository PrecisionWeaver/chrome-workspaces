// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installChrome } from '../../testing/chrome-mock';
import { loadPanelHtml, makeHistoryEntry, makeReview, makeWorkspace } from '../../testing/fixtures';
import { createPaletteItems, ticketLoopItems } from './palette-items';
import { createPanelState, type PanelState } from './state';

let fake: ReturnType<typeof installChrome>;
let state: PanelState;
let items: ReturnType<typeof createPaletteItems>;
const windowId = 1;
const deps = {
  send: vi.fn(() => true),
  creator: { show: vi.fn(), startLoop: vi.fn(async () => {}) },
  tools: { show: vi.fn() },
  activity: { expand: vi.fn() },
  settings: { show: vi.fn() },
  notifications: { on: true, toggle: vi.fn() },
  loopsView: { show: vi.fn() },
  git: { refresh: vi.fn() },
  workspaceList: { restore: vi.fn() },
  openWorkspace: vi.fn(),
  duplicate: vi.fn(),
  openGrid: vi.fn(),
  openShell: vi.fn(),
  startReview: vi.fn(),
};
const ws = (id: string, overrides = {}) => makeWorkspace({ id, name: `acme/${id}`, windowId, ...overrides });
const labels = () => items().map((item) => `${item.kind}: ${item.label}`);
const run = (label: string) =>
  items()
    .find((item) => item.label === label)!
    .run();

beforeEach(() => {
  fake = installChrome();
  loadPanelHtml();
  for (const dep of Object.values(deps)) for (const fn of typeof dep === 'function' ? [dep] : Object.values(dep)) if (typeof fn === 'function') fn.mockClear();
  deps.notifications.on = true;
  state = createPanelState();
  state.windowId = windowId;
  items = createPaletteItems({ state, ...deps });
});

describe('what is listed', () => {
  it('lists the actions, workspaces, tickets, archived workspaces and review requests', () => {
    state.jiraBase = 'https://jira.example.com';
    state.workspaces = [ws('a', { ticket: 'PROJ-123' })];
    state.statuses = { a: 'needs_input' };
    state.reviews = { items: [makeReview({ number: 12, title: 'Add it' })], error: null, fetchedAt: null, refreshing: false };
    state.history = [makeHistoryEntry({ name: 'old/one' })];
    expect(labels()).toEqual([
      'Action: New workspace',
      'Action: Terminal',
      'Action: Start conductor',
      'Action: Shell in acme/a',
      'Action: Duplicate acme/a',
      'Action: Open in grid window',
      'Action: System monitor',
      'Action: Expand activity',
      'Action: Open settings',
      'Action: Turn notifications off',
      'Action: Loops',
      'Action: Refresh review requests',
      'Action: Refresh source control',
      'Action: Collapse the list',
      'Workspace: acme/a',
      'Ticket: PROJ-123 · acme/a',
      'Restore: old/one',
      'Review: app#12 Add it',
    ]);
    expect(items().find((item) => item.label === 'acme/a')!.hint).toBe('current · needs input · ~/acme');
  });

  it('offers to turn notifications on while they are off', () => {
    run('Turn notifications off');
    deps.notifications.on = false;
    expect(labels()).not.toContain('Action: Turn notifications off');
    run('Turn notifications on');
    expect(deps.notifications.toggle).toHaveBeenCalledTimes(2);
  });

  it('offers no shell in a workspace, and no ticket, when there is none', () => {
    state.workspaces = [ws('a', { ticket: 'PROJ-123', windowId: null })];
    expect(labels()).not.toContain('Action: Shell in acme/a');
    expect(labels()).not.toContain('Action: Duplicate acme/a');
    expect(labels()).toContain('Action: Open in grid window');
    expect(labels()).not.toContain('Ticket: PROJ-123 · acme/a');
    state.workspaces = [];
    expect(labels().filter((label) => label.startsWith('Workspace'))).toEqual([]);
  });

  it('says a review has a workspace, and opens that workspace rather than a new one', () => {
    const review = makeReview({ url: 'https://github.com/acme/app/pull/12' });
    state.workspaces = [ws('a', { pr: review.url })];
    state.reviews = { items: [review], error: null, fetchedAt: null, refreshing: false };
    expect(labels()).toContain('Review · has workspace: app#12 Add the thing');
    run('app#12 Add the thing');
    expect(deps.openWorkspace).toHaveBeenCalledWith(state.workspaces[0]);
    expect(deps.startReview).not.toHaveBeenCalled();
  });

  it('describes an idle workspace by its directory alone, and a restore by when it closed', () => {
    state.workspaces = [ws('a'), ws('b', { windowId: null })];
    state.statuses = { a: 'idle' };
    state.history = [makeHistoryEntry({ name: 'old/one', closedAt: '2026-03-01T12:00:00.000Z', resumeId: 's1' })];
    const hints = Object.fromEntries(items().map((item) => [item.label, item.hint]));
    expect(hints['acme/a']).toBe('current · ~/acme');
    expect(hints['acme/b']).toBe('~/acme');
    state.waiting = { a: { type: 'turn_over', message: '' } };
    expect(Object.fromEntries(items().map((item) => [item.label, item.hint]))['acme/a']).toBe('current · finished · ~/acme');
    state.waiting = {};
    expect(hints['old/one']).toBe(`closed ${new Date('2026-03-01T12:00:00.000Z').toLocaleDateString()} · resumes its conversation`);
  });

  it('lists each saved prompt after the workspaces, to insert into the workspace in view', () => {
    state.workspaces = [ws('a'), ws('b', { windowId: null })];
    state.prompts = [
      { section: 'Follow-ups', text: 'yes, continue' },
      { section: 'Reviews', text: '/code-review PR-URL' },
    ];
    expect(labels().slice(14, 18)).toEqual(['Workspace: acme/a', 'Workspace: acme/b', 'Prompt: yes, continue', 'Prompt: /code-review PR-URL']);
    expect(items().find((item) => item.label === 'yes, continue')!.hint).toBe('Follow-ups · insert into acme/a');
  });

  it('asks for the prompts notes again each time, so an edit to them shows on the next open', () => {
    items();
    expect(deps.send).toHaveBeenCalledWith({ type: 'listPrompts' });
  });

  it('offers no prompts or commands when no workspace is in view', () => {
    state.workspaces = [ws('a', { windowId: null })];
    state.prompts = [{ section: 'Follow-ups', text: 'yes, continue' }];
    state.commands = { a: [{ name: 'deploy', kind: 'skill', description: '', argumentHint: '' }] };
    expect(labels().filter((label) => /^(Prompt|Command|Skill)/.test(label))).toEqual([]);
    expect(deps.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'listCommands' }));
  });

  it('lists the slash commands and skills of the workspace in view after its prompts, asking for them again each time', () => {
    state.workspaces = [ws('a'), ws('b', { windowId: null })];
    state.prompts = [{ section: 'Follow-ups', text: 'yes, continue' }];
    state.commands = {
      a: [
        { name: 'acme-kit:quest', kind: 'command', description: 'Run one ticket.', argumentHint: '<TICKET>' },
        { name: 'acme-kit:commit', kind: 'command', description: '', argumentHint: '[message-intent]' },
        { name: 'acme-kit:pest', kind: 'skill', description: 'Use when writing tests.', argumentHint: '' },
      ],
      b: [{ name: 'other', kind: 'command', description: '', argumentHint: '' }],
    };
    expect(labels().slice(16, 20)).toEqual(['Prompt: yes, continue', 'Command: /acme-kit:quest', 'Command: /acme-kit:commit', 'Skill: /acme-kit:pest']);
    expect(labels()).not.toContain('Command: /other');
    const hints = Object.fromEntries(items().map((item) => [item.label, item.hint]));
    expect(hints['/acme-kit:quest']).toBe('Run one ticket.');
    expect(hints['/acme-kit:commit']).toBe('[message-intent]');
    expect(deps.send).toHaveBeenCalledWith({ type: 'listCommands', id: 'a' });
  });

  it('offers to expand the list once it is collapsed', () => {
    document.body.classList.add('collapsed');
    expect(labels()).toContain('Action: Expand the list');
  });
});

describe('running an item', () => {
  it('opens the view or sends the request each action stands for', () => {
    state.workspaces = [ws('a')];
    run('New workspace');
    expect(deps.creator.show).toHaveBeenCalled();
    run('Terminal');
    expect(deps.tools.show).toHaveBeenCalledWith('shell');
    run('Shell in acme/a');
    expect(deps.openShell).toHaveBeenCalledWith(state.workspaces[0]);
    run('System monitor');
    expect(deps.tools.show).toHaveBeenCalledWith('monitor');
    run('Expand activity');
    expect(deps.activity.expand).toHaveBeenCalled();
    run('Open settings');
    expect(deps.settings.show).toHaveBeenCalled();
    run('Loops');
    expect(deps.loopsView.show).toHaveBeenCalled();
    run('Refresh review requests');
    expect(deps.send).toHaveBeenCalledWith({ type: 'refreshReviews' });
    run('Refresh source control');
    expect(deps.git.refresh).toHaveBeenCalled();
    run('Duplicate acme/a');
    expect(deps.duplicate).toHaveBeenCalledWith(state.workspaces[0]);
    run('Open in grid window');
    expect(deps.openGrid).toHaveBeenCalled();
  });

  it('pastes a prompt into the workspace in view, with its PR and ticket filled in', () => {
    state.workspaces = [ws('a', { pr: 'https://github.com/acme/app/pull/12', ticket: 'PROJ-123' })];
    state.prompts = [{ section: 'Reviews', text: '/code-review PROJ-XXX PR-URL' }];
    run('/code-review PROJ-XXX PR-URL');
    expect(deps.send).toHaveBeenCalledWith({ type: 'sendText', id: 'a', text: '/code-review PROJ-123 https://github.com/acme/app/pull/12' });
  });

  it('pastes a slash command into the workspace in view, with its ticket when it asks for one', () => {
    state.workspaces = [ws('a', { ticket: 'PROJ-123' })];
    state.commands = {
      a: [
        { name: 'acme-kit:quest', kind: 'command', description: '', argumentHint: '<TICKET> [--thorough]' },
        { name: 'acme-kit:pest', kind: 'skill', description: '', argumentHint: '' },
      ],
    };
    run('/acme-kit:quest');
    expect(deps.send).toHaveBeenCalledWith({ type: 'sendText', id: 'a', text: '/acme-kit:quest PROJ-123' });
    run('/acme-kit:pest');
    expect(deps.send).toHaveBeenCalledWith({ type: 'sendText', id: 'a', text: '/acme-kit:pest ' });
  });

  it('collapses the list through its button', () => {
    const clicked = vi.fn();
    document.getElementById('collapse')!.addEventListener('click', clicked);
    run('Collapse the list');
    expect(clicked).toHaveBeenCalled();
  });

  it('opens a workspace, a ticket in a tab, a restore, and a review without a workspace', async () => {
    const review = makeReview({ number: 3, title: 'Fix it' });
    const entry = makeHistoryEntry({ name: 'old/one' });
    state.jiraBase = 'https://jira.example.com';
    state.workspaces = [ws('a', { ticket: 'PROJ-123' })];
    state.history = [entry];
    state.reviews = { items: [review], error: null, fetchedAt: null, refreshing: false };
    run('acme/a');
    expect(deps.openWorkspace).toHaveBeenCalledWith(state.workspaces[0]);
    run('PROJ-123 · acme/a');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fake.mock.tabs.create).toHaveBeenCalledWith({ url: 'https://jira.example.com/browse/PROJ-123' });
    run('old/one');
    expect(deps.workspaceList.restore).toHaveBeenCalledWith(entry);
    run('app#3 Fix it');
    expect(deps.startReview).toHaveBeenCalledWith(review);
  });
});

describe('loops', () => {
  const REVIEW = {
    name: 'Review PR',
    steps: [
      { prompt: '/code-review PR-URL', gate: false },
      { prompt: 'post it', gate: true },
    ],
  };

  it('asks for the loops on every open, and offers each to run in the workspace in view', () => {
    state.workspaces = [ws('a')];
    state.loops = [REVIEW];
    expect(labels()).toContain('Loop: Run loop: Review PR');
    expect(deps.send).toHaveBeenCalledWith({ type: 'listLoops' });
    expect(items().find((item) => item.label === 'Run loop: Review PR')!.hint).toBe('2 steps, gate at 2 · in acme/a');
    run('Run loop: Review PR');
    expect(deps.send).toHaveBeenCalledWith({ type: 'startLoop', id: 'a', name: 'Review PR' });
  });

  it('offers no loop without a workspace in view', () => {
    state.loops = [REVIEW];
    expect(labels().filter((label) => label.startsWith('Loop'))).toEqual([]);
  });

  it('offers to stop a run, and to resume one that is paused, in place of starting another', () => {
    state.workspaces = [ws('a')];
    state.loops = [REVIEW];
    state.loopRuns = { a: { loop: 'Review PR', steps: REVIEW.steps, sent: 1, state: 'running', sentAt: '2026-01-01T00:00:00.000Z' } };
    expect(labels().filter((label) => label.startsWith('Loop'))).toEqual(['Loop: Stop loop: Review PR']);
    run('Stop loop: Review PR');
    expect(deps.send).toHaveBeenCalledWith({ type: 'stopLoop', id: 'a' });

    state.loopRuns.a.state = 'paused';
    expect(labels().filter((label) => label.startsWith('Loop'))).toEqual(['Loop: Resume loop: Review PR', 'Loop: Stop loop: Review PR']);
    run('Resume loop: Review PR');
    expect(deps.send).toHaveBeenCalledWith({ type: 'resumeLoop', id: 'a' });
  });
});

describe('the conductor', () => {
  it('starts one with Remote Control on and its brief, and offers no second', () => {
    run('Start conductor');
    expect(deps.send).toHaveBeenCalledWith({ type: 'create', name: 'Conductor', windowId: null, prompt: expect.stringContaining('cw list'), remote: true });
    state.workspaces = [ws('a', { name: 'Conductor' })];
    expect(labels()).not.toContain('Action: Start conductor');
  });
});

describe('a ticket key typed in', () => {
  const quest = { name: 'Quest ticket', steps: [{ prompt: '/ai-tooling:quest PROJ-XXX --autonomous', gate: true }] };
  const plan = { name: 'Plan ticket', steps: [{ prompt: 'plan PROJ-XXX', gate: false }] };
  const review = { name: 'PR review', steps: [{ prompt: '/code-review PR-URL', gate: false }] };
  const typed = (query: string) => ticketLoopItems(state, deps.creator, query).map((item) => item.label);

  it('offers each loop for a ticket, started in a new workspace named for the key', () => {
    state.loops = [quest, review, plan, { ...quest, name: 'Quests here', workspace: 'Quests' }];
    expect(typed('proj-123')).toEqual(['PROJ-123 · Quest ticket', 'PROJ-123 · Plan ticket']);
    expect(typed('quest PROJ-123')).toEqual(['PROJ-123 · Quest ticket']);
    expect(typed('PROJ-123 plan')).toEqual(['PROJ-123 · Plan ticket']);
    ticketLoopItems(state, deps.creator, 'quest proj-123')[0]!.run();
    expect(deps.creator.startLoop).toHaveBeenCalledWith('PROJ-123', 'Quest ticket');
  });

  it('offers nothing without a key, or with no loop for a ticket', () => {
    state.loops = [quest];
    expect(typed('quest')).toEqual([]);
    state.loops = [review];
    expect(typed('PROJ-123')).toEqual([]);
  });
});
