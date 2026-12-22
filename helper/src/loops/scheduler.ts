import { errorMessage } from '../../../shared/protocol/errors';
import type { WaitingOn, Workspace, WorkspaceStatus } from '../../../shared/protocol/workspace';
import { findLoop, type Loop, type LoopRun } from '../../../shared/workspaces/loops';
import { nextAfter } from '../../../shared/workspaces/schedule';
import type { LoopService } from './engine';
import { loadJson, trySaveJson } from '../store/json-file';

/** What starting a loop on a trigger came to. */
export type TriggerOutcome =
  | { outcome: 'started'; workspace: { id: string; name: string }; created: boolean }
  | { outcome: 'queued'; position: number }
  | { outcome: 'skipped'; reason: string };

/** A start waiting for a run to finish. */
interface Waiting {
  name: string;
  by: string;
  pr: string | null;
  /** The pull request's ticket as it was asked for, since the review list is empty for a while after a restart. */
  ticket: string | null;
  parent: string | null;
  /** When it was asked for (ISO 8601). */
  at: string;
}

export interface LoopSchedulerOptions {
  /**
   * Where each scheduled loop's last start is kept, each loop's last run, and the starts waiting for a slot, so a helper
   * restart neither repeats one nor forgets it.
   */
  file: string;
  loops: () => Loop[];
  engine: Pick<LoopService, 'runs' | 'start' | 'prepare'>;
  /** How many runs may have claude working at once; a trigger past it waits for one to finish. */
  maxRuns: () => number;
  /** Why automatic starts are held for plan usage, or null; a start by hand is never held. */
  held?: () => string | null;
  workspaces: {
    list(): Pick<Workspace, 'id' | 'name' | 'pr' | 'ticket'>[];
    create(input: {
      name: string;
      cwd: string;
      prompt: string | null;
      pr?: string | null;
      url?: string | null;
      ticket?: string | null;
      parent?: string | null;
      loop?: string | null;
    }): Pick<Workspace, 'id' | 'name'>;
  };
  /** The workspace a run for a pull request gets: named for it, in the folder its repo is checked out in; throws for a repo with no folder. */
  prWorkspace: (url: string) => { name: string; cwd: string; pr: string; url: string; ticket: string | null };
  /** A pull request's state (`OPEN`, `MERGED`, ...), asked before one that waited through a restart gets its run. */
  prState?: (url: string) => Promise<string>;
  /** Where a workspace made for a run starts when its loop names no folder. */
  defaultCwd: () => string;
  /** The folder a loop names, `~` expanded; null when it is not a folder. */
  folder: (path: string) => string | null;
  /** Starts a workspace's claude when it is not running, so a run goes ahead with no panel open. */
  launch: (id: string) => void;
  /** Starts a workspace's claude again in a new conversation, on `prompt` as its first message when there is one. */
  restart: (id: string, prompt: string | null) => void;
  /** The status claude's hooks report for a workspace. */
  status: (id: string) => WorkspaceStatus;
  /** What a workspace at `needs_input` waits on, from claude's Notification. */
  waiting: (id: string) => WaitingOn | null;
  now?: () => number;
  /** How often the schedules are looked at. */
  tickMs?: number;
  log?: (line: string) => void;
}

const TICK_MS = 30_000;
/** Who starts a loop by hand, from the panel: the one start a loop that is turned off still takes. */
export const BY_HAND = 'panel';
// A time of day missed by longer than this (the machine was asleep or off) is skipped, not run late.
const CATCH_UP_MS = 60 * 60_000;
// A start left waiting by a helper that then stayed off longer than this is dropped; one for a pull request is not, as nothing asks for it again.
const WAIT_KEPT_MS = 24 * 60 * 60_000;
// What `LAST-RUN` stands for before a loop has ever run, nor been scheduled.
const FIRST_LOOK_BACK_MS = 24 * 60 * 60_000;

/** A run with claude at work on its steps; one waiting on the person costs nothing, so it does not count against the cap. */
const working = (run: LoopRun) => run.state === 'ready' || run.state === 'running';

/**
 * Starts loops on a trigger: a loop's schedule, or a holder of the API token asking. A run goes to the workspace the
 * loop names, made when none has that name, or to a new workspace, and carries on to its first gate as any run does.
 * At most `maxRuns` runs work at once; a trigger past that waits its turn.
 */
export class LoopScheduler {
  private readonly queue: Waiting[];
  /** Those kept through a restart whose pull request has yet to be found still open. */
  private readonly unsure: Set<Waiting>;
  private readonly since: Record<string, string>;
  private readonly started: Record<string, string>;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | undefined;
  private draining = false;
  private lastError: string | null = null;

  constructor(private readonly options: LoopSchedulerOptions) {
    this.now = options.now ?? Date.now;
    const { since, started, queue } = this.load();
    this.since = since;
    this.started = started;
    this.queue = queue.filter((entry) => {
      const kept = entry.pr !== null || this.now() - Date.parse(entry.at) <= WAIT_KEPT_MS;
      if (!kept) this.log(`${entry.name} no longer waits for a slot: it was asked for more than a day ago`);
      return kept;
    });
    this.unsure = new Set(options.prState ? this.queue.filter((entry) => entry.pr) : []);
  }

  /** When a loop last started (ISO 8601); before its first run, when its schedule was added, else a day ago. */
  lastRun(name: string): string {
    const at = this.started[name.toLowerCase()] ?? this.since[name.toLowerCase()];
    return at ?? new Date(this.now() - FIRST_LOOK_BACK_MS).toISOString();
  }

  /** Why scheduled and triggered starts are held for plan usage right now, or null when they may go ahead. */
  held(): string | null {
    return this.options.held?.() ?? null;
  }

  /** Notes that a run of a loop started, however it was started. */
  recordStart(name: string, at: string): void {
    this.started[name.toLowerCase()] = at;
    this.write();
  }

  /** Looks at the schedules now and then every tick. Polled, not timed to the minute, so a machine that slept catches up on waking. */
  start(): void {
    for (const entry of this.unsure) void this.settle(entry);
    this.tick();
    this.timer = setInterval(() => this.tick(), this.options.tickMs ?? TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /**
   * Starts a loop, or queues it behind the runs at work; throws when no loop has that name or its folder is gone.
   * With `pr`, the run gets a new workspace for that pull request, where `PR-URL` is the pull request. A workspace made
   * for the run is nested under `parent`, the workspace that asked for it.
   */
  trigger(name: string, by: string, pr: string | null = null, parent: string | null = null): TriggerOutcome {
    const loop = this.find(name);
    if (loop.enabled === false && by !== BY_HAND) return { outcome: 'skipped', reason: `"${loop.name}" is turned off.` };
    // Refused rather than queued, so a spell of high usage does not build a backlog that all starts once it drops.
    const held = by === BY_HAND ? null : this.held();
    if (held) return { outcome: 'skipped', reason: held };
    let ticket: string | null = null;
    if (pr) {
      if (loop.workspace)
        throw new Error(`"${loop.name}" runs in "${loop.workspace}", so it cannot take a pull request; a run for one gets a workspace of its own.`);
      ticket = this.options.prWorkspace(pr).ticket;
    }
    const busy = this.busy(loop);
    if (busy) return { outcome: 'skipped', reason: busy };
    if (this.queue.some((entry) => entry.name.toLowerCase() === loop.name.toLowerCase() && entry.pr === pr))
      return { outcome: 'skipped', reason: `"${loop.name}"${pr ? ` for ${pr}` : ''} is already waiting for a run to finish.` };
    if (this.workingCount() >= this.options.maxRuns()) {
      this.queue.push({ name: loop.name, by, pr, ticket, parent, at: new Date(this.now()).toISOString() });
      this.write();
      this.log(`${loop.name}${pr ? ` for ${pr}` : ''} waits for a free slot (${by})`);
      return { outcome: 'queued', position: this.queue.length };
    }
    return this.run(loop, by, pr, parent, ticket);
  }

  /** Takes a loop out of the line for a free slot; false when it was not waiting. */
  cancel(name: string): boolean {
    const index = this.queue.findIndex((entry) => entry.name.toLowerCase() === name.trim().toLowerCase());
    if (index < 0) return false;
    this.queue.splice(index, 1);
    this.write();
    this.log(`${name} no longer waits for a slot`);
    return true;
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
        if (!loop.schedule || loop.enabled === false) return [];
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
      while (this.workingCount() < this.options.maxRuns()) {
        // While usage is high only a run started by hand leaves the line; the others keep their place until it drops.
        const held = this.held() !== null;
        const index = this.queue.findIndex((entry) => (!held || entry.by === BY_HAND) && !this.unsure.has(entry));
        if (index < 0) break;
        const [{ name, by, pr, parent, ticket }] = this.queue.splice(index, 1);
        // Before the run starts, so a helper that dies on it does not start it twice.
        this.write();
        try {
          const loop = this.find(name);
          const why = loop.enabled === false && by !== BY_HAND ? 'it is turned off.' : this.busy(loop);
          if (why) this.log(`${loop.name} did not start: ${why}`);
          else this.run(loop, by, pr, parent, ticket);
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
      // Its turn passes while it is off, so turning it on again does not start it at once.
      if (loop.enabled === false) continue;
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

  /** Drops a kept start whose pull request closed meanwhile; one that cannot be asked about goes ahead. */
  private async settle(entry: Waiting): Promise<void> {
    const state = (await this.options.prState?.(entry.pr as string).catch(() => null)) || 'OPEN';
    this.unsure.delete(entry);
    const index = this.queue.indexOf(entry);
    if (index >= 0 && state !== 'OPEN') {
      this.queue.splice(index, 1);
      this.write();
      this.log(`${entry.name} for ${entry.pr} no longer waits for a slot: it is ${state.toLowerCase()}`);
    }
    this.check();
  }

  private run(loop: Loop, by: string, pr: string | null, parent: string | null, ticket: string | null): TriggerOutcome {
    if (pr) {
      const found = this.options.prWorkspace(pr);
      const base = { ...found, ticket: found.ticket ?? ticket };
      const planned = this.options.engine.prepare(loop.name, { prUrl: base.pr, ticket: base.ticket });
      const workspace = this.options.workspaces.create({ ...base, prompt: planned.prompt, parent, loop: loop.name });
      planned.commit(workspace.id);
      this.options.launch(workspace.id);
      this.log(`${loop.name} started for ${pr} in a new workspace, ${workspace.name} (${by})`);
      return { outcome: 'started', workspace: { id: workspace.id, name: workspace.name }, created: true };
    }
    const existing = loop.workspace ? this.options.workspaces.list().find((ws) => ws.name.toLowerCase() === loop.workspace?.toLowerCase()) : undefined;
    if (existing && loop.fresh) {
      const planned = this.options.engine.prepare(loop.name, { prUrl: existing.pr, ticket: existing.ticket });
      planned.commit(existing.id);
      this.options.restart(existing.id, planned.prompt);
      this.log(`${loop.name} started in ${existing.name}, in a new conversation (${by})`);
      return { outcome: 'started', workspace: { id: existing.id, name: existing.name }, created: false };
    }
    if (existing) {
      this.options.engine.start(existing.id, loop.name);
      this.options.launch(existing.id);
      this.log(`${loop.name} started in ${existing.name} (${by})`);
      return { outcome: 'started', workspace: { id: existing.id, name: existing.name }, created: false };
    }
    const cwd = this.options.folder(loop.cwd ?? this.options.defaultCwd());
    if (!cwd) throw new Error(`${loop.cwd ?? this.options.defaultCwd()} is not a folder, so "${loop.name}" has nowhere to start.`);
    const planned = this.options.engine.prepare(loop.name, { prUrl: null, ticket: null });
    const workspace = this.options.workspaces.create({
      name: loop.workspace ?? `${loop.name} ${when(this.now())}`,
      cwd,
      prompt: planned.prompt,
      parent,
      loop: loop.name,
    });
    planned.commit(workspace.id);
    this.options.launch(workspace.id);
    this.log(`${loop.name} started in a new workspace, ${workspace.name} (${by})`);
    return { outcome: 'started', workspace: { id: workspace.id, name: workspace.name }, created: true };
  }

  /**
   * Why a loop cannot start now: the workspace it goes to is still running a loop, or, for a loop that starts a new
   * conversation there, claude is in the middle of something the person may be part of.
   */
  private busy(loop: Loop): string | null {
    if (!loop.workspace) return null;
    const existing = this.options.workspaces.list().find((ws) => ws.name.toLowerCase() === loop.workspace?.toLowerCase());
    if (!existing) return null;
    const run = this.options.engine.runs()[existing.id];
    if (run) return `${existing.name} is still running "${run.loop}".`;
    const status = this.options.status(existing.id);
    // claude's idle nudge, a minute after a turn ends, asks nothing, so a finished run does not hold the next one back.
    const asking = status === 'needs_input' && this.options.waiting(existing.id)?.type !== 'idle_prompt';
    if (loop.fresh && (status === 'working' || asking))
      return `${existing.name} is ${status === 'working' ? 'working' : 'waiting on you'}, so it is not started again.`;
    return null;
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

  private load(): { since: Record<string, string>; started: Record<string, string>; queue: Waiting[] } {
    const kept = (raw: unknown) => {
      const { since, started, queue } = raw as { since?: unknown; started?: unknown; queue?: unknown };
      return { since: times(since), started: times(started), queue: Array.isArray(queue) ? queue.filter(isWaiting) : [] };
    };
    return loadJson(this.options.file, { since: {}, started: {}, queue: [] }, kept, (line) => this.log(line));
  }

  /** Keeps the loops still scheduled, so a removed one starts afresh if it comes back. */
  private save(loops: Loop[]): void {
    const kept = new Set(loops.filter((loop) => loop.schedule).map(key));
    for (const name of Object.keys(this.since)) if (!kept.has(name)) delete this.since[name];
    this.write();
  }

  private write(): void {
    trySaveJson(this.options.file, JSON.stringify({ since: this.since, started: this.started, queue: this.queue }, null, 2), (line) => this.log(line));
  }
}

const key = (loop: Pick<Loop, 'name'>) => loop.name.toLowerCase();

/** The entries of a stored map that are times. */
function times(raw: unknown): Record<string, string> {
  if (typeof raw !== 'object' || raw === null) return {};
  return Object.fromEntries(
    Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && !Number.isNaN(Date.parse(entry[1]))),
  );
}

function isWaiting(value: unknown): value is Waiting {
  if (typeof value !== 'object' || value === null) return false;
  const { name, by, pr, ticket, parent, at } = value as Record<string, unknown>;
  const optional = (field: unknown) => field === null || typeof field === 'string';
  return (
    typeof name === 'string' &&
    typeof by === 'string' &&
    optional(pr) &&
    optional(ticket) &&
    optional(parent) &&
    typeof at === 'string' &&
    !Number.isNaN(Date.parse(at))
  );
}

const pad = (n: number) => String(n).padStart(2, '0');

/** A short local date and time, to tell apart the workspaces one loop makes. */
function when(ms: number): string {
  const date = new Date(ms);
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
