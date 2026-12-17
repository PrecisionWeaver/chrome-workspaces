import type { CiState, MergeState, MyReview, ReviewRequest, ReviewSource } from '../../../shared/protocol/pull-requests';

const BLOCKED_REASONS: Record<string, string> = {
  BLOCKED: 'Blocked',
  BEHIND: 'Behind',
  DIRTY: 'Conflicts',
  UNSTABLE: 'Checks failing',
};

type Standing = Pick<ReviewRequest, 'merge' | 'mergeReason'>;

function standing(mergeStateStatus: string, reviewDecision: string | null): Standing {
  if (mergeStateStatus === 'CLEAN' || mergeStateStatus === 'HAS_HOOKS') return { merge: 'ready', mergeReason: null };
  if (mergeStateStatus === 'DRAFT') return { merge: 'draft', mergeReason: null };
  // Branch protection blocks a PR nobody has reviewed yet, which is waiting on a review rather than broken.
  if (mergeStateStatus === 'BLOCKED' && reviewDecision === 'REVIEW_REQUIRED') return { merge: 'review', mergeReason: null };
  if (mergeStateStatus === 'BLOCKED' && reviewDecision === 'CHANGES_REQUESTED') return { merge: 'blocked', mergeReason: 'Changes requested' };
  if (mergeStateStatus in BLOCKED_REASONS) return { merge: 'blocked', mergeReason: BLOCKED_REASONS[mergeStateStatus] };
  return { merge: 'unknown', mergeReason: null };
}

export type Lookup = Standing & Pick<ReviewRequest, 'branch' | 'myReview' | 'ci' | 'head'>;

interface PullRequestNode {
  url: string;
  headRefName?: string;
  mergeStateStatus: string;
  reviewDecision: string | null;
  headRefOid?: string;
  latestReviews?: { nodes?: { author?: { login: string } | null; state: string; commit?: { oid: string } | null }[] } | null;
  /** A team asked for review has a name and no login. */
  reviewRequests?: { nodes?: { requestedReviewer?: { login?: string } | null }[] } | null;
  commits?: { nodes?: { commit?: { statusCheckRollup?: { state: string } | null } | null }[] } | null;
}

const CI_STATES: Record<string, CiState> = { SUCCESS: 'passing', FAILURE: 'failing', ERROR: 'failing', PENDING: 'pending', EXPECTED: 'pending' };

/** A state GitHub adds later reads as pending: "cannot say" must never look like "fine". */
function ciOf(pr: PullRequestNode): CiState | null {
  const state = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state;
  return state === undefined ? null : (CI_STATES[state] ?? 'pending');
}

const sameLogin = (login: string | undefined, viewer: string | undefined): boolean =>
  viewer !== undefined && login !== undefined && login.toLowerCase() === viewer.toLowerCase();

/**
 * Where your review stands; see `MyReview`. A pending review is your own unsent draft, so it counts as none. An approval stays
 * an approval after a push, since a push does not undo it unless GitHub dismisses it. A missing commit on either side is no push.
 */
function myReview(pr: PullRequestNode, viewer: string | undefined): MyReview {
  const mine = pr.latestReviews?.nodes?.find((review) => sameLogin(review.author?.login, viewer));
  if (!mine || mine.state === 'PENDING') return 'none';
  const reviewed = mine.commit?.oid ?? '';
  const pushed = reviewed !== '' && !!pr.headRefOid && reviewed !== pr.headRefOid;
  const askedAgain = pr.reviewRequests?.nodes?.some((request) => sameLogin(request.requestedReviewer?.login, viewer)) ?? false;
  if (askedAgain || mine.state === 'DISMISSED' || (mine.state === 'CHANGES_REQUESTED' && pushed)) return 'rereview';
  if (mine.state === 'COMMENTED') return pushed ? 'new-commits' : 'commented';
  if (mine.state === 'CHANGES_REQUESTED') return 'changes-requested';
  return mine.state === 'APPROVED' ? 'approved' : 'none';
}

/** Reads the response of `mergeStatusQuery`; PRs missing from it, e.g. in a repo the token cannot see, stay unknown. */
export function parseMergeStatuses(json: string): Map<string, Lookup> {
  const parsed = JSON.parse(json) as {
    data?: ({ viewer?: { login: string } } & Record<string, { pullRequest?: PullRequestNode | null } | { login: string } | null | undefined>) | null;
  };
  const viewer = parsed.data?.viewer?.login;
  const result = new Map<string, Lookup>();
  for (const lookup of Object.values(parsed.data ?? {})) {
    const pr = (lookup as { pullRequest?: PullRequestNode | null } | null)?.pullRequest;
    if (!pr) continue;
    result.set(pr.url, {
      ...standing(pr.mergeStateStatus, pr.reviewDecision),
      branch: pr.headRefName ?? '',
      myReview: myReview(pr, viewer),
      ci: ciOf(pr),
      head: pr.headRefOid ?? '',
    });
  }
  return result;
}

const TICKET = /[A-Z][A-Z0-9]*-\d+/;

interface GhPullRequest {
  number: number;
  title: string;
  url: string;
  repository: { nameWithOwner: string };
  author: { login: string };
  isDraft: boolean;
  updatedAt: string;
}

/** A bracketed key in a PR title names its parent, so a key outside brackets wins. */
export function ticketFromTitle(title: string): string | null {
  return (title.replace(/\[[^\]]*\]/g, ' ').match(TICKET) ?? title.match(TICKET))?.[0] ?? null;
}

/**
 * Merges one or more gh search results; a PR found by more than one search appears once. `sources` names what each
 * result is, in the same order, and a PR carries every source that found it; a result past their end names none.
 */
export function parseReviewRequests(jsons: readonly string[], sources: readonly ReviewSource[] = []): ReviewRequest[] {
  const byUrl = new Map<string, GhPullRequest>();
  const found = new Map<string, ReviewSource[]>();
  jsons.forEach((json, index) => {
    const raw = JSON.parse(json) as unknown;
    if (!Array.isArray(raw)) throw new Error(`unexpected gh output: ${json.slice(0, 200)}`);
    const source = sources[index];
    for (const pr of raw as GhPullRequest[]) {
      byUrl.set(pr.url, pr);
      const known = found.get(pr.url) ?? [];
      if (source && !known.includes(source)) known.push(source);
      found.set(pr.url, known);
    }
  });
  return [...byUrl.values()]
    .map((pr) => ({
      repo: pr.repository.nameWithOwner,
      number: pr.number,
      title: pr.title,
      url: pr.url,
      author: pr.author.login,
      isDraft: pr.isDraft,
      updatedAt: pr.updatedAt,
      ticket: ticketFromTitle(pr.title),
      branch: '',
      merge: (pr.isDraft ? 'draft' : 'unknown') as MergeState,
      mergeReason: null,
      myReview: 'none' as MyReview,
      ci: null,
      found: found.get(pr.url) ?? [],
      head: '',
    }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
