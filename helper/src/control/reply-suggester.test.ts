import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewRequest } from '../../../shared/protocol/pull-requests';
import type { WaitingOn, Workspace, WorkspaceStatus } from '../../../shared/protocol/workspace';
import { ReplySuggester } from './reply-suggester';

const ID = 'ws-0000000a';
const AT = Date.parse('2026-01-01T10:00:00Z');
const PR_URL = 'https://github.com/acme/app/pull/7';

let status: WorkspaceStatus;
let waiting: WaitingOn | null;
let workspace: Partial<Workspace>;
let usual: string[];
let newest: { key: string; at: number } | null;
let own: Record<string, string>;
let reviews: Partial<ReviewRequest>[];
const branchPr = vi.fn<(cwd: string) => Promise<string>>();
let suggester: ReplySuggester;

const pr = (over: object = {}) =>
  JSON.stringify({ number: 7, url: PR_URL, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergedAt: null, statusCheckRollup: [], ...over });
const passed = [{ __typename: 'CheckRun', name: 'Vitest', status: 'COMPLETED', conclusion: 'SUCCESS' }];

/** Every answer to one request, by the time it has been dealt with. */
async function ask(again = false): Promise<unknown[]> {
  const answers: unknown[] = [];
  await suggester.suggest(ID, again, (message) => answers.push(message));
  return answers;
}
const ready = (...suggestions: string[]) => [{ type: 'replies', id: ID, mode: 'ready', suggestions }];

beforeEach(() => {
  status = 'idle';
  waiting = null;
  workspace = { id: ID, cwd: '/Users/me/app' };
  usual = [];
  newest = { key: 'have a look', at: AT };
  own = {};
  reviews = [];
  branchPr.mockReset();
  branchPr.mockRejectedValue(new Error('no pull requests found for branch "x"'));
  suggester = new ReplySuggester({
    store: { get: (id: string) => (id === ID ? workspace : undefined) },
    statuses: () => ({ [ID]: status }),
    waiting: () => (waiting ? { [ID]: waiting } : {}),
    reviews: { state: () => ({ items: reviews }) },
    branchPr,
    resumeId: () => 'session-1',
    workingDir: () => null,
    slashCommands: () => [{ name: 'test', kind: 'command', description: '', argumentHint: '' }],
    usualReplies: () => usual,
    newestPrompt: () => newest,
    replyWording: (said: RegExp) => Object.entries(own).find(([key]) => said.test(key))?.[1] ?? null,
    repliesDelayMs: 0,
  } as unknown as ConstructorParameters<typeof ReplySuggester>[0]);
});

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
    branchPr.mockResolvedValue(pr({ state: 'MERGED', mergedAt: '2026-01-01T10:10:00Z' }));
    expect(await ask(true)).toEqual(ready('merged'));
  });

  it('does not ask GitHub again about a branch with no pull request, until a turn ends', async () => {
    await ask();
    await ask(true);
    expect(branchPr).toHaveBeenCalledTimes(1);
    await ask();
    expect(branchPr).toHaveBeenCalledTimes(2);
  });

  it('does ask again after a failure that says nothing of the branch', async () => {
    branchPr.mockRejectedValue(new Error('could not connect'));
    await ask();
    await ask(true);
    expect(branchPr).toHaveBeenCalledTimes(2);
  });

  it('leaves someone else’s pull request alone, and not your own', async () => {
    workspace = { ...workspace, pr: PR_URL };
    branchPr.mockResolvedValue(pr({ mergeable: 'CONFLICTING' }));
    expect(await ask()).toEqual(ready());
    expect(branchPr).not.toHaveBeenCalled();
    reviews = [{ url: PR_URL, found: ['own'] }];
    expect(await ask()).toEqual(ready('fix the merge conflicts'));
  });

  it('is answered without a slow GitHub, and again once it has', async () => {
    vi.useFakeTimers();
    usual = ['post it'];
    let arrive = (_json: string) => {};
    branchPr.mockReturnValue(new Promise((done) => (arrive = done)));
    const answers: unknown[] = [];
    const done = suggester.suggest(ID, false, (message) => answers.push(message));
    await vi.advanceTimersByTimeAsync(1600);
    expect(answers).toEqual(ready('post it'));
    arrive(pr({ mergeable: 'CONFLICTING' }));
    await done;
    expect(answers).toEqual([...ready('post it'), ...ready('fix the merge conflicts', 'post it')]);
    vi.useRealTimers();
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
    newest = { key: 'have a look', at: Date.now() - 60_000 };
    expect(await ask(true)).toEqual(working());
    newest = { key: 'have a look', at: Date.now() - 200_000 };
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
