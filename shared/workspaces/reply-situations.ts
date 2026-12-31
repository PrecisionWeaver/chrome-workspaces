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
  checkIn: { said: /^how(')?s it going$|^how is it going$/, plain: "how's it going?" },
};

/** How long claude works on a prompt before asking after it is suggested. */
const CHECK_IN_MS = 3 * 60_000;

/**
 * What is worth saying of a pull request, most pressing first. `newest` is the conversation's newest prompt: what it
 * already said is not suggested again, and a merge is news only until something is said after it.
 */
export function prSituations(pr: PrStanding, newest: { key: string; at: number }): Situation[] {
  if (pr.state === 'MERGED') return pr.mergedAt !== null && Date.parse(pr.mergedAt) > newest.at ? ['merged'] : [];
  if (pr.state === 'CLOSED') return [];
  const { passed, failed, pending } = pr.checks;
  const found: Situation[] = [];
  if (pr.conflicting) found.push('conflicts');
  if (failed > 0) found.push('failing');
  // With none passed, the checks of a push just made have not started.
  if (pr.isDraft && !pr.conflicting && failed === 0 && pending === 0 && passed > 0) found.push('ready');
  return found.filter((situation) => !SITUATIONS[situation].said.test(newest.key));
}

/** Whether claude has been at the newest prompt long enough to ask how it is going. */
export const isLongTurn = (newest: { at: number }, now: number): boolean => now - newest.at >= CHECK_IN_MS;
