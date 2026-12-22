import type { ReviewRequest, ReviewsState } from '../protocol/pull-requests';

/** What about a pull request is worth a notification: your review was asked for, or checks failed on yours, or yours can merge. */
export type ReviewNotice = 'review' | 'checks' | 'mergeable';

export interface ReviewEvent {
  kind: ReviewNotice;
  item: ReviewRequest;
}

/** What was last known of each pull request, by url. */
export type SeenReviews = ReadonlyMap<string, Pick<ReviewRequest, 'found' | 'ci' | 'merge' | 'head'>>;

/**
 * What changed in the review list since `seen`, and what is known now. With nothing seen yet (null), or a list that has
 * not been fetched, there are no events: the first list is only what later ones are compared with. A lookup that failed
 * leaves a pull request's checks and merge state unknown, so the last known ones stand, and the same news is not told twice.
 */
export function reviewEvents(seen: SeenReviews | null, reviews: ReviewsState): { events: ReviewEvent[]; seen: SeenReviews | null } {
  if (reviews.fetchedAt === null) return { events: [], seen };
  const events: ReviewEvent[] = [];
  const next = new Map<string, Pick<ReviewRequest, 'found' | 'ci' | 'merge' | 'head'>>();
  for (const item of reviews.items) {
    const before = seen?.get(item.url);
    const unread = item.merge === 'unknown';
    const now = {
      found: item.found,
      ci: item.ci ?? (unread ? (before?.ci ?? null) : null),
      merge: unread ? (before?.merge ?? item.merge) : item.merge,
      head: item.head || (before?.head ?? ''),
    };
    next.set(item.url, now);
    if (!seen) continue;
    if (item.found.includes('requested') && !before?.found.includes('requested')) events.push({ kind: 'review', item });
    if (!item.found.includes('own')) continue;
    // A push that fails again is news, even when the poll never saw it running.
    if (now.ci === 'failing' && (before?.ci !== 'failing' || before.head !== now.head)) events.push({ kind: 'checks', item });
    if (now.merge === 'ready' && before?.merge !== 'ready') events.push({ kind: 'mergeable', item });
  }
  return { events, seen: next };
}
