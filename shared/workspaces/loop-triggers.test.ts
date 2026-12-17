import { describe, expect, it } from 'vitest';
import type { ReviewRequest } from '../protocol/pull-requests';
import { describeTriggers, dueRuns, parseTriggers } from './loop-triggers';
import type { Loop } from './loops';

const APP = 'acme/app';
const url = (repo: string, n: number) => `https://github.com/${repo}/pull/${n}`;

const pr = (n: number, over: Partial<ReviewRequest> = {}): ReviewRequest => ({
  repo: APP,
  number: n,
  title: `PROJ-${n} - change`,
  url: url(over.repo ?? APP, n),
  author: 'drew',
  isDraft: false,
  updatedAt: '2026-12-17T00:00:00Z',
  ticket: `PROJ-${n}`,
  branch: 'feature/x',
  merge: 'review',
  mergeReason: null,
  myReview: 'none',
  ci: null,
  found: ['requested'],
  head: 'abc123',
  ...over,
});

const loop = (on: Loop['on'], over: Partial<Loop> = {}): Loop => ({ name: 'PR review', steps: [{ prompt: '/code-review PR-URL', gate: false }], on, ...over });
const folders =
  (...repos: string[]) =>
  (repo: string) =>
    repos.includes(repo);

describe('parseTriggers', () => {
  it('reads a list of events, each with the repos it watches', () => {
    expect(
      parseTriggers([
        { event: 'review-requested', repos: ['acme/app', ' acme/web '] },
        { event: 'ci-failed', repos: ['acme/app'] },
      ]),
    ).toEqual([
      { event: 'review-requested', repos: ['acme/app', 'acme/web'] },
      { event: 'ci-failed', repos: ['acme/app'] },
    ]);
  });

  it('is undefined when there is none, and null when what is there cannot be read', () => {
    expect(parseTriggers(undefined)).toBeUndefined();
    for (const bad of [
      'review-requested',
      [],
      [{ event: 'pushed', repos: ['acme/app'] }],
      [{ event: 'new-pr', repos: [] }],
      [{ event: 'new-pr', repos: ['acme app'] }],
      [{ event: 'new-pr', repos: ['acme/app;rm'] }],
      [{ event: 'new-pr' }],
      [
        { event: 'new-pr', repos: ['acme/app'] },
        { event: 'new-pr', repos: ['acme/web'] },
      ],
    ])
      expect(parseTriggers(bad)).toBeNull();
  });
});

describe('dueRuns', () => {
  it('starts a review loop for each PR that asks for your review, leaving drafts out', () => {
    const due = dueRuns([loop([{ event: 'review-requested', repos: [APP] }])], [pr(1), pr(2, { isDraft: true }), pr(3, { found: ['watched'] })], folders(APP));
    expect(due).toEqual([{ loop: 'PR review', event: 'review-requested', pr: url(APP, 1), id: url(APP, 1) }]);
  });

  it('starts for a new PR in a watched repo, but not a draft or one of your own', () => {
    const due = dueRuns(
      [loop([{ event: 'new-pr', repos: [APP] }])],
      [pr(1, { found: ['watched'] }), pr(2, { found: ['watched'], isDraft: true }), pr(3, { found: ['watched', 'own'] }), pr(4)],
      folders(APP),
    );
    expect(due.map((run) => run.pr)).toEqual([url(APP, 1)]);
  });

  it('starts a fix loop for your own PR whose checks fail, once per head commit, drafts included', () => {
    const due = dueRuns(
      [loop([{ event: 'ci-failed', repos: [APP] }], { name: 'Fix CI' })],
      [
        pr(1, { found: ['own'], ci: 'failing', head: 'aaa' }),
        pr(2, { found: ['own'], ci: 'failing', head: 'bbb', isDraft: true }),
        pr(3, { found: ['own'], ci: 'passing' }),
        pr(4, { found: ['own'], ci: null }),
        // The head is not known until the merge lookup answers; it waits for one that has.
        pr(5, { found: ['own'], ci: 'failing', head: '' }),
        pr(6, { ci: 'failing' }),
      ],
      folders(APP),
    );
    expect(due).toEqual([
      { loop: 'Fix CI', event: 'ci-failed', pr: url(APP, 1), id: `${url(APP, 1)}@aaa` },
      { loop: 'Fix CI', event: 'ci-failed', pr: url(APP, 2), id: `${url(APP, 2)}@bbb` },
    ]);
  });

  it('only watches the repos it lists, in any case, and only those with a folder to start in', () => {
    const web = 'acme/web';
    const due = dueRuns(
      [loop([{ event: 'review-requested', repos: ['Acme/App', web] }])],
      [pr(1), pr(2, { repo: web }), pr(3, { repo: 'acme/other' })],
      folders(APP),
    );
    expect(due.map((run) => run.pr)).toEqual([url(APP, 1)]);
  });

  it('leaves out a loop that is turned off or runs in a workspace of its own', () => {
    const on = [{ event: 'review-requested' as const, repos: [APP] }];
    expect(dueRuns([loop(on, { enabled: false }), loop(on, { name: 'Pinned', workspace: 'Reviews' })], [pr(1)], folders(APP))).toEqual([]);
  });
});

describe('describeTriggers', () => {
  it('says what starts a loop, in a line for its card', () => {
    expect(
      describeTriggers({
        on: [
          { event: 'review-requested', repos: ['acme/app'] },
          { event: 'new-pr', repos: ['acme/app', 'acme/web'] },
          { event: 'ci-failed', repos: ['acme/app'] },
        ],
      }),
    ).toBe('Starts for review requests in acme/app; new PRs in acme/app, acme/web; failing checks on your PRs in acme/app');
    expect(describeTriggers({})).toBeNull();
  });
});
