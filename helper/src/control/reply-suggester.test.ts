import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WaitingOn, Workspace, WorkspaceStatus } from '../../../shared/protocol/workspace';
import { ReplySuggester } from './reply-suggester';

const ID = 'ws-0000000a';
const NOW = Date.parse('2026-01-01T10:01:00Z');
const PR_URL = 'https://github.com/acme/app/pull/7';

let status: WorkspaceStatus;
let waiting: WaitingOn | null;
let workspace: Partial<Workspace>;
let usual: string[];
let turn: { prompt: string; startedAt: string; endedAt: string | null };
let own: Record<string, string>;
const viewer = vi.fn(async () => 'Octocat');
const branchPr = vi.fn<(cwd: string) => Promise<string>>();
let suggester: ReplySuggester;

const pr = (over: object = {}) =>
  JSON.stringify({
    number: 7,
    url: PR_URL,
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    mergedAt: null,
    author: { login: 'octocat' },
    statusCheckRollup: [],
    ...over,
  });
const passed = [{ __typename: 'CheckRun', name: 'Vitest', status: 'COMPLETED', conclusion: 'SUCCESS' }];

/** Long enough that a lookup is not shared with the one before. */
const later = (ms = 60_000) => vi.setSystemTime(Date.now() + ms);

/** Every answer to one request, by the time it has been dealt with. */
async function ask(again = false): Promise<unknown[]> {
  const answers: unknown[] = [];
  await suggester.suggest(ID, again, (message) => answers.push(message));
  return answers;
}
const ready = (...suggestions: string[]) => [{ type: 'replies', id: ID, mode: 'ready', suggestions }];

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  status = 'idle';
  waiting = null;
  workspace = { id: ID, cwd: '/Users/me/app' };
  usual = [];
  turn = { prompt: 'have a look', startedAt: '2026-01-01T09:59:00Z', endedAt: '2026-01-01T10:00:00Z' };
  own = {};
  viewer.mockClear();
  branchPr.mockReset();
  branchPr.mockRejectedValue(new Error('no pull requests found for branch "x"'));
  suggester = new ReplySuggester({
    store: { get: (id: string) => (id === ID ? workspace : undefined) },
    statuses: () => ({ [ID]: status }),
    waiting: () => (waiting ? { [ID]: waiting } : {}),
    activity: () => [
      { kind: 'turn', ...turn },
      { kind: 'compaction', at: '', trigger: 'auto' },
    ],
    branchPr,
    viewer,
    resumeId: () => 'session-1',
    workingDir: () => null,
    slashCommands: () => [{ name: 'test', kind: 'command', description: '', argumentHint: '' }],
    usualReplies: () => usual,
    replyWording: (said: RegExp) => Object.entries(own).find(([key]) => said.test(key))?.[1] ?? null,
    repliesDelayMs: 0,
  } as unknown as ConstructorParameters<typeof ReplySuggester>[0]);
});
afterEach(() => void vi.useRealTimers());

describe('a claude waiting for the next message', () => {
  it('is offered what is usually said, without commands the directory lacks', async () => {
    usual = ['/test', 'post it', '/deploy'];
    expect(await ask()).toEqual(ready('/test', 'post it'));
    expect(branchPr).toHaveBeenCalledWith('/Users/me/app');
  });

  it('is offered what the pull request calls for first, each reply once', async () => {
    usual = ['post it', 'fix the merge conflicts'];
    branchPr.mockResolvedValue(pr({ mergeable: 'CONFLICTING' }));
    expect(await ask()).toEqual(ready('fix the merge conflicts', 'post it'));
  });

  it('is offered it in the person’s own words, when they have some', async () => {
    own = { 'we have merge conflicts': 'We have merge conflicts' };
    branchPr.mockResolvedValue(pr({ mergeable: 'CONFLICTING' }));
    expect(await ask()).toEqual(ready('We have merge conflicts'));
  });

  it('hears of a merge made since', async () => {
    branchPr.mockResolvedValue(pr({ isDraft: true, statusCheckRollup: passed }));
    expect(await ask()).toEqual(ready('mark it ready'));
    later();
    branchPr.mockResolvedValue(pr({ state: 'MERGED', mergedAt: '2026-01-01T10:01:30Z' }));
    expect(await ask(true)).toEqual(ready('merged'));
  });

  it('does not ask GitHub again about a folder with no pull request, until a turn ends', async () => {
    await ask();
    later();
    await ask(true);
    expect(branchPr).toHaveBeenCalledTimes(1);
    await ask();
    expect(branchPr).toHaveBeenCalledTimes(2);
    branchPr.mockRejectedValue(new Error('fatal: not a git repository'));
    later();
    await ask();
    later();
    await ask(true);
    expect(branchPr).toHaveBeenCalledTimes(3);
  });

  it('leaves what is shown alone when a later look fails, and GitHub too for a while', async () => {
    usual = ['post it'];
    branchPr.mockRejectedValue(new Error('could not connect'));
    expect(await ask()).toEqual(ready('post it'));
    later();
    expect(await ask(true)).toEqual([]);
    expect(branchPr).toHaveBeenCalledTimes(1);
    later(5 * 60_000);
    expect(await ask(true)).toEqual([]);
    expect(branchPr).toHaveBeenCalledTimes(2);
  });

  it('shares one look between panels', async () => {
    branchPr.mockResolvedValue(pr({ mergeable: 'CONFLICTING' }));
    expect(await Promise.all([ask(), ask()])).toEqual([ready('fix the merge conflicts'), ready('fix the merge conflicts')]);
    expect(branchPr).toHaveBeenCalledTimes(1);
    later();
    await ask();
    expect(branchPr).toHaveBeenCalledTimes(2);
    expect(viewer).toHaveBeenCalledTimes(1);
  });

  it('leaves someone else’s pull request alone', async () => {
    branchPr.mockResolvedValue(pr({ mergeable: 'CONFLICTING', author: { login: 'hubot' } }));
    expect(await ask()).toEqual(ready());
  });

  describe('when GitHub is slow', () => {
    let arrive: (json: string) => void;
    beforeEach(() => {
      vi.useFakeTimers({ now: NOW });
      usual = ['post it'];
      branchPr.mockReturnValue(new Promise((done) => (arrive = done)));
    });
    const begin = (again: boolean) => {
      const answers: unknown[] = [];
      const done = suggester.suggest(ID, again, (message) => answers.push(message));
      return { answers, done };
    };

    it('answers without it, and again once it has', async () => {
      const { answers, done } = begin(false);
      await vi.advanceTimersByTimeAsync(1600);
      expect(answers).toEqual(ready('post it'));
      arrive(pr({ mergeable: 'CONFLICTING' }));
      await done;
      expect(answers).toEqual([...ready('post it'), ...ready('fix the merge conflicts', 'post it')]);
    });

    it('waits for it when only looking again, so nothing shown comes and goes', async () => {
      const { answers, done } = begin(true);
      await vi.advanceTimersByTimeAsync(5000);
      expect(answers).toEqual([]);
      arrive(pr({ mergeable: 'CONFLICTING' }));
      await done;
      expect(answers).toEqual(ready('fix the merge conflicts', 'post it'));
    });

    it('drops what it says of a turn that another has followed', async () => {
      const { answers, done } = begin(false);
      await vi.advanceTimersByTimeAsync(1600);
      turn = { prompt: 'fix them', startedAt: '2026-01-01T10:01:01Z', endedAt: '2026-01-01T10:01:02Z' };
      arrive(pr({ mergeable: 'CONFLICTING' }));
      await done;
      expect(answers).toEqual(ready('post it'));
    });
  });

  it('is not answered once it has been set to work', async () => {
    branchPr.mockImplementation(async () => {
      status = 'working';
      return pr();
    });
    expect(await ask()).toEqual([]);
  });
});

describe('a claude at work', () => {
  beforeEach(() => {
    status = 'working';
  });

  it('is asked after once it has been at it for a while', async () => {
    usual = ['post it'];
    const working = (...suggestions: string[]) => [{ type: 'replies', id: ID, mode: 'working', suggestions }];
    turn = { ...turn, endedAt: null };
    expect(await ask(true)).toEqual(working());
    later();
    expect(await ask(true)).toEqual(working("how's it going?"));
    own = { 'hows it going': 'hows it going' };
    expect(await ask(true)).toEqual(working('hows it going'));
    expect(branchPr).not.toHaveBeenCalled();
  });
});

it('has nothing to offer at a prompt', async () => {
  status = 'needs_input';
  waiting = { type: 'permission_prompt', message: '' };
  usual = ['post it'];
  expect(await ask()).toEqual([]);
});
