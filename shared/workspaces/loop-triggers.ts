// Used by the extension bundle — keep this free of Node imports.
import type { ReviewRequest } from '../protocol/pull-requests';
import type { Loop } from './loops';

/** What on GitHub starts a loop: your review asked for, a new PR in a watched repo, or your own PR's checks failing. */
export const TRIGGER_EVENTS = ['review-requested', 'new-pr', 'ci-failed'] as const;
export type TriggerEvent = (typeof TRIGGER_EVENTS)[number];

/** One of a loop's triggers: an event, and the repos (`owner/name`) it is watched in. */
export interface LoopTrigger {
  event: TriggerEvent;
  repos: string[];
}

export const MAX_TRIGGER_REPOS = 20;
// Plain `owner/name`, as the config's repo names are.
const REPO_NAME = /^[\w.-]+\/[\w.-]+$/;

export const isRepoName = (repo: string): boolean => REPO_NAME.test(repo);

/** A loop's `on`: undefined when there is none, null when it is there but cannot be read (the loop is then left out). */
export function parseTriggers(raw: unknown): LoopTrigger[] | null | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > TRIGGER_EVENTS.length) return null;
  const result: LoopTrigger[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) return null;
    const { event, repos } = entry as { event?: unknown; repos?: unknown };
    if (!TRIGGER_EVENTS.includes(event as TriggerEvent) || result.some((trigger) => trigger.event === event)) return null;
    if (!Array.isArray(repos) || repos.length === 0 || repos.length > MAX_TRIGGER_REPOS) return null;
    const names = repos.map((repo) => (typeof repo === 'string' ? repo.trim() : ''));
    if (!names.every(isRepoName)) return null;
    result.push({ event: event as TriggerEvent, repos: names });
  }
  return result;
}

/** A run a trigger asks for: the loop, the event, the PR, and the id it fires once for. */
export interface DueRun {
  loop: string;
  event: TriggerEvent;
  pr: string;
  id: string;
}

/** Whether `review` is what `event` fires for, judged by which searches found it. */
function matches(event: TriggerEvent, review: ReviewRequest): boolean {
  if (event === 'review-requested') return review.found.includes('requested') && !review.isDraft;
  if (event === 'new-pr') return review.found.includes('watched') && !review.found.includes('own') && !review.isDraft;
  // A head not yet known has no id to fire once for; a later poll that knows it will.
  return review.found.includes('own') && review.ci === 'failing' && review.head !== '';
}

/**
 * Every run the loops' triggers ask for now, before what has already fired is taken out. A loop turned off, or one with
 * a workspace of its own (which cannot take a PR), asks for none; a repo with no folder to start in is left out.
 */
export function dueRuns(loops: readonly Loop[], reviews: readonly ReviewRequest[], hasFolder: (repo: string) => boolean): DueRun[] {
  const due: DueRun[] = [];
  for (const loop of loops) {
    if (loop.enabled === false || loop.workspace || !loop.on) continue;
    for (const { event, repos } of loop.on) {
      const watched = new Set(repos.map((repo) => repo.toLowerCase()));
      for (const review of reviews) {
        if (!watched.has(review.repo.toLowerCase()) || !hasFolder(review.repo) || !matches(event, review)) continue;
        due.push({ loop: loop.name, event, pr: review.url, id: event === 'ci-failed' ? `${review.url}@${review.head}` : review.url });
      }
    }
  }
  return due;
}

const EVENT_LABELS: Record<TriggerEvent, string> = {
  'review-requested': 'review requests',
  'new-pr': 'new PRs',
  'ci-failed': 'failing checks on your PRs',
};

/** What starts a loop, in a line for its card and `cw loops`; null for a loop with no triggers. */
export function describeTriggers(loop: Pick<Loop, 'on'>): string | null {
  if (!loop.on?.length) return null;
  return `Starts for ${loop.on.map(({ event, repos }) => `${EVENT_LABELS[event]} in ${repos.join(', ')}`).join('; ')}`;
}
