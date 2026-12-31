import type { PrDetails } from '../protocol/pull-requests';

/** The quick replies that go by how things stand, rather than by what was said: the branch's pull request, and how long claude has been at it. Pure logic. */

export type Situation = 'conflicts' | 'failing' | 'ready' | 'merged' | 'checkIn';

/** How a branch's pull request stands, as far as there is something to say of it. */
export interface PrStanding {
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  isDraft: boolean;
  conflicting: boolean;
  /** ISO 8601; null until it is merged. */
  mergedAt: string | null;
  checks: Pick<PrDetails['checks'], 'passed' | 'failed' | 'pending'>;
  author: string | null;
}

/** The turn a conversation is on, or was last. */
export interface LastTurn {
  /** What was asked, by `replyKey`. */
  key: string;
  /** Epoch ms. */
  startedAt: number;
  /** Null while claude is at it, or when it was stopped. */
  endedAt: number | null;
}

/** What each is said with: `said` finds the person's own way of putting it among their replies (by `replyKey`), and `plain` is for one who has none. */
export const SITUATIONS: Readonly<Record<Situation, { said: RegExp; plain: string }>> = {
  conflicts: { said: /^((we have|there are|there is|fix|resolve) )?((a|the|some) )?merge conflicts?$/, plain: 'fix the merge conflicts' },
  failing: {
    said: /^((we have|there are|fix) )?((a|the|some) )?(failing|failed) (checks?|tests?|builds?|ci)$/,
    plain: 'fix the failing checks',
  },
  ready: { said: /^(mark|put|set) (it|this|the pr) (as |in )?ready( state| for review)?$/, plain: 'mark it ready' },
  merged: { said: /^(ok )?(i )?merged( it)?$/, plain: 'merged' },
  checkIn: { said: /^how('?s| is) it going\??$/, plain: "how's it going?" },
};

/** How long claude works on a prompt before asking after it is suggested. */
const CHECK_IN_MS = 3 * 60_000;

/**
 * What is worth saying of a pull request, most pressing first. What the last turn was asked is not suggested again, and
 * a merge is news only when it came after that turn: one before its end claude made, or has been told of.
 */
export function prSituations(pr: PrStanding, turn: LastTurn): Situation[] {
  if (pr.state === 'MERGED') return pr.mergedAt !== null && turn.endedAt !== null && Date.parse(pr.mergedAt) > turn.endedAt ? ['merged'] : [];
  if (pr.state === 'CLOSED') return [];
  const { passed, failed, pending } = pr.checks;
  const found: Situation[] = [];
  if (pr.conflicting) found.push('conflicts');
  if (failed > 0) found.push('failing');
  // With none passed, the checks of a push just made have not started.
  if (pr.isDraft && !pr.conflicting && failed === 0 && pending === 0 && passed > 0) found.push('ready');
  return found.filter((situation) => !SITUATIONS[situation].said.test(turn.key));
}

/** Whether claude has been at a turn long enough to ask how it is going. */
export const isLongTurn = (turn: LastTurn, now: number): boolean => turn.endedAt === null && now - turn.startedAt >= CHECK_IN_MS;
