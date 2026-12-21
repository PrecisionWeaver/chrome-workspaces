// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ControlToHelper } from '../../../shared/protocol/protocol';
import type { LoopsEdit } from '../../../shared/workspaces/loop-draft';
import type { LoopRunRecord } from '../../../shared/workspaces/loop-history';
import type { Loop, LoopRun } from '../../../shared/workspaces/loops';
import type { HistoryEntry, Prompt, Workspace } from '../../../shared/protocol/workspace';
import { loadPanelHtml, makeWorkspace, lastToast } from '../../testing/fixtures';
import { kindsOf } from './loops-list';
import { createLoopsView, describeRecord, type LoopsView, seenKeyOf } from './loops-view';

const REVIEW: Loop = {
  name: 'Review',
  steps: [
    { prompt: '/code-review PR-URL', gate: false },
    { prompt: 'post it', gate: true },
  ],
  schedule: { every: 120 },
  workspace: 'Reviews',
};
const DEPLOY: Loop = { name: 'Deploy check', steps: [{ prompt: 'check the deploy', gate: false }] };
const edit = (over: Partial<LoopsEdit> = {}): LoopsEdit => ({
  path: '~/.chrome-workspaces/loops.json',
  loops: [REVIEW, DEPLOY],
  version: 'v1',
  skipped: 0,
  next: { Review: '2026-12-10T15:00:00.000Z' },
  queued: [],
  history: {},
  ...over,
});

let view: LoopsView;
let sent: ControlToHelper[];
let connected: boolean;
let prompts: Prompt[];
let runs: Record<string, LoopRun>;
let opened: string[];
let workspaces: Workspace[];
let archive: HistoryEntry[];
let restored: [string, string][];
const body = () => document.getElementById('loops-body') as HTMLDivElement;
const buttons = (root: ParentNode = body()) => [...root.querySelectorAll('button')];
const click = (label: string, root: ParentNode = body()) => {
  const found = buttons(root).find((b) => b.textContent === label);
  if (!found)
    throw new Error(
      `no button "${label}" in: ${buttons(root)
        .map((b) => b.textContent)
        .join(', ')}`,
    );
  found.click();
  return found;
};
const card = (name: string) => body().querySelector(`[data-loop="${name}"]`) as HTMLElement;
const type = (node: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  node.value = value;
  node.dispatchEvent(new Event('input'));
};
const problems = () => [...body().querySelectorAll('.loops-problems li')].map((li) => li.textContent);
const saveButton = (label = 'Save') => buttons().find((b) => b.textContent === label || b.textContent === 'Saving…') as HTMLButtonElement;

function open(current: LoopsEdit = edit()): void {
  view.show();
  view.setEdit({ type: 'loopsEdit', edit: current, error: null });
}

beforeEach(() => {
  loadPanelHtml();
  sent = [];
  connected = true;
  prompts = [];
  runs = {};
  opened = [];
  workspaces = [];
  archive = [];
  restored = [];
  view = createLoopsView({
    send: (message) => connected && (sent.push(message), true),
    onToggle: vi.fn(),
    runs: () => runs,
    workspaceName: (id) => (id === 'ws-1' ? 'app#42' : null),
    workspaces: () => workspaces,
    statusOf: (id) => (id === 'ws-9' ? 'needs input' : 'idle'),
    open: (id) => void opened.push(id),
    archived: (id) => archive.find((entry) => entry.workspaceId === id) ?? null,
    restore: (entry, sessionId) => void restored.push([entry.id, sessionId]),
    prompts: () => prompts,
  });
});

describe('the list of loops', () => {
  it('asks for the file on opening, and shows each loop with its steps, where it runs and when it starts next', () => {
    view.show();
    expect(sent).toEqual([{ type: 'getLoopsEdit' }]);
    expect(body().textContent).toContain('Loading…');
    view.setEdit({ type: 'loopsEdit', edit: edit(), error: null });
    const review = card('Review');
    expect(review.querySelector('h3')?.textContent).toBe('Review');
    expect(review.textContent).toContain('2 steps, gate at 2, every 2 hours');
    expect(review.textContent).toContain('Runs in "Reviews"');
    expect(review.textContent).toContain('Next start');
    expect([...review.querySelectorAll('.loop-step-list li')].map((li) => li.textContent)).toEqual(['/code-review PR-URL', 'post itwaits for you']);
    expect(card('Deploy check').textContent).toContain('Each run started on its own gets a new workspace');
    expect(card('Deploy check').textContent).not.toContain('Starts when a file lands');
  });

  it('says which folder a loop with an inbox starts from', () => {
    view.show();
    view.setEdit({ type: 'loopsEdit', edit: edit({ loops: [{ ...DEPLOY, inbox: '~/inbox/deploys' }] }), error: null });
    expect(card('Deploy check').textContent).toContain('Starts when a file lands in ~/inbox/deploys');
  });

  it('says when the file cannot be read, and how many entries it leaves out', () => {
    view.show();
    view.setEdit({ type: 'loopsEdit', edit: null, error: 'bad JSON' });
    expect(body().textContent).toContain('Could not read the loops file: bad JSON');
    view.setEdit({ type: 'loopsEdit', edit: edit({ skipped: 2 }), error: null });
    expect(body().textContent).toContain('2 entries in the file cannot be read');
  });

  it('warns at the top of the list while automatic runs are held for plan usage, and not otherwise', () => {
    const held = 'Automatic runs are held: weekly usage is at 86%, at or above your 80% limit.';
    open(edit({ held }));
    const note = body().querySelector('.loops-held') as HTMLElement;
    expect(note.textContent).toBe(`${held} Run now still starts a run.`);
    expect(note.classList.contains('warn')).toBe(true);
    expect(body().children[1]).toBe(note);
    view.setEdit({ type: 'loopsEdit', edit: edit({ held: null }), error: null });
    expect(body().querySelector('.loops-held')).toBeNull();
  });

  it('runs a loop now, and lists what waits for a slot with a way to take it out', () => {
    open(edit({ queued: ['Deploy check'] }));
    click('Run now', card('Deploy check'));
    expect(sent.at(-1)).toEqual({ type: 'triggerLoop', name: 'Deploy check' });
    click('Cancel', body().querySelector('.loops-queue') as HTMLElement);
    expect(sent.at(-1)).toEqual({ type: 'cancelQueuedLoop', name: 'Deploy check' });
  });

  it('asks for a pull request before running a loop whose steps use PR-URL, and starts it for that link', () => {
    const review: Loop = { name: 'PR review', steps: [{ prompt: '/code-review PR-URL', gate: false }] };
    open(edit({ loops: [review, DEPLOY] }));
    const before = sent.length;
    click('Run now', card('PR review'));
    expect(sent.length).toBe(before);
    const input = card('PR review').querySelector('.loop-pr-prompt input') as HTMLInputElement;
    const start = buttons(card('PR review')).find((b) => b.textContent === 'Start')!;
    expect(start.disabled).toBe(true);
    type(input, 'not a link');
    expect(start.disabled).toBe(true);
    expect(card('PR review').querySelector('.loop-pr-prompt .config-hint')!.textContent).toContain('GitHub pull request link');
    type(input, 'https://github.com/acme/app/pull/12');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(sent.at(-1)).toEqual({ type: 'triggerLoop', name: 'PR review', pr: 'https://github.com/acme/app/pull/12' });
    expect(card('PR review').querySelector('.loop-pr-prompt')).toBeNull();
    click('Run now', card('PR review'));
    click('Cancel', card('PR review'));
    expect(card('PR review').querySelector('.loop-pr-prompt')).toBeNull();
  });

  it('runs a loop that uses PR-URL straight away when it has a workspace of its own', () => {
    open(edit({ loops: [{ ...REVIEW, name: 'Pinned review' }] }));
    click('Run now', card('Pinned review'));
    expect(sent.at(-1)).toEqual({ type: 'triggerLoop', name: 'Pinned review' });
  });

  it('offers New loop and Watcher in the bar on the list only, and where the file is under the last card', () => {
    open();
    const newLoop = document.getElementById('loops-new') as HTMLButtonElement;
    const newWatcher = document.getElementById('loops-new-watcher') as HTMLButtonElement;
    expect(newLoop.hidden).toBe(false);
    expect(newWatcher.hidden).toBe(false);
    expect(body().lastElementChild?.textContent).toContain('Saved in ~/.chrome-workspaces/loops.json');
    newLoop.click();
    expect(newLoop.hidden).toBe(true);
    expect(newWatcher.hidden).toBe(true);
    click('Cancel');
    expect(newLoop.hidden).toBe(false);
    newWatcher.click();
    expect(newWatcher.hidden).toBe(true);
    expect(body().textContent).toContain('New Teams watcher');
  });

  it('deletes a loop only on a second press', () => {
    open();
    const remove = click('Delete', card('Deploy check'));
    expect(sent.some((m) => m.type === 'saveLoop')).toBe(false);
    expect(remove.textContent).toBe('Delete it?');
    remove.click();
    expect(sent.at(-1)).toEqual({ type: 'saveLoop', previous: 'Deploy check', loop: null, version: 'v1' });
  });

  it("offers to forget a watcher's handled posts", () => {
    const watcher: Loop = {
      name: 'Teams watch',
      steps: [{ prompt: 'run `cw seen teams-watch <id> ...` then', gate: false }],
      workspace: 'Teams watch',
      fresh: true,
    };
    expect(seenKeyOf(watcher)).toBe('teams-watch');
    expect(seenKeyOf(REVIEW)).toBeNull();
    open(edit({ loops: [watcher, REVIEW] }));
    expect(buttons(card('Review')).some((b) => b.textContent === 'Forget handled posts')).toBe(false);
    click('Forget handled posts', card('Teams watch'));
    expect(sent.at(-1)).toEqual({ type: 'forgetSeen', key: 'teams-watch' });
  });
});

describe('filtering the list', () => {
  const WATCHER: Loop = {
    name: 'Teams watch',
    steps: [{ prompt: 'run `cw seen teams-watch <id> ...` then', gate: false }],
    schedule: { every: 15 },
    workspace: 'Teams watch',
    enabled: false,
  };
  const TRIGGERED: Loop = {
    name: 'PR trigger',
    steps: [{ prompt: '/code-review PR-URL', gate: false }],
    on: [{ event: 'review-requested', repos: ['acme/app'] }],
  };
  const shown = () => [...body().querySelectorAll<HTMLElement>('.loop-card')].map((node) => node.dataset.loop);
  const chip = (kind: string) => body().querySelector(`.loops-filter [data-kind="${kind}"]`) as HTMLButtonElement | null;
  const search = () => body().querySelector('.loops-search') as HTMLInputElement;

  it('sorts loops into kinds, a watcher being scheduled too and a loop with nothing to start it manual', () => {
    expect(kindsOf(WATCHER, false)).toEqual(['scheduled', 'watcher', 'off']);
    expect(kindsOf(TRIGGERED, true)).toEqual(['running', 'triggered']);
    expect(kindsOf(DEPLOY, false)).toEqual(['manual']);
    expect(kindsOf({ ...DEPLOY, inbox: '~/inbox' }, false)).toEqual(['triggered']);
  });

  it('shows a chip for each kind there is, with its count, and narrows the list to the one picked', () => {
    open(edit({ loops: [REVIEW, DEPLOY, WATCHER, TRIGGERED] }));
    expect([...body().querySelectorAll('.loops-filter-tabs button')].map((node) => node.textContent)).toEqual([
      'All4',
      'Scheduled2',
      'Triggered1',
      'Watchers1',
      'Manual1',
      'Off1',
    ]);
    chip('scheduled')!.click();
    expect(shown()).toEqual(['Review', 'Teams watch']);
    expect(chip('scheduled')!.getAttribute('aria-pressed')).toBe('true');
    chip('triggered')!.click();
    expect(shown()).toEqual(['PR trigger']);
    chip('all')!.click();
    expect(shown()).toEqual(['Review', 'Deploy check', 'Teams watch', 'PR trigger']);
  });

  it('keeps the tabs where they were scrolled to when the list redraws', () => {
    open(edit({ loops: [REVIEW, DEPLOY, WATCHER, TRIGGERED] }));
    (body().querySelector('.loops-filter-tabs') as HTMLElement).scrollLeft = 40;
    view.setRuns();
    expect((body().querySelector('.loops-filter-tabs') as HTMLElement).scrollLeft).toBe(40);
  });

  it('counts the loops with a run under way, and keeps a picked chip once its kind has none', () => {
    runs = { 'ws-1': { loop: 'Deploy check', steps: DEPLOY.steps, sent: 1, state: 'running', sentAt: '2026-12-10T15:00:00.000Z' } };
    open();
    chip('running')!.click();
    expect(shown()).toEqual(['Deploy check']);
    runs = {};
    view.setRuns();
    expect(chip('running')!.textContent).toBe('Running0');
    expect(body().textContent).toContain('No loops match.');
    click('Show all');
    expect(shown()).toEqual(['Review', 'Deploy check']);
  });

  it('searches names and steps for every word typed, and Escape clears the search before closing the view', () => {
    open(edit({ loops: [REVIEW, DEPLOY, TRIGGERED] }));
    type(search(), 'code-review');
    expect(shown()).toEqual(['Review', 'PR trigger']);
    type(search(), 'DEPLOY check');
    expect(shown()).toEqual(['Deploy check']);
    search().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(view.isOpen).toBe(true);
    expect(search().value).toBe('');
    expect(shown()).toHaveLength(3);
  });

  it('leaves the filter out when there is only one loop to show', () => {
    open(edit({ loops: [DEPLOY] }));
    expect(body().querySelector('.loops-filter')).toBeNull();
  });
});

describe('turning a loop on and off', () => {
  it('saves the loop turned off, and shows it as off, with no next start', () => {
    open();
    const toggle = card('Review').querySelector('.loop-toggle input') as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    toggle.click();
    expect(sent.at(-1)).toMatchObject({
      type: 'saveLoop',
      previous: 'Review',
      loop: { name: 'Review', enabled: false, schedule: { every: '2h' }, workspace: 'Reviews' },
      version: 'v1',
    });
    view.setResult({ type: 'loopsResult', ok: true, message: 'Saved "Review".' });
    view.setEdit({ type: 'loopsEdit', edit: edit({ loops: [{ ...REVIEW, enabled: false }, DEPLOY], next: {} }), error: null });
    expect(card('Review').classList.contains('off')).toBe(true);
    expect(card('Review').textContent).toContain('Turned off: its schedule and cw trigger do not start it. Run now still does.');
    expect(card('Review').textContent).not.toContain('Next start');
    (card('Review').querySelector('.loop-toggle input') as HTMLInputElement).click();
    const saved = sent.at(-1) as Extract<ControlToHelper, { type: 'saveLoop' }>;
    expect(saved.loop).not.toHaveProperty('enabled');
  });
});

describe('reordering the list', () => {
  const SHIP: Loop = { name: 'Ship', steps: [{ prompt: 'ship it', gate: false }] };
  const order = () => [...body().querySelectorAll<HTMLElement>('.loop-card')].map((node) => node.dataset.loop);
  const head = (name: string) => card(name).querySelector('.loop-card-head h3') as HTMLElement;
  const altKey = (target: HTMLElement, key: string) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key, altKey: true, bubbles: true, cancelable: true }));
  const runNow = (name: string) => [...card(name).querySelectorAll('button')].find((node) => node.textContent === 'Run now') as HTMLButtonElement;
  const drag = (type: string, target: HTMLElement, clientY = 0) => target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientY }));
  const dragOnto = (from: string, onto: string, after: boolean) => {
    const source = card(from);
    head(from).dispatchEvent(new Event('pointerdown', { bubbles: true }));
    drag('dragstart', source);
    // happy-dom lays nothing out, so a card's middle is at 0: below it is its lower half.
    drag('dragover', card(onto), after ? 10 : -10);
    drag('drop', card(onto));
    drag('dragend', source);
  };

  it('moves a card by its header to before or after another, showing the new order at once', () => {
    open(edit({ loops: [REVIEW, DEPLOY, SHIP] }));
    dragOnto('Ship', 'Review', false);
    expect(sent.at(-1)).toEqual({ type: 'moveLoop', name: 'Ship', before: 'Review', version: 'v1' });
    expect(order()).toEqual(['Ship', 'Review', 'Deploy check']);
    view.setResult({ type: 'loopsResult', ok: true, message: 'Moved "Ship".' });
    view.setEdit({ type: 'loopsEdit', edit: edit({ loops: [SHIP, REVIEW, DEPLOY], version: 'v2' }), error: null });
    dragOnto('Ship', 'Deploy check', true);
    expect(sent.at(-1)).toEqual({ type: 'moveLoop', name: 'Ship', before: null, version: 'v2' });
    expect(order()).toEqual(['Review', 'Deploy check', 'Ship']);
  });

  it('moves with Alt and the arrow keys from anywhere in the card, and keeps focus where it was', () => {
    open(edit({ loops: [REVIEW, DEPLOY, SHIP] }));
    runNow('Review').focus();
    altKey(runNow('Review'), 'ArrowDown');
    expect(sent.at(-1)).toEqual({ type: 'moveLoop', name: 'Review', before: 'Ship', version: 'v1' });
    expect(order()).toEqual(['Deploy check', 'Review', 'Ship']);
    expect(document.activeElement).toBe(runNow('Review'));
    // One move at a time: another waits for the answer.
    const before = sent.length;
    altKey(runNow('Review'), 'ArrowDown');
    expect(sent.length).toBe(before);
    view.setResult({ type: 'loopsResult', ok: true, message: 'Moved "Review".' });
    altKey(runNow('Review'), 'ArrowUp');
    expect(sent.at(-1)).toEqual({ type: 'moveLoop', name: 'Review', before: 'Deploy check', version: 'v1' });
  });

  it('leaves the arrow keys alone without Alt', () => {
    open(edit({ loops: [REVIEW, DEPLOY] }));
    const before = sent.length;
    runNow('Review').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(sent.length).toBe(before);
  });

  it('does not start a drag from the On switch, so it still clicks', () => {
    open(edit({ loops: [REVIEW, DEPLOY] }));
    card('Review')
      .querySelector('.loop-toggle input')!
      .dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(card('Review').draggable).toBe(false);
    head('Review').dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(card('Review').draggable).toBe(true);
  });

  it('says nothing when a move works, and why when it does not, then shows the file as it is', () => {
    open(edit({ loops: [REVIEW, DEPLOY] }));
    const toasts = lastToast();
    dragOnto('Deploy check', 'Review', false);
    view.setResult({ type: 'loopsResult', ok: true, message: 'Moved "Deploy check".' });
    expect(lastToast()).toBe(toasts);
    dragOnto('Review', 'Deploy check', false);
    view.setResult({ type: 'loopsResult', ok: false, message: 'The loops file changed since this was opened, so nothing was moved.' });
    expect(lastToast()?.text).toContain('nothing was moved');
    view.setEdit({ type: 'loopsEdit', edit: edit({ loops: [REVIEW, DEPLOY], version: 'v2' }), error: null });
    expect(order()).toEqual(['Review', 'Deploy check']);
  });

  it('holds redraws while a card is dragged, and ignores text dragged out of a card', () => {
    open(edit({ loops: [REVIEW, DEPLOY] }));
    drag('dragstart', card('Review'));
    expect(card('Review').classList.contains('dragging')).toBe(false);
    head('Review').dispatchEvent(new Event('pointerdown', { bubbles: true }));
    const dragging = card('Review');
    drag('dragstart', dragging);
    view.setEdit({ type: 'loopsEdit', edit: edit({ loops: [REVIEW, DEPLOY, SHIP] }), error: null });
    expect(order()).toEqual(['Review', 'Deploy check']);
    drag('dragend', dragging);
    expect(order()).toEqual(['Review', 'Deploy check', 'Ship']);
  });

  it('does not offer a drag with one loop', () => {
    open(edit({ loops: [REVIEW] }));
    head('Review').dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(card('Review').draggable).toBeFalsy();
    expect(card('Review').querySelector<HTMLElement>('.loop-card-head')!.title).toBe('');
  });
});

describe('the runs under way', () => {
  const run = (state: LoopRun['state'], sent = 1): LoopRun => ({ loop: 'Review', steps: REVIEW.steps, sent, state, sentAt: '' });

  it('shows where each run of a loop is, opens its workspace, and stops it', () => {
    open();
    expect(card('Review').querySelector('.loop-runs')).toBeNull();
    runs = { 'ws-1': run('running'), 'ws-2': run('paused') };
    view.setRuns();
    const rows = [...card('Review').querySelectorAll('.loop-run')];
    expect(rows.map((row) => row.querySelector('.loop-run-text > div')?.textContent)).toEqual([
      'app#42: Step 1 of 2 is with Claude',
      expect.stringMatching(/^ws-2: /),
    ]);
    // Each run's steps as the strip shows them; a step that has just moved on is marked for its animation.
    const chips = () => [...card('Review').querySelectorAll('.loop-run')][0].querySelectorAll('.loop-step');
    expect([...chips()].map((chip) => chip.className)).toEqual(['loop-step current', 'loop-step pending gate']);
    runs = { ...runs, 'ws-1': run('gate', 2) };
    view.setRuns();
    expect([...chips()].map((chip) => chip.className)).toEqual(['loop-step done moved', 'loop-step current gate moved']);
    runs = { ...runs, 'ws-1': run('running') };
    view.setRuns();
    click('Open', rows[0]);
    expect(opened).toEqual(['ws-1']);
    click('Stop', rows[0]);
    expect(sent.at(-1)).toEqual({ type: 'stopLoop', id: 'ws-1' });
    expect(buttons(rows[0]).some((b) => b.textContent === 'Resume')).toBe(false);
    click('Resume', rows[1]);
    expect(sent.at(-1)).toEqual({ type: 'resumeLoop', id: 'ws-2' });
    expect(card('Deploy check').querySelector('.loop-runs')).toBeNull();
  });

  it('lists the workspaces a loop runs in between runs, the one it names and those a run made, with Open', () => {
    workspaces = [
      makeWorkspace({ id: 'ws-8', name: 'reviews' }),
      makeWorkspace({ id: 'ws-9', name: 'acme/app#12', loop: 'review' }),
      makeWorkspace({ id: 'ws-1', name: 'app#42', loop: 'Review' }),
      makeWorkspace({ id: 'ws-7', name: 'acme/api#3' }),
    ];
    runs = { 'ws-1': run('gate', 2) };
    open();
    const rows = [...card('Review').querySelectorAll('.loop-run')];
    expect(rows.map((row) => row.querySelector('.loop-run-text')?.textContent)).toEqual([
      expect.stringMatching(/^app#42: /),
      'reviews: no run under way, idle',
      'acme/app#12: no run under way, needs input',
    ]);
    expect(rows[1]!.classList.contains('resting')).toBe(true);
    // Below the steps and the small print, just above the buttons.
    expect([...card('Review').children].map((n) => n.className)).toEqual(['loop-card-head', 'loop-step-list', 'loop-facts', 'loop-runs', 'settings-actions']);
    expect(buttons(rows[1]).map((b) => b.textContent)).toEqual(['Open']);
    click('Open', rows[2]);
    expect(opened).toEqual(['ws-9']);
    expect(card('Deploy check').querySelector('.loop-runs')).toBeNull();
  });

  it('marks the Loops button while anything runs', () => {
    const button = document.getElementById('loops-open') as HTMLButtonElement;
    runs = { 'ws-1': run('gate', 2) };
    view.setRuns();
    expect(button.classList.contains('running')).toBe(true);
    expect(button.title).toBe('Loops: 1 running');
    runs = {};
    view.setRuns();
    expect(button.classList.contains('running')).toBe(false);
  });
});

describe('past runs', () => {
  const SESSION_OLD = '11111111-2222-3333-4444-555555555555';
  const SESSION_NEW = '66666666-7777-8888-9999-000000000000';
  const record = (over: Partial<LoopRunRecord> = {}): LoopRunRecord => ({
    loop: 'Review',
    workspaceId: 'ws-1',
    workspace: 'app#42',
    sessionId: SESSION_NEW,
    startedAt: '2026-12-10T15:00:00.000Z',
    endedAt: '2026-12-10T15:00:21.000Z',
    outcome: 'finished',
    reply: 'Started nothing.',
    ...over,
  });
  const history = () => card('Review').querySelector('.loop-history') as HTMLDetailsElement;
  const rows = () => [...history().querySelectorAll('.loop-run')];

  it('says how each run ended and how long it took', () => {
    expect(describeRecord(record())).toBe('finished in 21s');
    expect(describeRecord(record({ outcome: 'stopped', endedAt: '2026-12-10T15:02:05.000Z' }))).toBe('stopped after 2m 5s');
    expect(describeRecord(record({ outcome: 'removed' }))).toBe('workspace removed after 21s');
  });

  it("lists a loop's past runs, folded away, with Claude's last words, and stays unfolded across a redraw", () => {
    open(edit({ history: { review: [record(), record({ sessionId: SESSION_OLD, outcome: 'stopped', reply: null })] } }));
    expect(card('Deploy check').querySelector('.loop-history')).toBeNull();
    expect(history().open).toBe(false);
    expect(history().querySelector('summary')?.textContent).toBe('Recent runs (2)');
    expect(rows()[0].querySelector('.loop-run-reply')?.textContent).toBe('Started nothing.');
    expect(rows()[0].textContent).toContain('finished in 21s');
    expect(rows()[1].querySelector('.loop-run-reply')).toBeNull();
    expect(rows()[1].classList.contains('stopped')).toBe(true);
    // Just above the buttons.
    expect([...card('Review').children].map((n) => n.className).slice(-2)).toEqual(['loop-history', 'settings-actions']);
    history().open = true;
    history().dispatchEvent(new Event('toggle'));
    view.setEdit({ type: 'loopsEdit', edit: edit({ history: { review: [record()] } }), error: null });
    expect(history().open).toBe(true);
  });

  it('points out a run that ends while the list is open, on its row or on the folded summary, and only for a while', () => {
    vi.useFakeTimers();
    try {
      open(edit({ history: { review: [record()] } }));
      expect(card('Review').querySelectorAll('.fresh')).toHaveLength(0);
      const ended = record({ startedAt: '2026-12-10T16:00:00.000Z', endedAt: '2026-12-10T16:00:21.000Z' });
      view.setEdit({ type: 'loopsEdit', edit: edit({ history: { review: [ended, record()] } }), error: null });
      expect(rows().map((row) => row.classList.contains('fresh'))).toEqual([true, false]);
      expect(history().classList.contains('fresh')).toBe(true);
      vi.advanceTimersByTime(6000);
      view.setEdit({ type: 'loopsEdit', edit: edit({ history: { review: [ended, record()] }, version: 'v2' }), error: null });
      expect(card('Review').querySelectorAll('.fresh')).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens the newest run in a workspace as it is, and resumes an older one, but not while a run is under way there', () => {
    workspaces = [makeWorkspace({ id: 'ws-1', name: 'app#42' })];
    open(edit({ history: { review: [record(), record({ sessionId: SESSION_OLD }), record({ workspaceId: 'ws-gone' })] } }));
    click('Open', rows()[0]);
    expect(opened).toEqual(['ws-1']);
    expect(sent.some((m) => m.type === 'resumeSession')).toBe(false);
    click('Open', rows()[1]);
    expect(sent.at(-1)).toEqual({ type: 'resumeSession', id: 'ws-1', sessionId: SESSION_OLD });
    expect(opened).toEqual(['ws-1', 'ws-1']);
    // A workspace that has gone, and is not in the archive, has nothing to open.
    expect(buttons(rows()[2])).toEqual([]);

    runs = { 'ws-1': { loop: 'Review', steps: REVIEW.steps, sent: 1, state: 'running', sentAt: '' } };
    view.setRuns();
    expect(buttons(rows()[1])[0].disabled).toBe(true);
    expect(buttons(rows()[0])[0].disabled).toBe(false);
  });

  it('brings a removed workspace back from the archive with the run resumed in it', () => {
    archive = [{ id: 'h-1', workspaceId: 'ws-gone' } as HistoryEntry];
    open(edit({ history: { review: [record({ workspaceId: 'ws-gone', sessionId: SESSION_OLD }), record({ workspaceId: 'ws-gone', sessionId: null })] } }));
    click('Open', rows()[0]);
    expect(restored).toEqual([['h-1', SESSION_OLD]]);
    // Without a conversation there is nothing to resume.
    expect(buttons(rows()[1])).toEqual([]);
  });

  it("formats Claude's last words as markdown, not raw text", () => {
    open(edit({ history: { review: [record({ reply: '**Approve.** No blockers at `0a08a7a`.\n\n- one\n- two' })] } }));
    const reply = rows()[0].querySelector('.loop-run-reply') as HTMLElement;
    expect(reply.querySelector('strong')?.textContent).toBe('Approve.');
    expect(reply.querySelector('code')?.textContent).toBe('0a08a7a');
    expect([...reply.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['one', 'two']);
    expect(reply.textContent).not.toContain('**');
  });
});

describe('the loop form', () => {
  it('makes a loop: Save stays off while something is missing, and sends the entry the file gets', () => {
    open();
    click('New loop', document.getElementById('loops-bar') as HTMLElement);
    click('Advanced');
    expect(problems()).toEqual(['Give the loop a name.', 'Step 1 is empty.']);
    expect(saveButton().disabled).toBe(true);
    type(body().querySelector('.config-field input') as HTMLInputElement, 'Ship');
    type(body().querySelector('textarea') as HTMLTextAreaElement, 'ship it');
    click('Add step');
    const texts = body().querySelectorAll('textarea');
    type(texts[1], 'post it');
    const secondStep = body().querySelectorAll('.loops-step')[1];
    [...secondStep.querySelectorAll<HTMLLabelElement>('.loops-check')]
      .find((label) => label.textContent === 'Wait for me')!
      .querySelector('input')!
      .click();
    const kind = body().querySelector('.loops-schedule select') as HTMLSelectElement;
    kind.value = 'at';
    kind.dispatchEvent(new Event('change'));
    expect(problems()).toEqual([]);
    saveButton().click();
    expect(sent.at(-1)).toEqual({
      type: 'saveLoop',
      previous: null,
      loop: { name: 'Ship', steps: ['ship it', { prompt: 'post it', gate: true }], schedule: { at: ['09:00'], days: 'weekdays' } },
      version: 'v1',
    });
    expect(saveButton().textContent).toBe('Saving…');
    view.setResult({ type: 'loopsResult', ok: true, message: 'Saved "Ship".' });
    expect(card('Review')).not.toBeNull();
    expect(lastToast()?.text).toBe('Saved "Ship".');
  });

  it('edits a loop under its own name, and keeps what was typed when the save is refused', () => {
    open();
    click('Edit', card('Review'));
    expect(problems()).toEqual([]);
    const name = body().querySelector('.config-field input') as HTMLInputElement;
    expect(name.value).toBe('Review');
    type(name, 'deploy CHECK');
    expect(problems()).toEqual(['Another loop is already called "deploy CHECK".']);
    type(name, 'Review it');
    saveButton().click();
    expect(sent.at(-1)).toMatchObject({ type: 'saveLoop', previous: 'Review', loop: { name: 'Review it', schedule: { every: '2h' }, workspace: 'Reviews' } });
    view.setResult({ type: 'loopsResult', ok: false, message: 'The loops file changed since this was opened.' });
    view.setEdit({ type: 'loopsEdit', edit: edit({ version: 'v2' }), error: null });
    expect((body().querySelector('.config-field input') as HTMLInputElement).value).toBe('Review it');
    saveButton().click();
    expect(sent.at(-1)).toMatchObject({ type: 'saveLoop', version: 'v2' });
  });

  it('moves and removes steps', () => {
    open();
    click('Edit', card('Review'));
    click('↓');
    expect([...body().querySelectorAll('textarea')].map((t) => t.value)).toEqual(['post it', '/code-review PR-URL']);
    click('Remove');
    expect([...body().querySelectorAll('textarea')].map((t) => t.value)).toEqual(['/code-review PR-URL']);
    expect((buttons().find((b) => b.textContent === 'Remove') as HTMLButtonElement).disabled).toBe(true);
  });

  it('duplicates a loop under a name of its own', () => {
    open();
    click('Duplicate', card('Review'));
    saveButton().click();
    expect(sent.at(-1)).toMatchObject({ type: 'saveLoop', previous: null, loop: { name: 'Review copy' } });
  });

  it('goes back to the list on Cancel, saving nothing', () => {
    open();
    click('Edit', card('Review'));
    click('Cancel');
    expect(card('Review')).not.toBeNull();
    expect(sent.some((m) => m.type === 'saveLoop')).toBe(false);
  });
});

describe('picking steps', () => {
  const commands = [
    { name: 'acme-kit:ship', kind: 'command' as const, description: 'Ship it.', argumentHint: '' },
    { name: 'triage', kind: 'skill' as const, description: '', argumentHint: '' },
  ];
  const cards = () => [...body().querySelectorAll('.loops-step-card')].map((card) => card.querySelector('.loops-step-label')!.textContent);
  const rows = () => [...body().querySelectorAll('.loops-picker-row')].map((row) => row.querySelector('.loops-picker-label')!.textContent);
  const search = () => body().querySelector('.loops-picker input') as HTMLInputElement;
  const modeButton = (label: string) => buttons().find((b) => b.textContent === label && b.parentElement?.classList.contains('loops-mode'))!;

  it('opens a new loop in Simple, asks for the default folder’s commands, and lists prompts and commands in the picker', () => {
    prompts = [{ section: 'Reviews', text: '/code-review PR-URL' }];
    open();
    click('New loop', document.getElementById('loops-bar') as HTMLElement);
    expect(modeButton('Simple').classList.contains('active')).toBe(true);
    expect(sent.at(-1)).toEqual({ type: 'listCommandsIn', cwd: '' });
    view.setCommands({ type: 'commandsIn', cwd: '', commands, error: null });
    expect(cards()).toEqual(['Empty step']);
    click('Add step');
    expect(rows()).toEqual(['/code-review PR-URL', '/acme-kit:ship', '/triage', 'Custom text']);
    type(search(), 'ship');
    expect(rows()).toEqual(['/acme-kit:ship', 'Custom text']);
    search().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(cards()).toEqual(['Empty step', '/acme-kit:ship']);
    expect(body().querySelector('.loops-picker')).toBeNull();
    (body().querySelectorAll('.loops-step button')[2] as HTMLButtonElement).click();
    expect(cards()).toEqual(['/acme-kit:ship']);
  });

  it('moves through the picker with the arrow keys, and Custom text switches to Advanced with an empty step to type', () => {
    prompts = [{ section: 'Follow-ups', text: 'yes, continue' }];
    open();
    click('New loop', document.getElementById('loops-bar') as HTMLElement);
    click('Add step');
    search().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect([...body().querySelectorAll('.loops-picker-row')].map((row) => row.classList.contains('active'))).toEqual([false, true]);
    search().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(modeButton('Advanced').classList.contains('active')).toBe(true);
    expect([...body().querySelectorAll('textarea')].map((t) => t.value)).toEqual(['', '']);
    click('Simple');
    expect(cards()).toEqual(['Empty step', 'Empty step']);
    click('Add step');
    search().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(body().querySelector('.loops-picker')).toBeNull();
    // Only the picker closes: the form keeps the loop being written.
    expect(view.isOpen).toBe(true);
    expect(cards()).toEqual(['Empty step', 'Empty step']);
  });

  it('closes only the picker on Escape from its Cancel button too', () => {
    open();
    click('New loop', document.getElementById('loops-bar') as HTMLElement);
    click('Add step');
    const cancel = buttons(body().querySelector('.loops-picker') as HTMLElement).find((b) => b.textContent === 'Cancel')!;
    cancel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(body().querySelector('.loops-picker')).toBeNull();
    expect(view.isOpen).toBe(true);
  });

  it('opens a loop of typed steps in Advanced, shows them as custom cards in Simple with a way back, and keeps the text', () => {
    open();
    click('Edit', card('Review'));
    expect(modeButton('Advanced').classList.contains('active')).toBe(true);
    click('Simple');
    expect(cards()).toEqual(['/code-review PR-URL', 'post it']);
    expect([...body().querySelectorAll('.loops-step-hint')].map((h) => h.textContent)).toEqual(['Custom', 'Custom']);
    click('Edit in Advanced');
    expect([...body().querySelectorAll('textarea')].map((t) => t.value)).toEqual(['/code-review PR-URL', 'post it']);
  });

  it('opens a loop of known steps in Simple, and asks again for commands when the folder changes', () => {
    prompts = [{ section: 'Deploys', text: 'check the deploy' }];
    open();
    click('Edit', card('Deploy check'));
    expect(modeButton('Simple').classList.contains('active')).toBe(true);
    expect(cards()).toEqual(['check the deploy']);
    const folder = [...body().querySelectorAll<HTMLInputElement>('.config-field input')].find((i) => i.placeholder === 'the default directory')!;
    type(folder, '~/code/app');
    expect(sent.filter((m) => m.type === 'listCommandsIn')).toHaveLength(1);
    folder.dispatchEvent(new Event('change'));
    expect(sent.at(-1)).toEqual({ type: 'listCommandsIn', cwd: '~/code/app' });
    // An answer for another folder is not this form's.
    view.setCommands({ type: 'commandsIn', cwd: '', commands, error: null });
    click('Add step');
    expect(rows()).toEqual(['check the deploy', 'Custom text']);
    view.setCommands({ type: 'commandsIn', cwd: '~/code/app', commands, error: null });
    expect(rows()).toEqual(['check the deploy', '/acme-kit:ship', '/triage', 'Custom text']);
  });
});

describe('starting a loop for pull requests', () => {
  const PR_REVIEW: Loop = {
    name: 'PR review',
    steps: [{ prompt: '/code-review PR-URL', gate: false }],
    on: [{ event: 'review-requested', repos: ['acme/app'] }],
  };
  const rows = () => [...body().querySelectorAll<HTMLElement>('.loops-trigger')];
  const toggle = (row: HTMLElement) => row.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  const repos = (row: HTMLElement) => row.querySelector<HTMLInputElement>('input[type="text"]')!;

  it('says on the card what starts the loop', () => {
    open(edit({ loops: [PR_REVIEW] }));
    expect(card('PR review').textContent).toContain('Starts for review requests in acme/app');
  });

  it('turns an event on with its repos, suggests the repos that have folders, and saves them as the loop’s triggers', () => {
    open(edit({ repos: ['acme/app', 'acme/web'] }));
    click('Edit', card('Deploy check'));
    expect(rows().map((row) => row.querySelector('span')?.textContent)).toEqual([
      'A review is requested from you',
      'A new PR opens in a watched repo',
      'Checks fail on one of your PRs',
    ]);
    expect(body().querySelector('.loops-triggers')?.textContent).toContain('acme/app, acme/web');
    expect(repos(rows()[0]).disabled).toBe(true);
    toggle(rows()[0]).click();
    expect(repos(rows()[0]).disabled).toBe(false);
    expect(problems()).toEqual(['List the repos to watch for review requests.']);
    type(repos(rows()[0]), 'acme/other');
    expect(problems()).toEqual(['acme/other has no folder in repoDirs, so a run for its PRs has nowhere to start.']);
    type(repos(rows()[0]), 'acme/app');
    expect(problems()).toEqual([]);
    saveButton().click();
    expect(sent.at(-1)).toMatchObject({ type: 'saveLoop', loop: { name: 'Deploy check', on: [{ event: 'review-requested', repos: ['acme/app'] }] } });
  });

  it('opens a loop’s triggers as they are', () => {
    open(edit({ loops: [PR_REVIEW], repos: ['acme/app'] }));
    click('Edit', card('PR review'));
    expect(rows().map((row) => [toggle(row).checked, repos(row).value])).toEqual([
      [true, 'acme/app'],
      [false, ''],
      [false, ''],
    ]);
  });
});

describe('a step that repeats until a check passes', () => {
  const FIX: Loop = {
    name: 'Fix CI',
    steps: [
      { prompt: 'fix the failing tests', gate: false, until: { command: 'npm test' }, rounds: 3 },
      { prompt: 'push it', gate: true },
    ],
  };

  it('says on the card what the step repeats until', () => {
    open(edit({ loops: [FIX] }));
    expect(card('Fix CI').querySelector('.loop-repeat')?.textContent).toBe('repeats until npm test passes, up to 3 times');
  });

  it('turns repeating on for a step, with its command, word and rounds, and saves it', () => {
    open();
    click('Edit', card('Deploy check'));
    click('Advanced');
    const repeat = [...body().querySelectorAll<HTMLLabelElement>('.loops-step .loops-check')].find((label) => label.textContent === 'Repeat until')!;
    repeat.querySelector('input')!.click();
    expect(problems()).toEqual(['Step 1 repeats until… what? Give it a command, a word, or both.']);
    const check = body().querySelector('.loops-step-check') as HTMLElement;
    type(check.querySelector('input[aria-label="Check command"]') as HTMLInputElement, 'npm test');
    const rounds = check.querySelector('input[type="number"]') as HTMLInputElement;
    rounds.value = '4';
    rounds.dispatchEvent(new Event('input'));
    expect(problems()).toEqual([]);
    saveButton().click();
    expect(sent.at(-1)).toMatchObject({ loop: { steps: [{ prompt: 'check the deploy', until: { command: 'npm test' }, rounds: 4 }] } });
  });
});

describe('keyboard focus across redraws', () => {
  const fields = () => [...body().querySelectorAll<HTMLInputElement>('.config-field input')];

  it('keeps focus on a card’s button when a refresh redraws the list', () => {
    open();
    const run = buttons(card('Review')).find((b) => b.textContent === 'Run now')!;
    run.focus();
    view.setEdit({ type: 'loopsEdit', edit: edit({ next: {} }), error: null });
    expect(run.isConnected).toBe(false);
    expect(document.activeElement?.textContent).toBe('Run now');
    expect(card('Review').contains(document.activeElement)).toBe(true);
  });

  it('leaves the list, and a selection in it, alone when a refresh changes nothing', () => {
    open();
    const before = card('Review');
    view.setEdit({ type: 'loopsEdit', edit: edit(), error: null });
    view.setRuns();
    expect(card('Review')).toBe(before);
    // A change to what the card does not show still redraws it, so its buttons act on the loop as it is now.
    view.setEdit({ type: 'loopsEdit', edit: edit({ version: 'v2' }), error: null });
    expect(card('Review')).not.toBe(before);
  });

  it('keeps focus and the caret in the field being typed in when the folder’s commands arrive', () => {
    open();
    click('Edit', card('Review'));
    const name = fields()[0];
    name.focus();
    name.setSelectionRange(2, 2);
    view.setCommands({ type: 'commandsIn', cwd: '', commands: [], error: null });
    const now = document.activeElement as HTMLInputElement;
    expect(name.isConnected).toBe(false);
    expect(now.value).toBe('Review');
    expect([now.selectionStart, now.selectionEnd]).toEqual([2, 2]);
  });

  it('does not redraw the form when the folder changes, so Tab moves on to the next field', () => {
    open();
    click('Edit', card('Deploy check'));
    const folder = fields().find((i) => i.placeholder === 'the default directory')!;
    type(folder, '~/code/app');
    folder.dispatchEvent(new Event('change'));
    expect(folder.isConnected).toBe(true);
    expect(sent.at(-1)).toEqual({ type: 'listCommandsIn', cwd: '~/code/app' });
  });
});

describe('the Teams watcher form', () => {
  it('saves the watcher loop, then allows exactly what it needs in its folder, and says both', () => {
    open();
    (document.getElementById('loops-new-watcher') as HTMLButtonElement).click();
    const inputs = () => [...body().querySelectorAll<HTMLInputElement>('input[type="text"]')];
    type(inputs()[1], 'Deploys');
    expect(problems()).toContain('Paste a link to a message in the chat or channel (… → Copy link in Teams).');
    type(inputs()[2], 'https://teams.microsoft.com/l/message/19%3aabc%40thread.v2/17?context=x');
    type(inputs()[3], 'asks for a deploy check');
    const loop = body().querySelector('.loops-rule select') as HTMLSelectElement;
    loop.value = 'Deploy check';
    loop.dispatchEvent(new Event('change'));
    expect(problems()).toEqual([]);
    expect([...body().querySelectorAll('.loops-allow li')].map((li) => li.textContent)).toEqual([
      'mcp__claude_ai_Microsoft_365__chat_message_search',
      'Bash(cw seen teams-watch:*)',
      'Bash(cw trigger Deploy check)',
    ]);
    expect(body().querySelector('.loops-preview')?.textContent).toContain('run `cw trigger Deploy check`');
    expect(body().querySelector('.loops-preview')?.textContent).toContain('Keep only messages whose chatId is 19:abc@thread.v2.');
    saveButton('Save watcher').click();
    expect(sent.at(-1)).toMatchObject({
      type: 'saveLoop',
      previous: null,
      loop: { name: 'Teams watch', schedule: { every: '15m' }, workspace: 'Teams watch', cwd: '~/watchers/teams', fresh: true },
    });
    view.setResult({ type: 'loopsResult', ok: true, message: 'Saved "Teams watch".' });
    expect(sent.at(-1)).toEqual({ type: 'writeWatcherSettings', cwd: '~/watchers/teams', key: 'teams-watch', loops: ['Deploy check'], prLoops: [] });
    view.setResult({ type: 'loopsResult', ok: true, message: 'Allowed in ~/watchers/teams/.claude/settings.json.' });
    expect(lastToast()?.text).toBe('Saved "Teams watch". Allowed in ~/watchers/teams/.claude/settings.json.');
  });

  it('writes no permissions when that is unticked, or when the save fails', () => {
    open();
    (document.getElementById('loops-new-watcher') as HTMLButtonElement).click();
    const inputs = () => [...body().querySelectorAll<HTMLInputElement>('input[type="text"]')];
    type(inputs()[1], 'Deploys');
    type(inputs()[2], 'https://teams.microsoft.com/l/message/19%3aabc%40thread.v2/17?context=x');
    type(inputs()[3], 'asks for a deploy check');
    const loop = body().querySelector('.loops-rule select') as HTMLSelectElement;
    loop.value = 'Deploy check';
    loop.dispatchEvent(new Event('change'));
    saveButton('Save watcher').click();
    view.setResult({ type: 'loopsResult', ok: false, message: 'nope' });
    expect(sent.some((m) => m.type === 'writeWatcherSettings')).toBe(false);
    const allow = [...body().querySelectorAll<HTMLInputElement>('.loops-check input')].at(-1) as HTMLInputElement;
    allow.click();
    saveButton('Save watcher').click();
    view.setResult({ type: 'loopsResult', ok: true, message: 'Saved.' });
    expect(sent.some((m) => m.type === 'writeWatcherSettings')).toBe(false);
  });

  it('starts a loop once for each PR a post links, allowed only with a PR link', () => {
    open();
    (document.getElementById('loops-new-watcher') as HTMLButtonElement).click();
    const inputs = () => [...body().querySelectorAll<HTMLInputElement>('input[type="text"]')];
    type(inputs()[1], 'Pod');
    type(inputs()[2], 'https://teams.microsoft.com/l/message/19%3aabc%40thread.v2/17?context=x');
    type(inputs()[3], 'links a pull request');
    const loop = body().querySelector('.loops-rule select') as HTMLSelectElement;
    loop.value = 'Deploy check';
    loop.dispatchEvent(new Event('change'));
    (body().querySelector('.loops-rule input[type="checkbox"]') as HTMLInputElement).click();
    expect([...body().querySelectorAll('.loops-allow li')].map((li) => li.textContent)).toContain('Bash(cw trigger Deploy check --pr:*)');
    expect(body().querySelector('.loops-preview')?.textContent).toContain('run `cw trigger Deploy check --pr <link>` for each GitHub pull request link in it');
    saveButton('Save watcher').click();
    view.setResult({ type: 'loopsResult', ok: true, message: 'Saved.' });
    expect(sent.at(-1)).toEqual({ type: 'writeWatcherSettings', cwd: '~/watchers/teams', key: 'teams-watch', loops: [], prLoops: ['Deploy check'] });
  });
});

describe('the pull request box', () => {
  it('closes on Escape without closing the view', () => {
    open(edit({ loops: [{ name: 'PR review', steps: [{ prompt: '/code-review PR-URL', gate: false }] }] }));
    click('Run now', card('PR review'));
    expect(body().querySelector('.loop-pr-prompt')).not.toBeNull();
    const box = () => body().querySelector('.loop-pr-prompt input') as HTMLInputElement;
    box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(box()).toBeNull();
    expect(view.isOpen).toBe(true);
  });
});

describe('without the helper', () => {
  const HELD: Loop = { name: 'Ship', steps: [{ prompt: 'ship it', gate: false }] };
  const names = () => [...body().querySelectorAll<HTMLElement>('[data-loop]')].map((node) => node.dataset.loop);
  const moveDown = (name: string) => card(name).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }));

  it('says a save was not sent, keeps the form, and saves once the helper is back', () => {
    open();
    click('Edit', card('Review'));
    connected = false;
    saveButton().click();
    expect(lastToast()).toEqual({ text: expect.stringContaining('not connected'), kind: 'bad' });
    expect(saveButton().textContent).toBe('Save');
    expect(saveButton().disabled).toBe(false);
    connected = true;
    saveButton().click();
    expect(sent.at(-1)).toMatchObject({ type: 'saveLoop', previous: 'Review' });
  });

  it('puts the On switch back, and leaves the order alone, when the change was not sent', () => {
    open(edit({ loops: [REVIEW, DEPLOY, HELD] }));
    connected = false;
    const on = () => card('Review').querySelector('.loop-toggle input') as HTMLInputElement;
    on().click();
    expect(on().checked).toBe(true);
    expect(on().disabled).toBe(false);
    // One the helper refuses goes back as well.
    connected = true;
    on().click();
    view.setResult({ type: 'loopsResult', ok: false, message: 'The file changed.' });
    expect(on().checked).toBe(true);
    connected = false;
    moveDown('Review');
    expect(names()).toEqual(['Review', 'Deploy check', 'Ship']);
  });

  it('stops waiting for an answer the helper went away without giving, and asks for the loops when it is back', () => {
    open();
    click('Edit', card('Review'));
    saveButton().click();
    expect(saveButton().textContent).toBe('Saving…');
    view.setConnected(false);
    expect(lastToast()).toEqual({ text: expect.stringContaining('before it answered'), kind: 'bad' });
    expect(saveButton().textContent).toBe('Save');
    view.setConnected(true);
    expect(sent.at(-1)).toEqual({ type: 'getLoopsEdit' });
    saveButton().click();
    expect(sent.at(-1)).toMatchObject({ type: 'saveLoop' });
  });

  it('asks for nothing when it reconnects while closed', () => {
    view.setConnected(true);
    expect(sent).toEqual([]);
  });
});
