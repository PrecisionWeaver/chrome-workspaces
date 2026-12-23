import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ControlToHelper } from '../../../shared/protocol/protocol';
import type { Workspace } from '../../../shared/protocol/workspace';
import { installChrome } from '../../testing/chrome-mock';
import { makeReview, makeWorkspace } from '../../testing/fixtures';
import { installAttention } from './attention';

let fake: ReturnType<typeof installChrome>;
let list: Workspace[];
let opened: Workspace[];
let sent: ControlToHelper[];
let attention: ReturnType<typeof installAttention>;

beforeEach(() => {
  fake = installChrome();
  list = [makeWorkspace({ id: 'ws-a', name: 'acme/app' }), makeWorkspace({ id: 'ws-b', name: 'acme/api' })];
  opened = [];
  sent = [];
  attention = installAttention({ workspaces: () => list, open: (workspace) => opened.push(workspace), send: (message) => (sent.push(message), true) });
});
afterEach(() => vi.unstubAllGlobals());

const titles = () => fake.mock.notifications.create.mock.calls.map(([, options]) => (options as { title: string }).title);

describe('the badge', () => {
  it('counts the workspaces waiting for input, and clears when none are', async () => {
    await attention.announce({ 'ws-a': 'needs_input', 'ws-b': 'idle' }, {});
    expect(fake.mock.action.setBadgeText).toHaveBeenLastCalledWith({ text: '1' });
    await attention.announce({ 'ws-a': 'working', 'ws-b': 'idle' }, {});
    expect(fake.mock.action.setBadgeText).toHaveBeenLastCalledWith({ text: '' });
  });

  it('counts those that need you in red, and those that finished in blue once none do', async () => {
    const idle = { type: 'idle_prompt', message: 'Claude is waiting for your input' };
    list.push(makeWorkspace({ id: 'ws-c', name: 'acme/web' }));
    const statuses = { 'ws-a': 'needs_input', 'ws-b': 'needs_input', 'ws-c': 'needs_input' } as const;
    await attention.announce(statuses, { 'ws-b': idle, 'ws-c': idle });
    expect(fake.mock.action.setBadgeText).toHaveBeenLastCalledWith({ text: '1' });
    expect(fake.mock.action.setBadgeBackgroundColor).toHaveBeenLastCalledWith({ color: '#f26d6d' });
    await attention.announce({ ...statuses, 'ws-a': 'working' }, { 'ws-b': idle, 'ws-c': idle });
    expect(fake.mock.action.setBadgeText).toHaveBeenLastCalledWith({ text: '2' });
    expect(fake.mock.action.setBadgeBackgroundColor).toHaveBeenLastCalledWith({ color: '#6fa3ff' });
  });
});

describe('notifications', () => {
  it('notify when a workspace starts waiting or finishes, if they are on, and not for the first state', async () => {
    fake.storage.local.prefs = { notify: true };
    await attention.announce({ 'ws-a': 'working', 'ws-b': 'working' }, {});
    expect(fake.mock.notifications.create).not.toHaveBeenCalled();
    await attention.announce({ 'ws-a': 'needs_input', 'ws-b': 'idle' }, {});
    expect(fake.mock.notifications.create).toHaveBeenCalledWith('ws-ws-a', expect.objectContaining({ title: 'acme/app needs your input' }));
    expect(fake.mock.notifications.create).toHaveBeenCalledWith('ws-ws-b', expect.objectContaining({ title: 'acme/api finished' }));
  });

  it('sound as chosen for a workspace that waits and for one that finished', async () => {
    fake.storage.local.prefs = { notify: true, soundWaiting: 'Glass', soundFinished: 'none' };
    await attention.announce({ 'ws-a': 'working', 'ws-b': 'working' }, {});
    await attention.announce({ 'ws-a': 'working', 'ws-b': 'idle' }, {});
    expect(sent).toEqual([]);
    expect(fake.mock.notifications.create).toHaveBeenLastCalledWith('ws-ws-b', expect.objectContaining({ silent: true }));
    await attention.announce({ 'ws-a': 'needs_input', 'ws-b': 'idle' }, {});
    expect(sent).toEqual([{ type: 'playSound', sound: 'Glass' }]);
  });

  it('say what a waiting workspace wants, so a permission prompt can be told from a question', async () => {
    fake.storage.local.prefs = { notify: true };
    await attention.announce({ 'ws-a': 'working' }, {});
    await attention.announce({ 'ws-a': 'needs_input' }, { 'ws-a': { type: 'permission_prompt', message: 'Claude needs your permission to use Bash' } });
    expect(fake.mock.notifications.create).toHaveBeenCalledWith(
      'ws-ws-a',
      expect.objectContaining({ title: 'acme/app needs your permission', message: 'Claude needs your permission to use Bash' }),
    );
  });

  it('tell of an error that ended a turn, even a message that failed before any work was seen', async () => {
    fake.storage.local.prefs = { notices: { error: { on: true, sound: 'Glass' } } };
    const nudge = { type: 'idle_prompt', message: '' };
    await attention.announce({ 'ws-a': 'needs_input' }, { 'ws-a': nudge });
    await attention.announce({ 'ws-a': 'needs_input' }, { 'ws-a': { type: 'api_error', message: 'API Error: 500' } });
    expect(fake.mock.notifications.create).toHaveBeenCalledTimes(1);
    expect(fake.mock.notifications.create).toHaveBeenCalledWith(
      'ws-ws-a',
      expect.objectContaining({ title: 'acme/app stopped on an error', message: 'API Error: 500' }),
    );
  });

  it('stay quiet when they are off, but the badge still counts', async () => {
    await attention.announce({ 'ws-a': 'working' }, {});
    await attention.announce({ 'ws-a': 'needs_input' }, {});
    expect(fake.mock.notifications.create).not.toHaveBeenCalled();
    expect(fake.mock.action.setBadgeText).toHaveBeenLastCalledWith({ text: '1' });
  });

  it('with only loop gates on, tell of a loop waiting at a gate and nothing else', async () => {
    fake.storage.local.prefs = { notifyGates: true };
    const gate = { type: 'loop_gate', message: 'Loop "PR review" is at a gate, step 3 of 3: press Enter in the terminal to send "post it".' };
    await attention.announce({ 'ws-a': 'working', 'ws-b': 'working' }, {});
    await attention.announce(
      { 'ws-a': 'idle', 'ws-b': 'needs_input' },
      { 'ws-b': { type: 'permission_prompt', message: 'Claude needs your permission to use Bash' } },
    );
    expect(fake.mock.notifications.create).not.toHaveBeenCalled();
    await attention.announce({ 'ws-a': 'needs_input', 'ws-b': 'needs_input' }, { 'ws-a': gate });
    expect(fake.mock.notifications.create).toHaveBeenCalledTimes(1);
    expect(fake.mock.notifications.create).toHaveBeenCalledWith(
      'ws-ws-a',
      expect.objectContaining({ title: 'acme/app needs your input', message: gate.message }),
    );
  });

  it('tell a turn that ended from one still unanswered a minute later', async () => {
    fake.storage.local.prefs = { notify: true };
    const nudge = { type: 'idle_prompt', message: 'Claude is waiting for your input' };
    await attention.announce({ 'ws-a': 'working' }, {});
    await attention.announce({ 'ws-a': 'idle' }, {});
    await attention.announce({ 'ws-a': 'needs_input' }, { 'ws-a': nudge });
    expect(titles()).toEqual(['acme/app finished', 'acme/app is still waiting for you']);
  });

  it('skip a workspace that is no longer listed', async () => {
    fake.storage.local.prefs = { notify: true };
    await attention.announce({ 'ws-a': 'working' }, {});
    list = [];
    await attention.announce({ 'ws-a': 'needs_input' }, {});
    expect(fake.mock.notifications.create).not.toHaveBeenCalled();
  });

  it('open the workspace when clicked, and dismiss the notification; an unknown one is only dismissed', () => {
    fake.events.notifications.onClicked.emit('ws-ws-a');
    expect(opened.map((ws) => ws.id)).toEqual(['ws-a']);
    expect(fake.mock.notifications.clear).toHaveBeenCalledWith('ws-ws-a');
    fake.events.notifications.onClicked.emit('ws-gone');
    expect(opened).toHaveLength(1);
    expect(fake.mock.notifications.clear).toHaveBeenCalledWith('ws-gone');
  });
});

describe('announceReviews', () => {
  const url = 'https://github.com/acme/app/pull/42';
  const reviews = (...items: ReturnType<typeof makeReview>[]) => ({ items, error: null, fetchedAt: '2026-01-01T00:00:00Z', refreshing: false });
  const own = makeReview({ repo: 'acme/app', number: 42, url, title: 'Round the total', found: ['own'], ci: 'pending', merge: 'review' });

  it('notifies of each kind that is on, with its sound', async () => {
    const on = { on: true, sound: 'none' };
    fake.storage.local.prefs = { notices: { review: on, checks: { on: true, sound: ['Glass'] }, mergeable: on } };
    await attention.announceReviews(reviews(own));
    expect(fake.mock.notifications.create).not.toHaveBeenCalled();
    const asked = makeReview({ repo: 'acme/api', number: 7, url: 'https://github.com/acme/api/pull/7', author: 'octocat', found: ['requested'] });
    await attention.announceReviews(reviews({ ...own, ci: 'failing' }, asked));
    await attention.announceReviews(reviews({ ...own, ci: 'passing', merge: 'ready' }, asked));
    expect(titles()).toEqual(['Checks failed on app#42', 'octocat wants your review on api#7', 'app#42 can merge']);
    expect(sent).toEqual([{ type: 'playSound', sound: 'Glass' }]);
  });

  it('stays quiet for a kind that is off', async () => {
    fake.storage.local.prefs = { notify: true };
    await attention.announceReviews(reviews(own));
    await attention.announceReviews(reviews({ ...own, ci: 'failing' }));
    expect(fake.mock.notifications.create).not.toHaveBeenCalled();
  });

  it('opens the pull request when clicked, and brings its window forward', async () => {
    fake.events.notifications.onClicked.emit(`pr-checks-${url}`);
    await vi.waitFor(() => expect(fake.mock.windows.update).toHaveBeenCalledWith(expect.any(Number), { focused: true }));
    expect(fake.mock.tabs.create).toHaveBeenCalledWith({ url });
    expect(opened).toEqual([]);
  });
});

describe('what a workspace reports besides its status', () => {
  const on = { on: true, sound: 'none' };

  it('says nothing of a loop that finished or a conversation compacted while its kind is off', async () => {
    await attention.notifyLoopFinished({ type: 'loopFinished', id: 'ws-a', loop: 'Review a pull request' });
    await attention.notifyCompacted({ type: 'compacted', id: 'ws-a', at: 1 });
    expect(fake.mock.notifications.create).not.toHaveBeenCalled();
  });

  it('notifies of a loop that finished, by its name, and opens its workspace when clicked', async () => {
    fake.storage.local.prefs = { notices: { loopFinished: on } };
    await attention.notifyLoopFinished({ type: 'loopFinished', id: 'ws-a', loop: 'Review a pull request' });
    await attention.notifyLoopFinished({ type: 'loopFinished', id: 'gone', loop: 'Review a pull request' });
    expect(fake.mock.notifications.create).toHaveBeenCalledTimes(1);
    expect(fake.mock.notifications.create).toHaveBeenCalledWith(
      'loopFinished-ws-a',
      expect.objectContaining({ title: 'acme/app finished Review a pull request', silent: true }),
    );
    fake.events.notifications.onClicked.emit('loopFinished-ws-a');
    expect(opened.map((ws) => ws.id)).toEqual(['ws-a']);
  });

  it('notifies of a conversation claude compacted, with its own sound, and opens its workspace when clicked', async () => {
    fake.storage.local.prefs = { notices: { compacted: { on: true, sound: ['Glass'] } } };
    await attention.notifyCompacted({ type: 'compacted', id: 'ws-b', at: 1 });
    expect(fake.mock.notifications.create).toHaveBeenCalledWith('compacted-ws-b', expect.objectContaining({ title: 'acme/api compacted its conversation' }));
    expect(sent).toEqual([{ type: 'playSound', sound: 'Glass' }]);
    fake.events.notifications.onClicked.emit('compacted-ws-b');
    expect(opened.map((ws) => ws.id)).toEqual(['ws-b']);
  });
});

describe('notifySent', () => {
  it('says whether text was sent to a workspace', async () => {
    await attention.notifySent({ type: 'sent', id: 'ws-a', ok: true, message: 'Pasted it into its terminal, not submitted.' });
    await attention.notifySent({ type: 'sent', id: 'ws-a', ok: false, message: 'no terminal' });
    await attention.notifySent({ type: 'sent', id: 'gone', ok: false, message: 'no terminal' });
    expect(titles()).toEqual(['Sent to acme/app', 'Could not send to acme/app', 'Could not send to workspace']);
    // The helper words the message, so a paste that was cut says so.
    expect(fake.mock.notifications.create.mock.calls[0][1]).toMatchObject({ message: 'Pasted it into its terminal, not submitted.' });
    expect(fake.mock.notifications.create.mock.calls[1][1]).toMatchObject({ message: 'no terminal' });
  });
});

describe('with notifications off', () => {
  it('shows none of the kinds that are on, keeps the badge, and does not catch up once they are on again', async () => {
    const on = { on: true, sound: ['Glass'] };
    const notices = { question: on, checks: on, compacted: on };
    fake.storage.local.prefs = { notificationsOn: false, notices };
    const own = makeReview({ repo: 'acme/app', number: 42, found: ['own'], ci: 'pending', merge: 'review' });
    const reviews = (ci: 'pending' | 'failing') => ({ items: [{ ...own, ci }], error: null, fetchedAt: '2026-01-01T00:00:00Z', refreshing: false });
    await attention.announce({ 'ws-a': 'working' }, {});
    await attention.announce({ 'ws-a': 'needs_input' }, {});
    await attention.announceReviews(reviews('pending'));
    await attention.announceReviews(reviews('failing'));
    await attention.notifyCompacted({ type: 'compacted', id: 'ws-b', at: 1 });
    expect(fake.mock.action.setBadgeText).toHaveBeenLastCalledWith({ text: '1' });
    fake.storage.local.prefs = { notificationsOn: true, notices };
    await attention.announce({ 'ws-a': 'needs_input' }, {});
    await attention.announceReviews(reviews('failing'));
    expect(titles()).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('still says, silently, that text did not reach a workspace', async () => {
    fake.storage.local.prefs = { notificationsOn: false };
    await attention.notifySent({ type: 'sent', id: 'ws-a', ok: true, message: 'Pasted.' });
    await attention.notifySent({ type: 'sent', id: 'ws-a', ok: false, message: 'no terminal' });
    expect(titles()).toEqual(['Could not send to acme/app']);
    expect(fake.mock.notifications.create.mock.calls[0]![1]).toMatchObject({ silent: true });
  });
});
