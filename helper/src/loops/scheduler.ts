import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { errorMessage } from '../../../shared/protocol/errors';
import type { Workspace } from '../../../shared/protocol/workspace';
import { findLoop, type Loop, type LoopRun } from '../../../shared/workspaces/loops';
import { nextAfter } from '../../../shared/workspaces/schedule';
import type { LoopService } from './engine';

/** What starting a loop on a trigger came to. */
export type TriggerOutcome =
  | { outcome: 'started'; workspace: { id: string; name: string }; created: boolean }
  | { outcome: 'queued'; position: number }
  | { outcome: 'skipped'; reason: string };

export interface LoopSchedulerOptions {
  /** Where each scheduled loop's last start is kept, so a helper restart neither repeats one nor forgets it. */
  file: string;
  loops: () => Loop[];
  engine: Pick<LoopService, 'runs' | 'start' | 'prepare'>;
  /** How many runs may have claude working at once; a trigger past it waits for one to finish. */
  maxRuns: () => number;
  workspaces: {
    list(): Pick<Workspace, 'id' | 'name'>[];
    create(input: { name: string; cwd: string; prompt: string | null }): Pick<Workspace, 'id' | 'name'>;
  };
  /** Where a workspace made for a run starts when its loop names no folder. */
  defaultCwd: () => string;
  /** The folder a loop names, `~` expanded; null when it is not a folder. */
  folder: (path: string) => string | null;
  /** Starts a workspace's claude when it is not running, so a run goes ahead with no panel open. */
  launch: (id: string) => void;
  now?: () => number;
  /** How often the schedules are looked at. */
  tickMs?: number;
  log?: (line: string) => void;
}

const TICK_MS = 30_000;
// A time of day missed by longer than this (the machine was asleep or off) is skipped, not run late.
const CATCH_UP_MS = 60 * 60_000;

/** A run with claude at work on its steps; one waiting on the person costs nothing, so it does not count against the cap. */
const working = (run: LoopRun) => run.state === 'ready' || run.state === 'running';

/**
 * Starts loops on a trigger: a loop's schedule, or a holder of the API token asking. A run goes to the workspace the
 * loop names, made when none has that name, or to a new workspace, and carries on to its first gate as any run does.
 * At most `maxRuns` runs work at once; a trigger past that waits its turn.
 */
export class LoopScheduler {
  private readonly queue: { name: string; by: string }[] = [];
  private readonly since: Record<string, string>;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | undefined;
  private draining = false;
  private lastError: string | null = null;

  constructor(private readonly options: LoopSchedulerOptions) {
    this.now = options.now ?? Date.now;
    this.since = this.load();
  }

  /** Looks at the schedules now and then every tick. Polled, not timed to the minute, so a machine that slept catches up on waking. */
  start(): void {
    this.tick();
    this.timer = setInterval(() => this.tick(), this.options.tickMs ?? TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** Starts a loop, or queues it behind the runs at work; throws when no loop has that name or its folder is gone. */
  trigger(name: string, by: string): TriggerOutcome {
    const loop = this.find(name);
    const busy = this.busy(loop);
    if (busy) return { outcome: 'skipped', reason: busy };
    if (this.queue.some((entry) => entry.name.toLowerCase() === loop.name.toLowerCase()))
      return { outcome: 'skipped', reason: `"${loop.name}" is already waiting for a run to finish.` };
    if (this.workingCount() >= this.options.maxRuns()) {
      this.queue.push({ name: loop.name, by });
      this.log(`${loop.name} waits for a free slot (${by})`);
      return { outcome: 'queued', position: this.queue.length };
    }
    return this.run(loop, by);
  }

  /** The loops waiting for a run to finish, oldest first. */
  queued(): string[] {
    return this.queue.map((entry) => entry.name);
  }

  /** When each scheduled loop next starts (ISO 8601). */
  upcoming(): Record<string, string> {
    let loops: Loop[];
    try {
      loops = this.options.loops();
    } catch {
      return {};
    }
    const now = new Date(this.now());
    return Object.fromEntries(
      loops.flatMap((loop) => {
        if (!loop.schedule) return [];
        const from = this.since[key(loop)];
        const next = from ? nextAfter(loop.schedule, new Date(from)) : nextAfter(loop.schedule, now);
        return [[loop.name, (next < now ? now : next).toISOString()]];
      }),
    );
  }

  /** Starts what waits in the queue while there is room; called whenever a run starts, moves on or ends. */
  check(): void {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length && this.workingCount() < this.options.maxRuns()) {
        const { name, by } = this.queue.shift() as { name: string; by: string };
        try {
          const loop = this.find(name);
          const busy = this.busy(loop);
          if (busy) this.log(`${loop.name} did not start: ${busy}`);
          else this.run(loop, by);
        } catch (error) {
          this.log(`${name} did not start: ${errorMessage(error)}`);
        }
      }
    } finally {
      this.draining = false;
    }
  }

  /** Starts every scheduled loop that is due, then whatever the queue has room for. */
  tick(): void {
    let loops: Loop[];
    try {
      loops = this.options.loops();
      this.lastError = null;
    } catch (error) {
      // Said once, not every tick, until it reads again.
      const message = errorMessage(error);
      if (message !== this.lastError) this.log(`schedules are not running: ${message}`);
      this.lastError = message;
      return;
    }
    const now = this.now();
    const stamp = new Date(now).toISOString();
    let changed = false;
    for (const loop of loops) {
      if (!loop.schedule) continue;
      const from = this.since[key(loop)];
      // A schedule counts from when it is first seen, so adding one does not start its loop at once.
      if (!from) {
        this.since[key(loop)] = stamp;
        changed = true;
        continue;
      }
      const due = nextAfter(loop.schedule, new Date(from));
      if (due.getTime() > now) continue;
      this.since[key(loop)] = stamp;
      changed = true;
      if ('at' in loop.schedule && now - due.getTime() > CATCH_UP_MS) {
        this.log(`${loop.name} missed ${due.toLocaleString()}, while the helper was not running; it waits for the next time`);
        continue;
      }
      try {
        const result = this.trigger(loop.name, 'schedule');
        if (result.outcome === 'skipped') this.log(`${loop.name} did not start on its schedule: ${result.reason}`);
      } catch (error) {
        this.log(`${loop.name} did not start on its schedule: ${errorMessage(error)}`);
      }
    }
    if (changed) this.save(loops);
    this.check();
  }

  private run(loop: Loop, by: string): TriggerOutcome {
    const existing = loop.workspace ? this.options.workspaces.list().find((ws) => ws.name.toLowerCase() === loop.workspace?.toLowerCase()) : undefined;
    if (existing) {
      this.options.engine.start(existing.id, loop.name);
      this.options.launch(existing.id);
      this.log(`${loop.name} started in ${existing.name} (${by})`);
      return { outcome: 'started', workspace: { id: existing.id, name: existing.name }, created: false };
    }
    const cwd = this.options.folder(loop.cwd ?? this.options.defaultCwd());
    if (!cwd) throw new Error(`${loop.cwd ?? this.options.defaultCwd()} is not a folder, so "${loop.name}" has nowhere to start.`);
    const planned = this.options.engine.prepare(loop.name, { prUrl: null, ticket: null });
    const workspace = this.options.workspaces.create({ name: loop.workspace ?? `${loop.name} ${when(this.now())}`, cwd, prompt: planned.prompt });
    planned.commit(workspace.id);
    this.options.launch(workspace.id);
    this.log(`${loop.name} started in a new workspace, ${workspace.name} (${by})`);
    return { outcome: 'started', workspace: { id: workspace.id, name: workspace.name }, created: true };
  }

  /** Why a loop cannot start now: the workspace it goes to is still running a loop. */
  private busy(loop: Loop): string | null {
    if (!loop.workspace) return null;
    const existing = this.options.workspaces.list().find((ws) => ws.name.toLowerCase() === loop.workspace?.toLowerCase());
    const run = existing ? this.options.engine.runs()[existing.id] : undefined;
    return existing && run ? `${existing.name} is still running "${run.loop}".` : null;
  }

  private workingCount(): number {
    return Object.values(this.options.engine.runs()).filter(working).length;
  }

  private find(name: string): Loop {
    const loop = findLoop(this.options.loops(), name);
    if (!loop) throw new Error(`No loop is called "${name.trim()}".`);
    return loop;
  }

  private log(line: string): void {
    this.options.log?.(`loop: ${line}`);
  }

  private load(): Record<string, string> {
    if (!existsSync(this.options.file)) return {};
    try {
      const { since } = JSON.parse(readFileSync(this.options.file, 'utf8')) as { since?: unknown };
      if (typeof since !== 'object' || since === null) return {};
      return Object.fromEntries(
        Object.entries(since).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && !Number.isNaN(Date.parse(entry[1]))),
      );
    } catch (error) {
      this.log(`could not read ${this.options.file}: ${errorMessage(error)}`);
      return {};
    }
  }

  /** Keeps the loops still scheduled, so a removed one starts afresh if it comes back. */
  private save(loops: Loop[]): void {
    const kept = new Set(loops.filter((loop) => loop.schedule).map(key));
    for (const name of Object.keys(this.since)) if (!kept.has(name)) delete this.since[name];
    try {
      const tmp = `${this.options.file}.tmp`;
      writeFileSync(tmp, JSON.stringify({ since: this.since }, null, 2), { mode: 0o600 });
      renameSync(tmp, this.options.file);
    } catch (error) {
      this.log(`could not save ${this.options.file}: ${errorMessage(error)}`);
    }
  }
}

const key = (loop: Pick<Loop, 'name'>) => loop.name.toLowerCase();

const pad = (n: number) => String(n).padStart(2, '0');

/** A short local date and time, to tell apart the workspaces one loop makes. */
function when(ms: number): string {
  const date = new Date(ms);
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
