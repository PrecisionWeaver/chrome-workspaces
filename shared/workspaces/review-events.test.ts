import { describe, expect, it } from 'vitest';
import type { ReviewRequest, ReviewsState } from '../protocol/pull-requests';
import { reviewEvents, type SeenReviews } from './review-events';

const pr = (change: Partial<ReviewRequest> = {}): ReviewRequest => ({
  repo: 'acme/app',
  number: 42,
  title: 'Round the total',
  url: 'https://github.com/acme/app/pull/42',
  author: 'octocat',
  isDraft: false,
  updatedAt: '2026-01-01T00:00:00Z',
  ticket: null,
  branch: 'round',
  merge: 'review',
  mergeReason: null,
  myReview: 'none',
  ci: 'pending',
  found: ['own'],
  head: 'abc',
  ...change,
});
const list = (...items: ReviewRequest[]): ReviewsState => ({ items, error: null, fetchedAt: '2026-01-01T00:00:00Z', refreshing: false });

/** The kinds of event each list brings, in turn, after the first. */
function told(...lists: ReviewsState[]): string[][] {
  let seen: SeenReviews | null = null;
  return lists
    .map((reviews) => {
      const result = reviewEvents(seen, reviews);
      seen = result.seen;
      return result.events.map(({ kind }) => kind);
    })
    .slice(1);
}

describe('reviewEvents', () => {
  it('takes the first fetched list as what to compare with, not one from before a fetch', () => {
    const asked = pr({ found: ['requested'] });
    expect(reviewEvents(null, { ...list(), fetchedAt: null })).toEqual({ events: [], seen: null });
    expect(reviewEvents(null, list(asked)).events).toEqual([]);
    // A helper that restarted has an empty list until its first fetch, which must not make everything new.
    expect(told(list(asked), { ...list(), fetchedAt: null }, list(asked))).toEqual([[], []]);
  });

  it('tells of a review newly asked of you, and again once you are asked again', () => {
    const asked = pr({ found: ['requested'] });
    expect(told(list(), list(asked), list(asked), list(pr({ found: [] })), list(asked))).toEqual([['review'], [], [], ['review']]);
  });

  it('tells of checks that fail on your own pull request, once for each push', () => {
    const failing = pr({ ci: 'failing' });
    expect(told(list(pr()), list(failing), list(failing), list(pr({ ci: 'failing', head: 'def' })))).toEqual([['checks'], [], ['checks']]);
    expect(told(list(pr({ found: ['watched'] })), list(pr({ found: ['watched'], ci: 'failing' })))).toEqual([[]]);
  });

  it('tells of your own pull request that can now merge', () => {
    const ready = pr({ merge: 'ready', ci: 'passing' });
    expect(told(list(pr()), list(ready), list(ready), list(pr()), list(ready))).toEqual([['mergeable'], [], [], ['mergeable']]);
    expect(told(list(pr({ found: ['requested'] })), list(pr({ found: ['requested'], merge: 'ready' })))).toEqual([[]]);
  });

  it('does not tell the same news twice around a lookup that failed', () => {
    const failing = pr({ ci: 'failing', merge: 'blocked' });
    const ready = pr({ merge: 'ready', ci: 'passing' });
    const unread = pr({ merge: 'unknown', ci: null, head: '' });
    expect(told(list(failing), list(unread), list(failing))).toEqual([[], []]);
    expect(told(list(ready), list(unread), list(ready))).toEqual([[], []]);
    // GitHub can know the checks before it knows whether the branch merges.
    expect(told(list(pr()), list(pr({ merge: 'unknown', ci: 'failing' })))).toEqual([['checks']]);
  });
});
