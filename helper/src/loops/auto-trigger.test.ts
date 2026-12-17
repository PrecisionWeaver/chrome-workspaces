import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ReviewRequest, ReviewsState } from '../../../shared/protocol/pull-requests';
import type { Loop } from '../../../shared/workspaces/loops';
import { SeenStore } from '../store/seen-store';
import { AutoTrigger, triggerKey } from './auto-trigger';
import type { TriggerOutcome } from './scheduler';

const APP = 'acme/app';
const url = (n: number) => `https://github.com/${APP}/pull/${n}`;
const pr = (n: number, over: Partial<ReviewRequest> = {}): ReviewRequest => ({
  repo: APP,
  number: n,
  title: `PROJ-${n} - change`,
  url: url(n),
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
const REVIEW: Loop = { name: 'PR review', steps: [{ prompt: '/code-review PR-URL', gate: false }], on: [{ event: 'review-requested', repos: [APP] }] };

function world(seenFile = join(mkdtempSync(join(tmpdir(), 'cw-auto-')), 'seen.json')) {
  const w = {
    seenFile,
    loops: [REVIEW] as Loop[],
    items: [] as ReviewRequest[],
    fetches: 0,
    error: null as string | null,
    workspaces: new Set<string>(),
    triggered: [] as string[],
    outcome: (): TriggerOutcome => ({ outcome: 'started', workspace: { id: 'ws-1', name: 'app#1' }, created: true }),
    logs: [] as string[],
    held: null as string | null,
    /** A successful poll that found these PRs. */
    poll(...items: ReviewRequest[]) {
      w.items = items;
      w.fetches++;
      w.auto.check();
    },
    auto: undefined as unknown as AutoTrigger,
  };
  const state = (): ReviewsState => ({
    items: w.items,
    error: w.error,
    fetchedAt: w.fetches ? new Date(Date.UTC(2026, 11, 17, 0, w.fetches)).toISOString() : null,
    refreshing: false,
  });
  w.auto = new AutoTrigger({
    loops: () => w.loops,
    reviews: state,
    hasFolder: (repo) => repo === APP,
    hasWorkspace: (prUrl) => w.workspaces.has(prUrl),
    seen: new SeenStore(seenFile),
    trigger: (loop, prUrl) => {
      w.triggered.push(`${loop} ${prUrl}`);
      return w.outcome();
    },
    log: (line) => void w.logs.push(line),
    held: () => w.held,
    // Noon, so the PRs these tests make (updated at midnight) are well past a new trigger's look back.
    now: () => Date.parse('2026-12-17T12:00:00Z'),
  });
  return w;
}

describe('AutoTrigger', () => {
  it('starts what changed in the hour before a trigger was added, as well as what comes after, but not older requests', () => {
    const w = world();
    // A review asked for twenty minutes before the trigger's first look, and one asked for yesterday.
    w.poll(pr(1, { updatedAt: '2026-12-17T11:40:00Z' }), pr(2));
    expect(w.triggered).toEqual([`PR review ${url(1)}`]);
    w.poll(pr(1, { updatedAt: '2026-12-17T11:40:00Z' }), pr(2));
    expect(w.triggered).toHaveLength(1);
  });

  it('does nothing while runs are held for plan usage, then fires on the first poll after usage drops', () => {
    const w = world();
    w.poll(pr(1));
    w.held = 'Automatic runs are held: session usage is at 92%, at or above your 80% limit.';
    w.poll(pr(1), pr(2));
    w.poll(pr(1), pr(2), pr(3));
    expect(w.triggered).toEqual([]);
    // Said once while it lasts, not on every poll.
    expect(w.logs).toEqual([`loop triggers wait: ${w.held}`]);
    w.held = null;
    // The same fetch, looked at again once usage is down, is not passed over.
    w.auto.check();
    expect(w.triggered).toEqual([`PR review ${url(2)}`, `PR review ${url(3)}`]);
  });

  it('records what is open on a new trigger only once usage allows, so a held first look starts nothing later', () => {
    const w = world();
    w.held = 'Automatic runs are held: weekly usage is at 90%, at or above your 80% limit.';
    w.poll(pr(1));
    w.held = null;
    w.poll(pr(1), pr(2));
    expect(w.triggered).toEqual([]);
    w.poll(pr(1), pr(2), pr(3));
    expect(w.triggered).toEqual([`PR review ${url(3)}`]);
  });

  it('starts nothing for what is already open when a trigger is new, then starts each PR that comes after, once', () => {
    const w = world();
    w.poll(pr(1), pr(2));
    expect(w.triggered).toEqual([]);
    w.poll(pr(1), pr(2), pr(3));
    expect(w.triggered).toEqual([`PR review ${url(3)}`]);
    w.poll(pr(1), pr(2), pr(3));
    expect(w.triggered).toHaveLength(1);
    expect(w.logs.at(-1)).toContain('PR review');
  });

  it('starts what came while the helper was stopped, and nothing twice, after a restart', () => {
    const first = world();
    first.poll(pr(1));
    const second = world(first.seenFile);
    second.poll(pr(1), pr(2));
    expect(second.triggered).toEqual([`PR review ${url(2)}`]);
  });

  it('still starts a key from a first look that found nothing, so the first PR after it starts', () => {
    const w = world();
    w.poll();
    w.poll(pr(1));
    expect(w.triggered).toEqual([`PR review ${url(1)}`]);
  });

  it('acts only once per successful fetch, so a redraw or a failed poll starts nothing', () => {
    const w = world();
    w.poll();
    w.items = [pr(1)];
    // The same fetch reported again (the poller notifies as a fetch starts, too).
    w.auto.check();
    expect(w.triggered).toEqual([]);
    w.poll(pr(1));
    expect(w.triggered).toHaveLength(1);
  });

  it('skips a PR that already has a workspace, but counts it as handled', () => {
    const w = world();
    w.poll();
    w.workspaces.add(url(1));
    w.poll(pr(1));
    expect(w.triggered).toEqual([]);
    w.workspaces.clear();
    w.poll(pr(1));
    expect(w.triggered).toEqual([]);
    expect(w.logs.some((line) => line.includes('already has a workspace'))).toBe(true);
  });

  it('logs a trigger that fails or is skipped, and does not try it again every poll', () => {
    const w = world();
    w.poll();
    w.outcome = () => {
      throw new Error('acme/app has no folder in repoDirs');
    };
    w.poll(pr(1));
    w.poll(pr(1));
    expect(w.triggered).toHaveLength(1);
    expect(w.logs.some((line) => line.includes('no folder in repoDirs'))).toBe(true);
    w.outcome = () => ({ outcome: 'skipped', reason: '"PR review" is turned off.' });
    w.poll(pr(1), pr(2));
    expect(w.logs.some((line) => line.includes('turned off'))).toBe(true);
  });

  it('keeps marking what a turned-off loop would have started, so turning it on again does not start a backlog', () => {
    const w = world();
    w.poll();
    w.loops = [{ ...REVIEW, enabled: false }];
    w.poll(pr(1));
    w.loops = [REVIEW];
    w.poll(pr(1), pr(2));
    expect(w.triggered).toEqual([`PR review ${url(2)}`]);
  });

  it('keys each loop and event apart, in a form the seen store keeps across a restart', () => {
    const key = triggerKey('PR review', 'review-requested');
    expect(key).toMatch(/^[\w.-]{1,40}$/);
    expect(triggerKey('pr REVIEW', 'review-requested')).toBe(key);
    expect(triggerKey('PR review', 'new-pr')).not.toBe(key);
    expect(triggerKey('Fix CI', 'review-requested')).not.toBe(key);
  });
});
