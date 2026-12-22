import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { WaitingOn, WorkspaceStatus } from '../../../shared/protocol/workspace';
import type { Loop, LoopRun } from '../../../shared/workspaces/loops';
import { BY_HAND, LoopScheduler } from './scheduler';

const HOUR = 60 * 60_000;
const START = new Date(2026, 11, 10, 8, 0).getTime();
const step = (prompt: string, gate = false) => ({ prompt, gate });

interface World {
  scheduler: LoopScheduler;
  file: string;
  loops: Loop[];
  runs: Record<string, LoopRun>;
  workspaces: { id: string; name: string; cwd: string; prompt: string | null }[];
  launched: string[];
  restarted: [string, string | null][];
  statuses: Record<string, WorkspaceStatus>;
  waiting: Record<string, WaitingOn>;
  logs: string[];
  clock: number;
  max: number;
  /** Why automatic runs are held for plan usage, or null. */
  held: string | null;
  /** What a pull request's ticket is, while the review list has it. */
  ticket: string | null;
  prState?: (url: string) => Promise<string>;
  /** A fresh scheduler on the same file, as after a helper restart. */
  restart(): void;
}

function world(loops: Loop[], file = join(mkdtempSync(join(tmpdir(), 'cw-schedule-')), 'loop-schedule.json')): World {
  const w = {
    file,
    loops,
    runs: {},
    workspaces: [],
    launched: [],
    restarted: [],
    statuses: {},
    waiting: {},
    logs: [],
    clock: START,
    max: 3,
    held: null,
    ticket: null,
  } as unknown as World;
  const run = (name: string, state: LoopRun['state']): LoopRun => ({ loop: name, steps: [step('x')], sent: state === 'ready' ? 0 : 1, state, sentAt: '' });
  w.restart = () => {
    w.scheduler = new LoopScheduler({
      file,
      loops: () => w.loops,
      engine: {
        runs: () => w.runs,
        start: (id, name) => (w.runs[id] = run(name, 'ready')),
        prepare: (name) => {
          const loop = w.loops.find((l) => l.name === name) as Loop;
          return { prompt: loop.steps[0].gate ? null : loop.steps[0].prompt, commit: (id) => void (w.runs[id] = run(name, 'running')) };
        },
      },
      maxRuns: () => w.max,
      held: () => w.held,
      workspaces: {
        list: () => w.workspaces.map((ws) => ({ ...ws, pr: null, ticket: null })),
        create: (input) => {
          const made = { id: `ws-${String(w.workspaces.length).padStart(8, '0')}`, ...input };
          w.workspaces.push(made);
          return made;
        },
      },
      defaultCwd: () => '/home',
      prWorkspace: (url) => {
        const match = /github\.com\/(\w+)\/([\w-]+)\/pull\/(\d+)$/.exec(url);
        if (match?.[1] !== 'acme') throw new Error(`${url} has no folder in repoDirs.`);
        const [, , repo, number] = match;
        return { name: `${repo}#${number}`, cwd: `/src/${repo}`, pr: url, url, ticket: w.ticket };
      },
      prState: w.prState,
      folder: (path) => (path === '/gone' ? null : path),
      launch: (id) => void w.launched.push(id),
      restart: (id, prompt) => void w.restarted.push([id, prompt]),
      status: (id) => w.statuses[id] ?? null,
      waiting: (id) => w.waiting[id] ?? null,
      now: () => w.clock,
      log: (line) => void w.logs.push(line),
    });
  };
  w.restart();
  return w;
}

describe('LoopScheduler: schedules', () => {
  it('counts a schedule from when it is first seen, then starts its loop in a new workspace each time it comes round', () => {
    const w = world([{ name: 'Sweep', steps: [step('look at the queue')], schedule: { every: 120 } }]);
    w.scheduler.tick();
    expect(w.workspaces).toEqual([]);
    w.clock += 2 * HOUR - 1000;
    w.scheduler.tick();
    expect(w.workspaces).toEqual([]);
    w.clock += 1000;
    w.scheduler.tick();
    expect(w.workspaces).toEqual([{ id: 'ws-00000000', name: 'Sweep 12/10 10:00', cwd: '/home', prompt: 'look at the queue', parent: null, loop: 'Sweep' }]);
    expect(w.launched).toEqual(['ws-00000000']);
    expect(w.runs['ws-00000000']).toMatchObject({ loop: 'Sweep', state: 'running' });
  });

  it('starts a loop that is turned off only by hand, and lets its turns pass so turning it on starts nothing at once', () => {
    const w = world([{ name: 'Sweep', steps: [step('a')], schedule: { every: 120 }, enabled: false }]);
    w.scheduler.tick();
    w.clock += 2 * HOUR;
    w.scheduler.tick();
    expect(w.workspaces).toEqual([]);
    expect(w.scheduler.upcoming()).toEqual({});
    expect(w.scheduler.trigger('Sweep', 'API')).toEqual({ outcome: 'skipped', reason: '"Sweep" is turned off.' });
    expect(w.scheduler.trigger('Sweep', 'API', 'https://github.com/acme/shop/pull/1')).toEqual({ outcome: 'skipped', reason: '"Sweep" is turned off.' });
    expect(w.scheduler.trigger('Sweep', BY_HAND)).toMatchObject({ outcome: 'started' });
    w.loops = [{ ...w.loops[0], enabled: undefined }];
    w.clock += 60_000;
    w.scheduler.tick();
    expect(w.workspaces).toHaveLength(1);
    w.clock += 2 * HOUR;
    w.scheduler.tick();
    expect(w.workspaces).toHaveLength(2);
  });

  it('neither repeats nor forgets a start across a restart', () => {
    const w = world([{ name: 'Sweep', steps: [step('a')], schedule: { every: 120 } }]);
    w.scheduler.tick();
    w.clock += 2 * HOUR;
    w.scheduler.tick();
    w.restart();
    w.clock += 60_000;
    w.scheduler.tick();
    expect(w.workspaces).toHaveLength(1);
    w.clock += 2 * HOUR;
    w.restart();
    w.scheduler.tick();
    expect(w.workspaces).toHaveLength(2);
  });

  it('runs a time of day missed by under an hour, and skips one missed by longer', () => {
    const w = world([{ name: 'Standup', steps: [step('a')], schedule: { at: ['09:00'], days: [0, 1, 2, 3, 4, 5, 6] } }]);
    w.scheduler.tick();
    // Asleep through 09:00, awake at 09:40.
    w.clock = new Date(2026, 11, 10, 9, 40).getTime();
    w.scheduler.tick();
    expect(w.workspaces).toHaveLength(1);
    // Asleep through the next 09:00 until the afternoon.
    w.clock = new Date(2026, 11, 11, 13, 0).getTime();
    w.scheduler.tick();
    expect(w.workspaces).toHaveLength(1);
    expect(w.logs.at(-1)).toContain('Standup missed');
    w.clock = new Date(2026, 11, 12, 9, 0).getTime();
    w.scheduler.tick();
    expect(w.workspaces).toHaveLength(2);
  });

  it('says when it next starts each scheduled loop', () => {
    const w = world([
      { name: 'Sweep', steps: [step('a')], schedule: { every: 30 } },
      { name: 'Manual', steps: [step('a')] },
    ]);
    w.scheduler.tick();
    expect(w.scheduler.upcoming()).toEqual({ Sweep: new Date(START + 30 * 60_000).toISOString() });
  });

  it('says once that the loops file cannot be read, and carries on once it can', () => {
    const w = world([{ name: 'Sweep', steps: [step('a')], schedule: { every: 30 } }]);
    const loops = w.loops;
    w.restart();
    Object.defineProperty(w, 'loops', {
      get: () => {
        throw new Error('cannot read loops.json');
      },
      configurable: true,
    });
    w.scheduler.tick();
    w.scheduler.tick();
    expect(w.logs.filter((line) => line.includes('cannot read'))).toEqual(['loop: schedules are not running: cannot read loops.json']);
    Object.defineProperty(w, 'loops', { value: loops, writable: true, configurable: true });
    w.scheduler.tick();
    expect(w.scheduler.upcoming()).toHaveProperty('Sweep');
  });

  it('ignores a schedule file it cannot read', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'cw-schedule-')), 'loop-schedule.json');
    writeFileSync(file, '{ not json');
    const w = world([{ name: 'Sweep', steps: [step('a')], schedule: { every: 30 } }], file);
    w.scheduler.tick();
    expect(w.workspaces).toEqual([]);
    expect(w.logs[0]).toContain('could not read');
  });
});

describe('LoopScheduler: where a run goes', () => {
  it('runs in the workspace the loop names, making it once when none has that name', () => {
    const w = world([{ name: 'Triage', steps: [step('a')], workspace: 'Inbox', cwd: '/code' }]);
    expect(w.scheduler.trigger('triage', 'test')).toMatchObject({ outcome: 'started', created: true, workspace: { name: 'Inbox' } });
    expect(w.workspaces).toEqual([{ id: 'ws-00000000', name: 'Inbox', cwd: '/code', prompt: 'a', parent: null, loop: 'Triage' }]);
    delete w.runs['ws-00000000'];
    expect(w.scheduler.trigger('Triage', 'test')).toMatchObject({ outcome: 'started', created: false, workspace: { id: 'ws-00000000' } });
    expect(w.workspaces).toHaveLength(1);
    expect(w.runs['ws-00000000']).toMatchObject({ loop: 'Triage', state: 'ready' });
    expect(w.launched).toEqual(['ws-00000000', 'ws-00000000']);
  });

  it('skips a trigger while the workspace it goes to is still running a loop', () => {
    const w = world([{ name: 'Triage', steps: [step('a')], workspace: 'Inbox' }]);
    w.scheduler.trigger('Triage', 'test');
    expect(w.scheduler.trigger('Triage', 'test')).toEqual({ outcome: 'skipped', reason: 'Inbox is still running "Triage".' });
  });

  it('refuses a loop that does not exist, or whose folder is gone, and makes nothing', () => {
    const w = world([{ name: 'Lost', steps: [step('a')], cwd: '/gone' }]);
    expect(() => w.scheduler.trigger('Ship', 'test')).toThrow('No loop is called "Ship".');
    expect(() => w.scheduler.trigger('Lost', 'test')).toThrow('/gone is not a folder');
    expect(w.workspaces).toEqual([]);
    expect(w.launched).toEqual([]);
  });

  it('leaves a loop that opens on a gate to paste its first step once claude is up', () => {
    const w = world([{ name: 'Careful', steps: [step('post it', true)] }]);
    w.scheduler.trigger('Careful', 'test');
    expect(w.workspaces[0].prompt).toBeNull();
  });
});

describe('LoopScheduler: a loop that starts a new conversation each run', () => {
  const WATCH: Loop = { name: 'Watch', steps: [step('look at what is new since LAST-RUN')], workspace: 'Watcher', fresh: true };

  it('starts the workspace again in a new conversation, on the first step, instead of adding to the one it is on', () => {
    const w = world([WATCH]);
    w.workspaces.push({ id: 'ws-0000watc', name: 'Watcher', cwd: '/w', prompt: null });
    expect(w.scheduler.trigger('Watch', 'test')).toMatchObject({ outcome: 'started', created: false });
    expect(w.restarted).toEqual([['ws-0000watc', 'look at what is new since LAST-RUN']]);
    expect(w.launched).toEqual([]);
    expect(w.runs['ws-0000watc']).toMatchObject({ loop: 'Watch', state: 'running' });
  });

  it('leaves a workspace whose claude is working or waiting on the person alone', () => {
    const w = world([WATCH]);
    w.workspaces.push({ id: 'ws-0000watc', name: 'Watcher', cwd: '/w', prompt: null });
    w.statuses['ws-0000watc'] = 'working';
    expect(w.scheduler.trigger('Watch', 'test')).toEqual({ outcome: 'skipped', reason: 'Watcher is working, so it is not started again.' });
    w.statuses['ws-0000watc'] = 'needs_input';
    expect(w.scheduler.trigger('Watch', 'test')).toEqual({ outcome: 'skipped', reason: 'Watcher is waiting on you, so it is not started again.' });
    expect(w.restarted).toEqual([]);
  });

  it("starts it again over claude's idle nudge, which follows a finished turn and asks nothing", () => {
    const w = world([WATCH]);
    w.workspaces.push({ id: 'ws-0000watc', name: 'Watcher', cwd: '/w', prompt: null });
    w.statuses['ws-0000watc'] = 'needs_input';
    w.waiting['ws-0000watc'] = { type: 'idle_prompt', message: 'Claude is waiting for your input' };
    expect(w.scheduler.trigger('Watch', 'test')).toMatchObject({ outcome: 'started', created: false });
    expect(w.restarted).toEqual([['ws-0000watc', 'look at what is new since LAST-RUN']]);
  });

  it('makes the workspace the first time, as any loop that names one does', () => {
    const w = world([WATCH]);
    w.scheduler.trigger('Watch', 'test');
    expect(w.workspaces.map((ws) => ws.name)).toEqual(['Watcher']);
    expect(w.launched).toHaveLength(1);
    expect(w.restarted).toEqual([]);
  });
});

describe('LoopScheduler: when a loop last ran', () => {
  it('is its last start, kept across a restart; before that, when its schedule was added, else a day ago', () => {
    const w = world([
      { name: 'Sweep', steps: [step('a')], schedule: { every: 30 } },
      { name: 'Manual', steps: [step('a')] },
    ]);
    expect(w.scheduler.lastRun('Manual')).toBe(new Date(START - 24 * HOUR).toISOString());
    w.scheduler.tick();
    expect(w.scheduler.lastRun('sweep')).toBe(new Date(START).toISOString());
    w.scheduler.recordStart('Manual', '2026-12-10T12:00:00.000Z');
    w.restart();
    expect(w.scheduler.lastRun('manual')).toBe('2026-12-10T12:00:00.000Z');
  });
});

describe('LoopScheduler: the cap', () => {
  it('queues a trigger while the cap of working runs is reached, and starts it once one stops working', () => {
    const w = world([
      { name: 'A', steps: [step('a')] },
      { name: 'B', steps: [step('b')] },
    ]);
    w.max = 1;
    expect(w.scheduler.trigger('A', 'test')).toMatchObject({ outcome: 'started' });
    expect(w.scheduler.trigger('B', 'test')).toEqual({ outcome: 'queued', position: 1 });
    expect(w.scheduler.trigger('b', 'test')).toEqual({ outcome: 'skipped', reason: '"B" is already waiting for a run to finish.' });
    w.scheduler.check();
    expect(w.workspaces).toHaveLength(1);
    // A run waiting at a gate has claude idle, so it makes room.
    w.runs['ws-00000000'] = { ...w.runs['ws-00000000'], state: 'gate' };
    w.scheduler.check();
    expect(w.workspaces.map((ws) => ws.name)).toEqual(['A 12/10 08:00', 'B 12/10 08:00']);
    expect(w.scheduler.queued()).toEqual([]);
  });

  it('takes a loop out of the line when asked, so it does not start when a slot frees', () => {
    const w = world([
      { name: 'A', steps: [step('a')] },
      { name: 'B', steps: [step('b')] },
    ]);
    w.max = 1;
    w.scheduler.trigger('A', 'test');
    w.scheduler.trigger('B', 'test');
    expect(w.scheduler.cancel('b')).toBe(true);
    expect(w.scheduler.cancel('B')).toBe(false);
    delete w.runs['ws-00000000'];
    w.scheduler.check();
    expect(w.workspaces).toHaveLength(1);
    expect(w.scheduler.queued()).toEqual([]);
  });

  it('drops a queued loop that has since gone from the file', () => {
    const w = world([
      { name: 'A', steps: [step('a')] },
      { name: 'B', steps: [step('b')] },
    ]);
    w.max = 1;
    w.scheduler.trigger('A', 'test');
    w.scheduler.trigger('B', 'test');
    w.loops = [w.loops[0]];
    delete w.runs['ws-00000000'];
    w.scheduler.check();
    expect(w.workspaces).toHaveLength(1);
    expect(w.logs.at(-1)).toBe('loop: B did not start: No loop is called "B".');
  });
});

describe('LoopScheduler: waiting for a slot through a restart', () => {
  const PR = (n: number) => `https://github.com/acme/shop/pull/${n}`;
  const loops = [
    { name: 'A', steps: [step('a')] },
    { name: 'B', steps: [step('b')] },
  ];
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('keeps its place, and starts once a slot frees, only once', () => {
    const w = world(loops);
    w.max = 1;
    w.scheduler.trigger('A', 'test');
    w.scheduler.trigger('B', 'test');
    w.restart();
    w.scheduler.check();
    expect(w.scheduler.queued()).toEqual(['B']);
    expect(w.workspaces).toHaveLength(1);
    delete w.runs['ws-00000000'];
    w.scheduler.check();
    expect(w.workspaces).toHaveLength(2);
    w.restart();
    expect(w.scheduler.queued()).toEqual([]);
  });

  it('stays out of the line once taken out of it', () => {
    const w = world(loops);
    w.max = 0;
    w.scheduler.trigger('B', 'test');
    w.scheduler.cancel('B');
    w.restart();
    expect(w.scheduler.queued()).toEqual([]);
  });

  it('is dropped after a day, unless it is for a pull request', () => {
    const w = world(loops);
    w.max = 0;
    w.scheduler.trigger('A', 'test');
    w.scheduler.trigger('B', 'test', PR(1));
    w.clock += 25 * HOUR;
    w.restart();
    expect(w.scheduler.queued()).toEqual(['B']);
    expect(w.logs.at(-1)).toContain('A no longer waits for a slot');
  });

  it('starts for a pull request still open, or that cannot be asked about, and not for one merged meanwhile', async () => {
    const w = world(loops);
    w.max = 0;
    w.ticket = 'PROJ-1';
    for (const n of [1, 2, 3]) w.scheduler.trigger('B', 'test', PR(n));
    w.max = 5;
    // The review list is empty until its first poll.
    w.ticket = null;
    w.prState = (url) => (url === PR(1) ? Promise.resolve('MERGED') : url === PR(2) ? Promise.resolve('OPEN') : Promise.reject(new Error('offline')));
    w.restart();
    onTestFinished(() => w.scheduler.stop());
    w.scheduler.start();
    expect(w.workspaces).toEqual([]);
    await settled();
    expect(w.workspaces).toMatchObject([
      { name: 'shop#2', ticket: 'PROJ-1' },
      { name: 'shop#3', ticket: 'PROJ-1' },
    ]);
    expect(w.scheduler.queued()).toEqual([]);
    expect(w.logs).toContain(`loop: B for ${PR(1)} no longer waits for a slot: it is merged`);
  });

  it('does not start a loop turned off while it waited, unless it was started by hand', () => {
    const w = world(loops);
    w.max = 0;
    w.scheduler.trigger('A', 'test');
    w.scheduler.trigger('B', BY_HAND);
    w.loops = loops.map((loop) => ({ ...loop, enabled: false }));
    w.max = 5;
    w.scheduler.check();
    expect(w.workspaces.map((ws) => ws.name)).toEqual(['B 12/10 08:00']);
    expect(w.logs).toContain('loop: A did not start: it is turned off.');
  });

  it('leaves out what it cannot read', () => {
    const w = world(loops);
    writeFileSync(
      w.file,
      JSON.stringify({ queue: [{ name: 'A' }, null, { name: 'B', by: 'test', pr: null, ticket: null, parent: null, at: new Date(START).toISOString() }] }),
    );
    w.restart();
    expect(w.scheduler.queued()).toEqual(['B']);
  });
});

describe('LoopScheduler: held for plan usage', () => {
  const HELD = 'Automatic runs are held: weekly usage is at 86%, at or above your 80% limit.';

  it('lets a scheduled start pass while held, logs it, and waits for the next time rather than catching up', () => {
    const w = world([{ name: 'Sweep', steps: [step('a')], schedule: { every: 120 } }]);
    w.scheduler.tick();
    w.held = HELD;
    w.clock += 2 * HOUR;
    w.scheduler.tick();
    expect(w.workspaces).toEqual([]);
    expect(w.logs).toContain(`loop: Sweep did not start on its schedule: ${HELD}`);
    w.held = null;
    w.clock += 60_000;
    w.scheduler.tick();
    expect(w.workspaces).toEqual([]);
    w.clock += 2 * HOUR;
    w.scheduler.tick();
    expect(w.workspaces).toHaveLength(1);
  });

  it('skips a start from the API or a pull request trigger with the reason, and still starts one by hand', () => {
    const w = world([{ name: 'Review', steps: [step('a')] }]);
    w.held = HELD;
    expect(w.scheduler.held()).toBe(HELD);
    expect(w.scheduler.trigger('Review', 'API')).toEqual({ outcome: 'skipped', reason: HELD });
    expect(w.scheduler.trigger('Review', 'pull request', 'https://github.com/acme/shop/pull/1')).toEqual({ outcome: 'skipped', reason: HELD });
    expect(w.scheduler.trigger('Review', BY_HAND)).toMatchObject({ outcome: 'started' });
    w.held = null;
    expect(w.scheduler.held()).toBeNull();
  });

  it('keeps an automatic run in the line while held, letting one started by hand past it, and starts it once usage drops', () => {
    const w = world([
      { name: 'A', steps: [step('a')] },
      { name: 'B', steps: [step('b')] },
      { name: 'C', steps: [step('c')] },
    ]);
    w.max = 1;
    w.scheduler.trigger('A', BY_HAND);
    w.scheduler.trigger('B', 'API');
    w.scheduler.trigger('C', BY_HAND);
    w.held = HELD;
    delete w.runs['ws-00000000'];
    w.scheduler.check();
    expect(w.workspaces.map((ws) => ws.name)).toEqual(['A 12/10 08:00', 'C 12/10 08:00']);
    expect(w.scheduler.queued()).toEqual(['B']);
    delete w.runs['ws-00000001'];
    w.scheduler.check();
    expect(w.scheduler.queued()).toEqual(['B']);
    w.held = null;
    w.scheduler.check();
    expect(w.workspaces.map((ws) => ws.name)).toEqual(['A 12/10 08:00', 'C 12/10 08:00', 'B 12/10 08:00']);
  });
});

describe('LoopScheduler: a run for a pull request', () => {
  const PR = 'https://github.com/acme/shop/pull/12';

  it('makes a workspace for the pull request, in its repo folder, whatever folder the loop names', () => {
    const w = world([{ name: 'Review', steps: [step('/code-review PR-URL')], cwd: '/elsewhere' }]);
    expect(w.scheduler.trigger('review', 'test', PR)).toMatchObject({ outcome: 'started', created: true, workspace: { name: 'shop#12' } });
    expect(w.workspaces).toEqual([
      { id: 'ws-00000000', name: 'shop#12', cwd: '/src/shop', pr: PR, url: PR, ticket: null, prompt: '/code-review PR-URL', parent: null, loop: 'Review' },
    ]);
    expect(w.launched).toEqual(['ws-00000000']);
    expect(w.runs['ws-00000000']).toMatchObject({ loop: 'Review', state: 'running' });
  });

  it('nests the workspace it makes under the workspace that asked, also once it has waited for a slot', () => {
    const w = world([{ name: 'Review', steps: [step('x')] }]);
    w.scheduler.trigger('review', 'API', PR, 'ws-watcher0');
    expect(w.workspaces[0]).toMatchObject({ name: 'shop#12', parent: 'ws-watcher0' });
    w.max = 1;
    expect(w.scheduler.trigger('review', 'API', 'https://github.com/acme/shop/pull/13', 'ws-watcher0')).toEqual({ outcome: 'queued', position: 1 });
    delete w.runs['ws-00000000'];
    w.scheduler.check();
    expect(w.workspaces[1]).toMatchObject({ name: 'shop#13', parent: 'ws-watcher0' });
  });

  it('refuses a loop that runs in a workspace of its own, and a repo with no folder, before it waits for a slot', () => {
    const w = world([
      { name: 'Inbox review', steps: [step('x')], workspace: 'Inbox' },
      { name: 'Review', steps: [step('x')] },
    ]);
    w.max = 0;
    expect(() => w.scheduler.trigger('Inbox review', 'test', PR)).toThrow('"Inbox review" runs in "Inbox", so it cannot take a pull request');
    expect(() => w.scheduler.trigger('Review', 'test', 'https://github.com/other/shop/pull/1')).toThrow('has no folder in repoDirs');
    expect(w.scheduler.queued()).toEqual([]);
  });

  it('queues each pull request once, and starts each in its own workspace when there is room', () => {
    const w = world([{ name: 'Review', steps: [step('x')] }]);
    w.max = 0;
    expect(w.scheduler.trigger('Review', 'test', PR)).toEqual({ outcome: 'queued', position: 1 });
    expect(w.scheduler.trigger('Review', 'test', PR)).toEqual({ outcome: 'skipped', reason: `"Review" for ${PR} is already waiting for a run to finish.` });
    expect(w.scheduler.trigger('Review', 'test', 'https://github.com/acme/shop/pull/13')).toEqual({ outcome: 'queued', position: 2 });
    w.max = 5;
    w.scheduler.check();
    expect(w.workspaces.map((ws) => ws.name)).toEqual(['shop#12', 'shop#13']);
  });
});
