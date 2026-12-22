import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { WorkspaceStatus } from '../../../shared/protocol/workspace';
import type { ActivityItem, ActivityTurn } from '../../../shared/sessions/activity';
import type { Loop } from '../../../shared/workspaces/loops';
import { waitFor } from '../../testing/wait-for';
import { LoopEngine, type LoopEngineOptions } from './engine';

const WS = 'ws-0123abcd';
const PR = 'https://github.com/acme/app/pull/7';
const REVIEW: Loop = {
  name: 'Review PR',
  steps: [
    { prompt: '/code-review PR-URL', gate: false },
    { prompt: 'draft the review', gate: false },
    { prompt: 'post it', gate: true },
  ],
};
const PASTE = (text: string) => `\x1b[200~${text}\x1b[201~`;

interface World {
  engine: LoopEngine;
  file: string;
  /** Everything written to the workspace's terminal. */
  written: string[];
  status: WorkspaceStatus;
  turns: ActivityItem[];
  workspaces: Set<string>;
  terminal: boolean;
  changes: number;
  /** Each run that ended: its workspace, when it started and how it ended. */
  ended: string[];
  clock: number;
  /** Has claude take a prompt and finish answering it. */
  answer(prompt: string): void;
  /** Lets an idle claude count as settled, and the engine act on it. */
  settle(): void;
}

const engines: LoopEngine[] = [];
afterEach(() => {
  for (const engine of engines.splice(0)) engine.close();
});

function world(
  loops: Loop[] = [REVIEW],
  file = join(mkdtempSync(join(tmpdir(), 'cw-engine-')), 'loop-runs.json'),
  extra: Partial<LoopEngineOptions> = {},
): World {
  const w: World = {
    file,
    written: [],
    status: 'idle',
    turns: [],
    workspaces: new Set([WS]),
    terminal: true,
    changes: 0,
    ended: [],
    clock: Date.parse('2026-01-01T00:00:00.000Z'),
    engine: undefined as unknown as LoopEngine,
    answer(prompt) {
      w.clock += 1000;
      const at = new Date(w.clock).toISOString();
      const turn: ActivityTurn = { kind: 'turn', id: at, prompt, startedAt: at, endedAt: at, skills: [], agents: [], tools: [], calls: [], active: null };
      w.turns.push(turn);
      w.clock += 1000;
    },
    settle() {
      // The first look notes that claude is idle; the second, once the settling time has passed, acts.
      w.engine.check();
      w.clock += 10;
      w.engine.check();
    },
  };
  w.engine = new LoopEngine({
    file,
    loops: () => loops,
    workspace: (id) => (w.workspaces.has(id) ? { pr: PR, ticket: 'PROJ-123' } : undefined),
    status: () => w.status,
    activity: () => w.turns,
    terminal: () => (w.terminal ? { write: (data) => void w.written.push(data), exited: false } : undefined),
    onChange: () => void w.changes++,
    onEnd: (id, run, outcome) => void w.ended.push(`${id} ${run.startedAt} ${outcome}`),
    settleMs: 5,
    submitDelayMs: 0,
    now: () => w.clock,
    ...extra,
  });
  engines.push(w.engine);
  return w;
}

describe('LoopEngine', () => {
  it('looks again when the settle timer fires a moment early, rather than waiting for the next session change', async () => {
    const w = world();
    w.engine.start(WS, 'review pr');
    w.engine.check();
    // Node can fire a timer a millisecond before Date.now() says its time is up.
    w.clock += 4;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(w.written).toEqual([]);
    w.clock += 10;
    await waitFor(() => w.written.length === 2, 500);
    expect(w.written).toEqual([PASTE(`/code-review ${PR}`), '\r']);
  });

  it('sends each step once the one before it has been answered, and leaves a gate for the person', async () => {
    const w = world();
    w.engine.start(WS, 'review pr');
    expect(w.written).toEqual([]);
    w.settle();
    // Pasted, then Enter on its own, since Enter inside a paste is text.
    await waitFor(() => w.written.length === 2);
    expect(w.written).toEqual([PASTE(`/code-review ${PR}`), '\r']);
    expect(w.engine.get(WS)).toMatchObject({ sent: 1, state: 'running' });

    // Idle again before claude has taken the step: the next one waits.
    w.settle();
    expect(w.written).toHaveLength(2);

    w.answer(`/code-review ${PR}`);
    w.settle();
    await waitFor(() => w.written.length === 4);
    expect(w.written.slice(2)).toEqual([PASTE('draft the review'), '\r']);

    w.answer('draft the review');
    w.settle();
    expect(w.written.slice(4)).toEqual([PASTE('post it')]);
    expect(w.engine.get(WS)).toMatchObject({ sent: 3, state: 'gate' });

    // Nothing more until the person sends it; then the run is over.
    w.settle();
    expect(w.engine.get(WS)).toMatchObject({ state: 'gate' });
    w.answer('post it');
    w.settle();
    expect(w.engine.get(WS)).toBeUndefined();
    expect(w.written).toHaveLength(5);
  });

  it('sends nothing while claude works, and waits out the settling time once it stops', () => {
    const w = world();
    w.status = 'working';
    w.engine.start(WS, 'Review PR');
    w.settle();
    expect(w.written).toEqual([]);
    w.status = 'idle';
    w.engine.check();
    // Idle for less than the settling time: a subagent's report may be about to start the next turn.
    w.engine.check();
    expect(w.written).toEqual([]);
    w.status = 'working';
    w.engine.check();
    w.status = 'idle';
    w.settle();
    expect(w.written[0]).toBe(PASTE(`/code-review ${PR}`));
  });

  it('pauses when the person sends a message of their own, and carries on when resumed', () => {
    const w = world();
    w.engine.start(WS, 'Review PR');
    w.settle();
    w.answer(`/code-review ${PR}`);
    w.answer('wait, look at the migration too');
    w.settle();
    expect(w.engine.get(WS)).toMatchObject({ sent: 1, state: 'paused' });
    const before = w.written.length;
    w.settle();
    expect(w.written).toHaveLength(before);

    expect(w.engine.resume(WS)).toBe(true);
    w.settle();
    expect(w.written[before]).toBe(PASTE('draft the review'));
    expect(w.engine.resume(WS)).toBe(false);
  });

  it('starts a new workspace on the first step, with nothing to paste for it', () => {
    const w = world();
    const planned = w.engine.prepare('Review PR', { prUrl: PR, ticket: null });
    expect(planned.prompt).toBe(`/code-review ${PR}`);
    expect(w.engine.runs()).toEqual({});
    planned.commit(WS);
    expect(w.engine.get(WS)).toMatchObject({ sent: 1, state: 'running' });
    w.settle();
    expect(w.written).toEqual([]);
    w.answer(`/code-review ${PR}`);
    w.settle();
    expect(w.written[0]).toBe(PASTE('draft the review'));
  });

  it('keeps a step for a workspace whose terminal is not running until it is', () => {
    const w = world();
    w.terminal = false;
    w.engine.start(WS, 'Review PR');
    w.settle();
    expect(w.engine.get(WS)).toMatchObject({ sent: 0, state: 'ready' });
    w.terminal = true;
    w.settle();
    expect(w.written[0]).toBe(PASTE(`/code-review ${PR}`));
  });

  it('says why a loop cannot start', () => {
    const w = world();
    expect(() => w.engine.start(WS, 'Ship')).toThrow('No loop is called "Ship".');
    expect(() => w.engine.start('ws-ffffffff', 'Review PR')).toThrow('No such workspace.');
    w.engine.start(WS, 'Review PR');
    expect(() => w.engine.start(WS, 'Review PR')).toThrow('already running the loop "Review PR"');
    expect(() => w.engine.prepare('Ship', { prUrl: null, ticket: null })).toThrow('No loop is called "Ship".');
  });

  it('stops a run, and drops the run of a workspace that was archived', () => {
    const w = world();
    w.engine.start(WS, 'Review PR');
    expect(w.engine.stop(WS)).toBe(true);
    expect(w.engine.stop(WS)).toBe(false);
    w.engine.start(WS, 'Review PR');
    w.workspaces.delete(WS);
    w.engine.check();
    expect(w.engine.runs()).toEqual({});
  });

  it('tells its listener how each run ended, and when it started', () => {
    const w = world([{ name: 'Check', steps: [{ prompt: 'check', gate: false }] }]);
    const start = new Date(w.clock).toISOString();
    w.engine.start(WS, 'Check');
    w.settle();
    w.answer('check');
    w.settle();
    w.engine.start(WS, 'Check');
    w.engine.stop(WS);
    w.engine.start(WS, 'Check');
    w.workspaces.delete(WS);
    w.engine.check();
    expect(w.ended).toHaveLength(3);
    expect(w.ended[0]).toBe(`${WS} ${start} finished`);
    expect(w.ended.slice(1).map((line) => line.split(' ')[2])).toEqual(['stopped', 'removed']);
  });

  it('tells its listener of every change, and keeps runs across a restart', () => {
    const w = world();
    w.engine.start(WS, 'Review PR');
    w.settle();
    expect(w.changes).toBe(2);
    expect(JSON.parse(readFileSync(w.file, 'utf8')).runs[WS]).toMatchObject({ loop: 'Review PR', sent: 1 });

    const again = world([REVIEW], w.file);
    expect(again.engine.get(WS)).toMatchObject({ loop: 'Review PR', sent: 1, state: 'running' });
  });

  it('starts with no runs when the file holds something else', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'cw-engine-')), 'loop-runs.json');
    writeFileSync(file, JSON.stringify({ runs: { [WS]: { loop: 'x', steps: [], sent: 0, state: 'ready', sentAt: '' }, other: 3 } }));
    expect(world([REVIEW], file).engine.runs()).toEqual({});
    writeFileSync(file, 'not json');
    expect(world([REVIEW], file).engine.runs()).toEqual({});
  });
});

describe('LoopEngine: a step that was cut off', () => {
  const NOTE = '\n\n(This was cut off before you finished. Carry on from where you got to, and do not repeat what is already done.)';
  const cut = (w: World) => Object.assign(w.turns.at(-1) as ActivityTurn, { unfinished: true });

  /** A run with claude on its first step, and the engine that reads it after a helper restart. */
  async function restarted(extra: Partial<LoopEngineOptions> = {}) {
    const before = world();
    before.engine.start(WS, 'Review PR');
    before.settle();
    await waitFor(() => before.written.length === 2);
    before.answer(`/code-review ${PR}`);
    const w = world([REVIEW], before.file, extra);
    w.turns = before.turns;
    w.clock = before.clock;
    return w;
  }

  it('sends the step again after a helper restart, then goes on to the next', async () => {
    const w = await restarted();
    cut(w);
    w.settle();
    await waitFor(() => w.written.length === 2);
    expect(w.written).toEqual([PASTE(`/code-review ${PR}${NOTE}`), '\r']);
    expect(w.engine.get(WS)).toMatchObject({ sent: 1, state: 'running' });
    w.answer(`/code-review ${PR} (This was cut off before you finished. Carry on from where you got to, and do not repeat what is already done.)`);
    w.settle();
    await waitFor(() => w.written.length === 4);
    expect(w.written[2]).toBe(PASTE('draft the review'));
  });

  it('goes straight to the next step when the one before the restart was finished', async () => {
    const w = await restarted();
    w.settle();
    expect(w.written[0]).toBe(PASTE('draft the review'));
  });

  it('pauses instead when the person stopped it, or only claude was started again, and sends it again on Resume', async () => {
    const stopped = await restarted({ stoppedByHand: () => true });
    cut(stopped);
    stopped.settle();
    expect(stopped.written).toEqual([]);
    expect(stopped.engine.get(WS)).toMatchObject({ state: 'paused', cutOff: true });

    const w = world();
    w.engine.start(WS, 'Review PR');
    w.settle();
    await waitFor(() => w.written.length === 2);
    w.answer(`/code-review ${PR}`);
    cut(w);
    w.settle();
    expect(w.engine.get(WS)).toMatchObject({ sent: 1, state: 'paused', cutOff: true });
    expect(w.engine.resume(WS)).toBe(true);
    w.settle();
    await waitFor(() => w.written.length === 4);
    expect(w.written[2]).toBe(PASTE(`/code-review ${PR}${NOTE}`));
    expect(w.engine.get(WS)?.cutOff).toBeUndefined();
  });

  it('pastes a gate again once claude has started since, and only once', () => {
    let startedAt = '2025-12-31T00:00:00.000Z';
    const w = world([{ name: 'Gated', steps: [{ prompt: 'post it', gate: true }] }], undefined, { claudeStartedAt: () => startedAt });
    w.engine.start(WS, 'Gated');
    w.settle();
    w.settle();
    expect(w.written).toEqual([PASTE('post it')]);
    w.clock += 1000;
    startedAt = new Date(w.clock).toISOString();
    w.clock += 1000;
    w.settle();
    w.settle();
    expect(w.written).toEqual([PASTE('post it'), PASTE('post it')]);
    expect(w.engine.get(WS)?.state).toBe('gate');
  });
});

describe('LoopEngine: a step an error ended', () => {
  const GO = PASTE(`/code-review ${PR}\n\n(This was cut off before you finished. Carry on from where you got to, and do not repeat what is already done.)`);
  const SENT = `/code-review ${PR} (This was cut off before you finished. Carry on from where you got to, and do not repeat what is already done.)`;

  /** A run whose first step claude has taken, and a way to end its turn on an error. */
  async function failing(kind = 'server_error') {
    const now = { error: null as string | null };
    const w = world([REVIEW], undefined, { error: () => now.error });
    w.engine.start(WS, 'Review PR');
    w.settle();
    await waitFor(() => w.written.length === 2);
    const fail = (prompt: string) => {
      w.answer(prompt);
      Object.assign(w.turns.at(-1) as ActivityTurn, { unfinished: true });
      w.status = 'needs_input';
      now.error = kind;
      w.engine.check();
    };
    const goOn = () => {
      w.status = 'working';
      now.error = null;
      w.engine.check();
    };
    fail(`/code-review ${PR}`);
    return { w, fail, goOn };
  }
  const pass = (w: World, minutes: number) => {
    w.clock += minutes * 60_000;
    w.engine.check();
  };

  it('sends the step again after a minute, then 5, then 15, and then leaves the error for the person', async () => {
    const { w, fail, goOn } = await failing();
    for (const [index, minutes] of [1, 5, 15].entries()) {
      const before = w.written.length;
      expect(w.engine.get(WS)).toMatchObject({ state: 'running', errorRetries: index + 1 });
      pass(w, minutes - 0.5);
      expect(w.written).toHaveLength(before);
      pass(w, 0.5);
      await waitFor(() => w.written.length === before + 2);
      expect(w.written.at(-2)).toBe(GO);
      // Until claude takes it, the old error is still there; it is not sent twice, nor told as a new one.
      w.engine.check();
      expect(w.written).toHaveLength(before + 2);
      expect(w.engine.get(WS)?.retryAt).toBeDefined();
      // The second failure comes before any work was seen.
      if (index !== 1) goOn();
      fail(SENT);
    }
    expect(w.engine.get(WS)).toMatchObject({ sent: 1, state: 'running', errorRetries: 3 });
    expect(w.engine.get(WS)?.retryAt).toBeUndefined();
    const { length } = w.written;
    pass(w, 60);
    expect(w.written).toHaveLength(length);
  });

  it('goes on to the next step, its count afresh, once a retry is answered', async () => {
    const { w, goOn } = await failing();
    pass(w, 1);
    await waitFor(() => w.written.length === 4);
    goOn();
    expect(w.engine.get(WS)?.retryAt).toBeUndefined();
    w.answer(SENT);
    w.status = 'idle';
    w.settle();
    expect(w.written[4]).toBe(PASTE('draft the review'));
    expect(w.engine.get(WS)?.errorRetries).toBeUndefined();
  });

  it('leaves an error that does not pass by itself, and one after a message of the person’s, to them', async () => {
    const limited = await failing('rate_limit');
    pass(limited.w, 60);
    expect(limited.w.written).toHaveLength(2);
    expect(limited.w.engine.get(WS)?.retryAt).toBeUndefined();

    const { w, fail, goOn } = await failing();
    goOn();
    fail('try something else');
    expect(w.engine.get(WS)).toMatchObject({ state: 'paused' });
    pass(w, 60);
    expect(w.written).toHaveLength(2);
  });
});

describe('LoopEngine: for a person who is elsewhere', () => {
  it('presses Enter on the gate a run waits at, and on nothing else', () => {
    const w = world([{ name: 'Gated', steps: [{ prompt: 'post it', gate: true }] }]);
    expect(w.engine.approve(WS)).toBe(false);
    w.engine.start(WS, 'Gated');
    expect(w.engine.approve(WS)).toBe(false);
    w.settle();
    expect(w.engine.approve(WS)).toBe(true);
    expect(w.written).toEqual([PASTE('post it'), '\r']);
    w.terminal = false;
    expect(w.engine.approve(WS)).toBe(false);
  });

  it('sends text as a message: pasted, then Enter', async () => {
    const w = world();
    expect(w.engine.submit(WS, 'run the tests')).toBe(true);
    await waitFor(() => w.written.length === 2);
    expect(w.written).toEqual([PASTE('run the tests'), '\r']);
    w.terminal = false;
    expect(w.engine.submit(WS, 'again')).toBe(false);
  });
});

describe('LoopEngine: a loop that opens on a gate', () => {
  it('gives a new workspace no first message, and pastes the step once claude is idle', () => {
    const w = world([
      {
        name: 'Gated',
        steps: [
          { prompt: 'post it', gate: true },
          { prompt: 'then tidy up', gate: false },
        ],
      },
    ]);
    const planned = w.engine.prepare('Gated', { prUrl: null, ticket: null });
    expect(planned.prompt).toBeNull();
    planned.commit(WS);
    expect(w.engine.get(WS)).toMatchObject({ sent: 0, state: 'ready' });
    w.settle();
    expect(w.written).toEqual([PASTE('post it')]);
    expect(w.engine.get(WS)).toMatchObject({ sent: 1, state: 'gate' });
  });
});

describe('LoopEngine: when a loop last ran', () => {
  it('fills LAST-RUN in every step from when the loop last started, and says when this run starts', () => {
    const starts: [string, string][] = [];
    const engine = new LoopEngine({
      file: join(mkdtempSync(join(tmpdir(), 'cw-engine-')), 'loop-runs.json'),
      loops: () => [
        {
          name: 'Watch',
          steps: [
            { prompt: 'what is new since LAST-RUN?', gate: false },
            { prompt: 'and LAST-RUNS stays', gate: true },
          ],
        },
      ],
      workspace: () => ({ pr: null, ticket: null }),
      status: () => 'working',
      activity: () => [],
      terminal: () => undefined,
      onChange: () => {},
      lastRun: (name) => (name === 'Watch' ? '2026-12-10T09:00:00.000Z' : null),
      onStart: (name, at) => void starts.push([name, at]),
      now: () => Date.parse('2026-12-10T10:00:00.000Z'),
    });
    engines.push(engine);
    const planned = engine.prepare('watch', { prUrl: null, ticket: null });
    expect(planned.prompt).toBe('what is new since 2026-12-10T09:00:00.000Z?');
    expect(starts).toEqual([]);
    planned.commit(WS);
    expect(starts).toEqual([['Watch', '2026-12-10T10:00:00.000Z']]);
    expect(engine.get(WS)?.steps[1].prompt).toBe('and LAST-RUNS stays');
  });
});

describe('a step that repeats until its check passes', () => {
  const FIX: Loop = {
    name: 'Fix CI',
    steps: [
      { prompt: 'fix the failing tests', gate: false, until: { command: 'npm test' }, rounds: 3 },
      { prompt: 'push it', gate: true },
    ],
  };
  const RETRY = (failure: string) => `fix the failing tests\n\nThe check did not pass. ${failure}`;

  /** A world whose check command answers when the test says. */
  function checked(loops: Loop[] = [FIX], file?: string, reply: string | null = null) {
    const commands: string[] = [];
    const answers: ((result: { ok: boolean; output: string }) => void)[] = [];
    const w = world(loops, file, {
      runCommand: (id, command) => {
        commands.push(`${id} ${command}`);
        return new Promise((resolve) => answers.push(resolve));
      },
      reply: () => reply,
    });
    return { w, commands, answer: (ok: boolean, output = '') => answers.shift()!({ ok, output }) };
  }

  it('runs the check once the step is answered, and moves on to the next step when it passes', async () => {
    const { w, commands, answer } = checked();
    w.engine.start(WS, 'fix ci');
    w.settle();
    await waitFor(() => w.written.length === 2);
    w.answer('fix the failing tests');
    w.settle();
    expect(commands).toEqual([`${WS} npm test`]);
    expect(w.engine.get(WS)?.state).toBe('checking');
    // Nothing goes while it checks.
    w.settle();
    expect(commands).toHaveLength(1);
    answer(true);
    // Claude has been idle for the settling time already, so the gate step goes straight away.
    await waitFor(() => w.written.at(-1) === PASTE('push it'));
    expect(w.engine.get(WS)).toMatchObject({ sent: 2, state: 'gate' });
    expect(w.engine.get(WS)).not.toHaveProperty('round');
  });

  it('sends the step again with what failed, and stops at a gate when its rounds are used up', async () => {
    const { w, answer } = checked();
    w.engine.start(WS, 'fix ci');
    w.settle();
    await waitFor(() => w.written.length === 2);
    w.answer('fix the failing tests');
    w.settle();
    answer(false, '`npm test` exited 1:\nFAIL app');
    await waitFor(() => w.written.length === 4);
    expect(w.written.slice(2)).toEqual([PASTE(RETRY('`npm test` exited 1:\nFAIL app')), '\r']);
    expect(w.engine.get(WS)).toMatchObject({ state: 'running', round: 2 });
    // The retry's own text is the loop's, so answering it does not pause the run.
    w.answer(RETRY('`npm test` exited 1:\nFAIL app').replace(/\s+/g, ' '));
    w.settle();
    answer(false, 'still failing');
    // The last round is pasted and left for the person.
    await waitFor(() => w.engine.get(WS)?.state === 'gate');
    expect(w.written.at(-1)).toBe(PASTE(RETRY('still failing')));
    expect(w.engine.get(WS)).toMatchObject({ round: 3, limited: true });
  });

  it('checks Claude’s reply for the word, without running anything', async () => {
    const loops: Loop[] = [{ name: 'Fix CI', steps: [{ prompt: 'tidy up', gate: false, until: { reply: 'DONE' }, rounds: 2 }] }];
    const { w, commands } = checked(loops, undefined, 'All tidied. DONE');
    w.engine.start(WS, 'fix ci');
    w.settle();
    await waitFor(() => w.written.length === 2);
    w.answer('tidy up');
    w.settle();
    await waitFor(() => w.engine.get(WS) === undefined);
    expect(commands).toEqual([]);
    expect(w.ended).toEqual([expect.stringContaining('finished')]);
  });

  it('sends the step again when Claude’s reply lacks the word', async () => {
    const loops: Loop[] = [{ name: 'Fix CI', steps: [{ prompt: 'tidy up', gate: false, until: { reply: 'DONE' }, rounds: 3 }] }];
    const { w } = checked(loops, undefined, 'Most of it is tidy.');
    w.engine.start(WS, 'fix ci');
    w.settle();
    await waitFor(() => w.written.length === 2);
    w.answer('tidy up');
    w.settle();
    await waitFor(() => w.written.length === 4);
    expect(w.written[2]).toBe(PASTE('tidy up\n\nThe check did not pass. Your last reply did not include "DONE".'));
  });

  it('drops a check’s answer for a run that was stopped while it ran', async () => {
    const { w, answer } = checked();
    w.engine.start(WS, 'fix ci');
    w.settle();
    await waitFor(() => w.written.length === 2);
    w.answer('fix the failing tests');
    w.settle();
    w.engine.stop(WS);
    answer(false, 'nope');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(w.written).toHaveLength(2);
    expect(w.engine.get(WS)).toBeUndefined();
  });

  it.each([true, false])('pauses rather than type over a message sent while the check ran (check passes: %s)', async (ok) => {
    const { w, answer } = checked();
    w.engine.start(WS, 'fix ci');
    w.settle();
    await waitFor(() => w.written.length === 2);
    w.answer('fix the failing tests');
    w.settle();
    w.answer('actually, look at the login page');
    w.status = 'needs_input';
    answer(ok, 'nope');
    await waitFor(() => w.engine.get(WS)?.state === 'paused');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(w.written).toHaveLength(2);
  });

  it('waits when claude is busy as the check answers, and checks again once it is idle', async () => {
    const { w, commands, answer } = checked();
    w.engine.start(WS, 'fix ci');
    w.settle();
    await waitFor(() => w.written.length === 2);
    w.answer('fix the failing tests');
    w.settle();
    w.status = 'working';
    answer(false, 'nope');
    await waitFor(() => w.engine.get(WS)?.state === 'running');
    expect(w.written).toHaveLength(2);
    w.status = 'idle';
    w.settle();
    expect(commands).toHaveLength(2);
    answer(false, 'still failing');
    await waitFor(() => w.written.length === 4);
    expect(w.written[2]).toBe(PASTE(RETRY('still failing')));
  });

  it('checks again after a restart that came while a check ran', async () => {
    const first = checked();
    first.w.engine.start(WS, 'fix ci');
    first.w.settle();
    await waitFor(() => first.w.written.length === 2);
    first.w.answer('fix the failing tests');
    first.w.settle();
    expect(first.w.engine.get(WS)?.state).toBe('checking');
    const second = checked([FIX], first.w.file);
    expect(second.w.engine.get(WS)?.state).toBe('running');
    second.w.turns = first.w.turns;
    second.w.settle();
    expect(second.commands).toEqual([`${WS} npm test`]);
  });
});
