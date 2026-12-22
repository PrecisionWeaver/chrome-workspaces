import { describe, expect, it } from 'vitest';
import type { ActivityItem, ActivityTurn } from '../sessions/activity';
import {
  isPullRequestUrl,
  wantsPullRequest,
  wantsTicket,
  delivered,
  describeRun,
  describeRunWait,
  findLoop,
  loopOutline,
  stepPlaces,
  runStep,
  isLoopRun,
  type Loop,
  type LoopRun,
  newRun,
  nextAction,
  parseLoops,
  passed,
  retried,
  turnPrompts,
  wantsCheck,
} from './loops';

const REVIEW: Loop = {
  name: 'Review PR',
  steps: [
    { prompt: '/code-review PR-URL', gate: false },
    { prompt: 'draft the review for PROJ-XXX', gate: false },
    { prompt: 'post it', gate: true },
  ],
};
const VALUES = { prUrl: 'https://github.com/acme/app/pull/7', ticket: 'PROJ-123' };
const T0 = '2026-01-01T00:00:00.000Z';
const T1 = '2026-01-01T00:01:00.000Z';

const turn = (prompt: string, startedAt: string): ActivityTurn => ({
  kind: 'turn',
  id: `${prompt}-${startedAt}`,
  prompt,
  startedAt,
  endedAt: startedAt,
  skills: [],
  agents: [],
  tools: [],
  calls: [],
  active: null,
});

describe('wantsPullRequest and isPullRequestUrl', () => {
  it('wants one when a step uses PR-URL and the loop has no workspace of its own', () => {
    const steps = [{ prompt: '/code-review PR-URL', gate: false }];
    expect(wantsPullRequest({ steps })).toBe(true);
    expect(wantsPullRequest({ steps, workspace: 'Reviews' })).toBe(false);
    expect(wantsPullRequest({ steps: [{ prompt: 'PR-URLS are fine', gate: false }] })).toBe(false);
    expect(wantsPullRequest({ steps: [{ prompt: 'check the deploy', gate: false }] })).toBe(false);
  });

  it('wants a ticket when a step uses a PROJ-XXX placeholder and the loop has no workspace of its own', () => {
    const steps = [{ prompt: '/ai-tooling:quest PROJ-XXX --autonomous', gate: true }];
    expect(wantsTicket({ steps })).toBe(true);
    expect(wantsTicket({ steps, workspace: 'Quests' })).toBe(false);
    expect(wantsTicket({ steps: [{ prompt: 'PROJ-123 is done', gate: false }] })).toBe(false);
    expect(wantsTicket({ steps: [{ prompt: 'PROJ-XXXL', gate: false }] })).toBe(false);
  });

  it('takes only a GitHub pull request link', () => {
    expect(isPullRequestUrl('https://github.com/acme/app/pull/12')).toBe(true);
    expect(isPullRequestUrl('https://github.com/acme/app/pull/12/files')).toBe(false);
    expect(isPullRequestUrl('https://example.com/acme/app/pull/12')).toBe(false);
  });
});

describe('parseLoops', () => {
  it('reads the pull request events that start a loop, and leaves out one whose triggers cannot be read or that runs in a workspace of its own', () => {
    const on = [{ event: 'review-requested', repos: ['acme/app'] }];
    expect(parseLoops([{ name: 'PR review', steps: ['/code-review PR-URL'], on }])).toEqual([
      { name: 'PR review', steps: [{ prompt: '/code-review PR-URL', gate: false }], on },
    ]);
    // Each run for a PR gets a workspace of its own, which a loop that names one could not give it.
    expect(parseLoops([{ name: 'Pinned', steps: ['go'], workspace: 'Reviews', on }])).toEqual([]);
    expect(parseLoops([{ name: 'Bad', steps: ['go'], on: [{ event: 'pushed', repos: ['acme/app'] }] }])).toEqual([]);
  });

  it('reads the inbox folder whose files start a loop, and leaves out one that cannot be read', () => {
    expect(parseLoops([{ name: 'Support', steps: ['look'], inbox: ' ~/inbox/support ' }])).toEqual([
      { name: 'Support', steps: [{ prompt: 'look', gate: false }], inbox: '~/inbox/support' },
    ]);
    expect(parseLoops([{ name: 'Blank', steps: ['look'], inbox: ' ' }])).toEqual([]);
    expect(parseLoops([{ name: 'Wrong', steps: ['look'], inbox: true }])).toEqual([]);
  });

  it('reads steps written as text or as an object, and marks only an explicit gate', () => {
    expect(parseLoops([{ name: ' Review PR ', steps: ['/code-review PR-URL', { prompt: ' draft it ' }, { prompt: 'post it', gate: true }] }])).toEqual([
      {
        name: 'Review PR',
        steps: [
          { prompt: '/code-review PR-URL', gate: false },
          { prompt: 'draft it', gate: false },
          { prompt: 'post it', gate: true },
        ],
      },
    ]);
  });

  it('leaves out a loop with no name, no steps, a step it cannot read, or a name already taken', () => {
    const loops = parseLoops([
      { name: '', steps: ['a'] },
      { name: 'No steps', steps: [] },
      { name: 'Bad step', steps: ['a', { prompt: 7 }] },
      { name: 'Blank step', steps: ['a', '  '] },
      { name: 'Long step', steps: ['x'.repeat(8001)] },
      { name: 'Kept', steps: ['a'] },
      { name: 'kept', steps: ['b'] },
      'nope',
    ]);
    expect(loops.map((loop) => loop.name)).toEqual(['Kept']);
    expect(parseLoops({ name: 'Not a list', steps: ['a'] })).toEqual([]);
  });

  it('reads when a loop starts on its own and where its run goes, and leaves out one where either cannot be read', () => {
    const loops = parseLoops([
      { name: 'Triage', steps: ['a'], schedule: { at: '09:00', days: 'weekdays' }, workspace: ' Triage ', cwd: '~/code/app' },
      { name: 'Plain', steps: ['a'] },
      { name: 'Bad schedule', steps: ['a'], schedule: { every: '1m' } },
      { name: 'Bad workspace', steps: ['a'], workspace: '' },
      { name: 'Bad folder', steps: ['a'], cwd: 7 },
      { name: 'Bad fresh', steps: ['a'], fresh: 'yes' },
      { name: 'Watch', steps: ['a'], workspace: 'Watcher', fresh: true },
      { name: 'Not fresh', steps: ['a'], fresh: false },
      { name: 'Off', steps: ['a'], enabled: false },
      { name: 'On', steps: ['a'], enabled: true },
      { name: 'Bad enabled', steps: ['a'], enabled: 'no' },
    ]);
    expect(loops).toEqual([
      { name: 'Triage', steps: [{ prompt: 'a', gate: false }], schedule: { at: ['09:00'], days: [1, 2, 3, 4, 5] }, workspace: 'Triage', cwd: '~/code/app' },
      { name: 'Plain', steps: [{ prompt: 'a', gate: false }] },
      { name: 'Watch', steps: [{ prompt: 'a', gate: false }], workspace: 'Watcher', fresh: true },
      { name: 'Not fresh', steps: [{ prompt: 'a', gate: false }] },
      { name: 'Off', steps: [{ prompt: 'a', gate: false }], enabled: false },
      { name: 'On', steps: [{ prompt: 'a', gate: false }] },
    ]);
  });

  it('finds a loop by name whatever its case', () => {
    expect(findLoop([REVIEW], ' review pr ')).toBe(REVIEW);
    expect(findLoop([REVIEW], 'Ship')).toBeUndefined();
  });
});

describe('newRun', () => {
  it('copies the steps with the pull request and ticket filled in', () => {
    expect(newRun(REVIEW, VALUES, T0, false)).toEqual({
      loop: 'Review PR',
      steps: [
        { prompt: '/code-review https://github.com/acme/app/pull/7', gate: false },
        { prompt: 'draft the review for PROJ-123', gate: false },
        { prompt: 'post it', gate: true },
      ],
      sent: 0,
      state: 'ready',
      sentAt: T0,
      startedAt: T0,
    });
  });

  it('counts the first step as sent when it is the first message of a new workspace', () => {
    expect(newRun(REVIEW, VALUES, T0, true)).toMatchObject({ sent: 1, state: 'running' });
  });
});

describe('turnPrompts', () => {
  it('keeps the turns started since, and leaves out the ones claude started itself', () => {
    const items: ActivityItem[] = [
      turn('before', '2025-12-31T23:59:00.000Z'),
      turn('/code-review', T0),
      turn('Subagent reported back', T1),
      turn('System message', T1),
      { kind: 'compaction', at: T1, trigger: 'auto' },
      turn('', T1),
    ];
    expect(turnPrompts(items, T0)).toEqual(['/code-review', '']);
  });
});

describe('nextAction', () => {
  const run = (over: Partial<LoopRun>): LoopRun => ({ ...newRun(REVIEW, VALUES, T0, false), ...over });

  it('does nothing while claude works, whatever the run is waiting for', () => {
    for (const state of ['ready', 'running', 'gate', 'paused'] as const) expect(nextAction(run({ state, sent: 1 }), false, ['x'])).toBe('none');
  });

  it('sends the next step of a run that is ready, and ends one with none left', () => {
    expect(nextAction(run({ state: 'ready' }), true, [])).toBe('deliver');
    expect(nextAction(run({ state: 'ready', sent: 3 }), true, [])).toBe('finish');
  });

  it('waits for the turn of the step just sent to have started', () => {
    expect(nextAction(run({ state: 'running', sent: 1 }), true, [])).toBe('none');
  });

  it('moves on once the turn of its own step has ended, repeated or not', () => {
    const own = '/code-review https://github.com/acme/app/pull/7';
    expect(nextAction(run({ state: 'running', sent: 1 }), true, [own])).toBe('deliver');
    expect(nextAction(run({ state: 'running', sent: 1 }), true, [own, own])).toBe('deliver');
    expect(nextAction(run({ state: 'running', sent: 1 }), true, [''])).toBe('deliver');
  });

  it('pauses when a message that is not the step was sent', () => {
    const own = '/code-review https://github.com/acme/app/pull/7';
    expect(nextAction(run({ state: 'running', sent: 1 }), true, [own, 'no, request changes'])).toBe('pause');
    expect(nextAction(run({ state: 'running', sent: 1 }), true, ['something else'])).toBe('pause');
  });

  it('stays at a gate until the person sends something, and takes what they send as the step', () => {
    expect(nextAction(run({ state: 'gate', sent: 2 }), true, [])).toBe('none');
    expect(nextAction(run({ state: 'gate', sent: 2 }), true, ['draft it, but kindly'])).toBe('deliver');
    expect(nextAction(run({ state: 'gate', sent: 3 }), true, ['post it'])).toBe('finish');
    expect(nextAction(run({ state: 'gate', sent: 2 }), true, ['post it', 'and another thing'])).toBe('pause');
  });

  it('never moves a paused run', () => {
    expect(nextAction(run({ state: 'paused', sent: 1 }), true, ['x'])).toBe('none');
  });
});

describe('delivered', () => {
  it('counts the step, and waits at a gate for one that is a gate', () => {
    const first = delivered(newRun(REVIEW, VALUES, T0, false), T1);
    expect(first).toMatchObject({ sent: 1, state: 'running', sentAt: T1 });
    expect(delivered({ ...first, sent: 2 }, T1)).toMatchObject({ sent: 3, state: 'gate' });
  });
});

describe('describeRunWait', () => {
  it('says what a gate or a paused run waits for, and nothing for a run that waits on claude', () => {
    const base = newRun(REVIEW, VALUES, T0, false);
    expect(describeRunWait({ ...base, sent: 3, state: 'gate' })).toBe(
      'Loop "Review PR" is at a gate, step 3 of 3: press Enter in the terminal to send "post it".',
    );
    expect(describeRunWait({ ...base, sent: 1, state: 'paused' })).toContain('paused after step 1 of 3');
    expect(describeRunWait({ ...base, sent: 1, state: 'paused', cutOff: true })).toContain('paused at step 1 of 3, because Claude did not finish it');
    expect(describeRunWait({ ...base, sent: 1, state: 'running' })).toBeNull();
  });
});

describe('isLoopRun', () => {
  it('accepts a run and rejects anything a file could hold in its place', () => {
    const run = newRun(REVIEW, VALUES, T0, true);
    expect(isLoopRun(run)).toBe(true);
    // A run saved before runs kept when they started.
    expect(isLoopRun({ ...run, startedAt: undefined })).toBe(true);
    for (const bad of [
      null,
      {},
      { ...run, sent: 9 },
      { ...run, state: 'done' },
      { ...run, steps: [] },
      { ...run, steps: [{ prompt: 'a' }] },
      { ...run, sentAt: 3 },
      { ...run, startedAt: 3 },
      // Running or at a gate means a step went; with none sent, the step it waits on would be steps[-1].
      { ...run, sent: 0, state: 'running' },
      { ...run, sent: 0, state: 'gate' },
    ])
      expect(isLoopRun(bad)).toBe(false);
  });
});

describe('describing a loop and a run', () => {
  it('outlines a loop by its steps and gates', () => {
    expect(loopOutline(REVIEW)).toBe('3 steps, gate at 3');
    expect(loopOutline({ steps: [{ prompt: 'a', gate: false }] })).toBe('1 step, no gate');
    expect(
      loopOutline({
        steps: [
          { prompt: 'a', gate: true },
          { prompt: 'b', gate: true },
        ],
      }),
    ).toBe('2 steps, gates at 1 and 2');
    expect(loopOutline({ ...REVIEW, schedule: { every: 120 } })).toBe('3 steps, gate at 3, every 2 hours');
  });

  it('says where a run is, and places each step', () => {
    const base = newRun(REVIEW, VALUES, T0, false);
    expect(describeRun(base)).toBe('Step 1 of 3 goes when Claude is idle');
    expect(stepPlaces(base)).toEqual(['pending', 'pending', 'pending']);
    expect(describeRun({ ...base, sent: 2, state: 'running' })).toBe('Step 2 of 3 is with Claude');
    expect(stepPlaces({ ...base, sent: 2, state: 'running' })).toEqual(['done', 'current', 'pending']);
    expect(describeRun({ ...base, sent: 3, state: 'gate' })).toBe('Step 3 of 3 is yours to send: press Enter');
    expect(describeRun({ ...base, sent: 1, state: 'paused' })).toBe('Paused after step 1 of 3: you sent a message of your own');
    const again = { ...base, sent: 1, state: 'running', sentAt: '2026-01-01T00:00:00.000Z' } as const;
    expect(describeRun({ ...again, retryAt: '2026-01-01T00:01:00.000Z' })).toMatch(/^Step 1 of 3 hit an error: goes again at \d/);
    expect(describeRun({ ...again, sentAt: '2026-01-01T00:01:01.000Z', retryAt: '2026-01-01T00:01:00.000Z' })).toBe('Step 1 of 3 is with Claude');
    expect(describeRun({ ...base, sent: 1, state: 'paused', cutOff: true })).toBe('Paused at step 1 of 3: Claude did not finish it');
    expect(stepPlaces({ ...base, sent: 1, state: 'paused' })).toEqual(['done', 'pending', 'pending']);
  });

  it('counts the step a run is on from 1, the next to go while it waits to send', () => {
    const base = newRun(REVIEW, VALUES, T0, false);
    expect(runStep(base)).toBe(1);
    expect(runStep({ ...base, sent: 1, state: 'ready' })).toBe(2);
    expect(runStep({ ...base, sent: 2, state: 'running' })).toBe(2);
    expect(runStep({ ...base, sent: 3, state: 'gate' })).toBe(3);
    expect(runStep({ ...base, sent: 1, state: 'paused' })).toBe(1);
  });
});

describe('a step that repeats until a check passes', () => {
  const FIX: Loop = {
    name: 'Fix CI',
    steps: [
      { prompt: 'fix the failing tests', gate: false, until: { command: 'npm test' }, rounds: 3 },
      { prompt: 'push it', gate: true },
    ],
  };
  const at = (n: number) => `2026-12-17T10:0${n}:00.000Z`;
  const sentFix = (): LoopRun => ({ ...newRun(FIX, { prUrl: null, ticket: null }, at(0), true), sentAt: at(0) });

  it('reads a command, a word in the reply, or both, and how many rounds it may take', () => {
    expect(
      parseLoops([
        {
          name: 'Fix CI',
          steps: [{ prompt: 'fix it', until: { command: ' npm test ', reply: ' ALL GREEN ' }, rounds: 4 }, 'push it'],
        },
      ])[0].steps,
    ).toEqual([
      { prompt: 'fix it', gate: false, until: { command: 'npm test', reply: 'ALL GREEN' }, rounds: 4 },
      { prompt: 'push it', gate: false },
    ]);
    // Rounds default to five.
    expect(parseLoops([{ name: 'A', steps: [{ prompt: 'fix it', until: { reply: 'DONE' } }] }])[0].steps[0]).toEqual({
      prompt: 'fix it',
      gate: false,
      until: { reply: 'DONE' },
      rounds: 5,
    });
    for (const bad of [
      { prompt: 'fix it', until: {} },
      { prompt: 'fix it', until: { command: '' } },
      { prompt: 'fix it', until: { reply: 3 } },
      { prompt: 'fix it', until: { command: 'npm test' }, rounds: 0 },
      { prompt: 'fix it', until: { command: 'npm test' }, rounds: 21 },
      // A gate is the person's to send; a step that repeats is sent for them.
      { prompt: 'fix it', gate: true, until: { command: 'npm test' } },
    ])
      expect(parseLoops([{ name: 'A', steps: [bad] }])).toEqual([]);
  });

  it('checks the step once its turn is over, rather than moving on', () => {
    const run = sentFix();
    expect(wantsCheck(run)).toBe(true);
    expect(wantsCheck(delivered({ ...run, state: 'ready' }, at(1)))).toBe(false);
    expect(wantsCheck({ ...newRun(REVIEW, { prUrl: null, ticket: null }, at(0), true) })).toBe(false);
  });

  it('moves on to the next step when the check passes, or finishes the run after the last one', () => {
    expect(passed(sentFix(), at(2))).toMatchObject({ state: 'ready', sent: 1, sentAt: at(2) });
    expect(passed({ ...sentFix(), sent: 2, steps: [FIX.steps[0], FIX.steps[0]] }, at(2))).toBeNull();
  });

  it('sends the step again with what failed, round by round, and stops at a gate on the last one', () => {
    const second = retried(sentFix(), 'npm test exited 1:\nFAIL src/app.test.ts', at(2));
    expect(second).toMatchObject({ state: 'running', sent: 1, round: 2, sentAt: at(2) });
    expect(second.sentPrompt).toBe('fix the failing tests\n\nThe check did not pass. npm test exited 1:\nFAIL src/app.test.ts');
    expect(describeRun(second)).toBe('Step 1 of 2 is with Claude, round 2 of 3');
    const third = retried(second, 'still failing', at(3));
    expect(third).toMatchObject({ state: 'gate', round: 3, limited: true });
    expect(describeRun(third)).toBe('Step 1 of 2 has not passed its check in 3 rounds: press Enter for one more');
    expect(describeRunWait(third)).toContain('has not passed its check in 3 rounds');
    // The next step starts its rounds afresh.
    const next = delivered({ ...third, state: 'ready' }, at(4));
    expect(next.sent).toBe(2);
    for (const key of ['round', 'sentPrompt', 'limited']) expect(next).not.toHaveProperty(key);
  });

  it('takes the retried text, not the step’s own, as the loop’s message, so a retry is not read as the person taking over', () => {
    const second = retried(sentFix(), 'npm test exited 1', at(2));
    expect(nextAction(second, true, [second.sentPrompt!.replace(/\s+/g, ' ')])).toBe('deliver');
    expect(nextAction(second, true, ['something else'])).toBe('pause');
  });

  it('shows a check under way on the strip, and keeps a saved run with one', () => {
    const checking: LoopRun = { ...sentFix(), state: 'checking' };
    expect(describeRun(checking)).toBe('Checking step 1 of 2: npm test');
    expect(stepPlaces(checking)).toEqual(['current', 'pending']);
    expect(nextAction(checking, true, ['fix the failing tests'])).toBe('none');
    expect(isLoopRun(checking)).toBe(true);
    expect(isLoopRun(retried(sentFix(), 'x', at(2)))).toBe(true);
    expect(isLoopRun({ ...sentFix(), round: 0 })).toBe(false);
  });
});
