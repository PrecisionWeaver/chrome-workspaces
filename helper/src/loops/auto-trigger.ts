import { createHash } from 'node:crypto';
import { errorMessage } from '../../../shared/protocol/errors';
import type { ReviewsState } from '../../../shared/protocol/pull-requests';
import { type DueRun, dueRuns, type TriggerEvent } from '../../../shared/workspaces/loop-triggers';
import type { Loop } from '../../../shared/workspaces/loops';
import type { SeenStore } from '../store/seen-store';
import type { TriggerOutcome } from './scheduler';

/** What a run started by a trigger is logged as, beside `panel` and `schedule`. */
export const BY_PULL_REQUEST = 'pull request';

export interface AutoTriggerOptions {
  loops: () => Loop[];
  reviews: () => ReviewsState;
  /** Whether a repo has a folder in `repoDirs` for its runs to start in. */
  hasFolder: (repo: string) => boolean;
  /** Whether a workspace for this PR is already in the list. */
  hasWorkspace: (pr: string) => boolean;
  seen: Pick<SeenStore, 'has' | 'mark'>;
  /** Starts the loop for the PR, as `cw trigger --pr` does. */
  trigger: (loop: string, pr: string) => TriggerOutcome;
  log: (line: string) => void;
  /** Why automatic runs are held for plan usage, or null. */
  held?: () => string | null;
  now?: () => number;
}

/** How far back a trigger's first look starts runs: a review asked for just before the trigger was added still gets one. */
export const FIRST_LOOK_BACK_MS = 60 * 60_000;

/**
 * Where a loop's event keeps what it has fired for, in `seen.json`. The store keeps only short plain keys, so the loop's
 * name (any case) is hashed; renaming a loop starts a new key, which looks once before it fires.
 */
export function triggerKey(loop: string, event: TriggerEvent): string {
  return `on.${event}.${createHash('sha256').update(loop.trim().toLowerCase()).digest('hex').slice(0, 12)}`;
}

const describe = (outcome: TriggerOutcome): string =>
  outcome.outcome === 'started'
    ? `started in ${outcome.created ? 'a new workspace, ' : ''}${outcome.workspace.name}`
    : outcome.outcome === 'queued'
      ? `waits for a free slot (${outcome.position} in line)`
      : `skipped: ${outcome.reason}`;

/**
 * Starts loops for pull request events the review poll finds. Each loop's event fires once per PR (once per head commit
 * for failing checks); the first look at a new trigger records what is already open and starts only what changed within
 * the last hour, so adding one does not start a run for every PR there is. What a turned-off loop would have started is
 * recorded too, and not made up later.
 */
export class AutoTrigger {
  private lastFetch: string | null = null;
  private lastHeld: string | null = null;

  constructor(private readonly options: AutoTriggerOptions) {}

  /** Looks at the review list; acts once for each fetch that succeeded. */
  check(): void {
    const { fetchedAt, items } = this.options.reviews();
    if (!fetchedAt || fetchedAt === this.lastFetch) return;
    // Held, nothing is marked seen and the fetch is not used up, so the PRs fire on the first look once usage drops.
    const held = this.options.held?.() ?? null;
    if (held !== this.lastHeld && held) this.options.log(`loop triggers wait: ${held}`);
    this.lastHeld = held;
    if (held) return;
    this.lastFetch = fetchedAt;
    let loops: Loop[];
    try {
      loops = this.options.loops();
    } catch (error) {
      this.options.log(`loop triggers: could not read the loops file: ${errorMessage(error)}`);
      return;
    }
    for (const loop of loops) {
      if (loop.workspace || !loop.on) continue;
      const off = loop.enabled === false;
      // A turned-off loop is judged as if on, so what it would have started is recorded, not started.
      const due = dueRuns([off ? { ...loop, enabled: undefined } : loop], items, this.options.hasFolder);
      for (const { event } of loop.on) {
        const key = triggerKey(loop.name, event);
        const ids = due.filter((run) => run.event === event);
        const first = !this.options.seen.has(key);
        const fresh = new Set(
          this.options.seen.mark(
            key,
            ids.map((run) => run.id),
          ),
        );
        if (off) continue;
        // A first look records what is open; of that, only what changed within the look back starts, not every PR there is.
        const since = (this.options.now?.() ?? Date.now()) - FIRST_LOOK_BACK_MS;
        const recent = (run: DueRun) => Date.parse(items.find((item) => item.url === run.pr)?.updatedAt ?? '') >= since;
        for (const run of ids) if (fresh.has(run.id) && (!first || recent(run))) this.start(run);
      }
    }
  }

  private start(run: DueRun): void {
    const what = `${run.loop} for ${run.pr} (${run.event})`;
    if (this.options.hasWorkspace(run.pr)) {
      this.options.log(`loop trigger: ${what} not started: the PR already has a workspace`);
      return;
    }
    try {
      this.options.log(`loop trigger: ${what} ${describe(this.options.trigger(run.loop, run.pr))}`);
    } catch (error) {
      this.options.log(`loop trigger: ${what} not started: ${errorMessage(error)}`);
    }
  }
}
