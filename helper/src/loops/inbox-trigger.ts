import { readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { errorMessage } from '../../../shared/protocol/errors';
import type { Loop } from '../../../shared/workspaces/loops';
import type { TriggerOutcome } from './scheduler';

/** What a run started by a file in a loop's inbox is logged as, beside `panel` and `schedule`. */
export const BY_INBOX = 'inbox';

export interface InboxTriggerOptions {
  loops: () => Loop[];
  /** The folder a loop names, `~` expanded; null when it is not a folder. */
  folder: (path: string) => string | null;
  /** Starts the loop, as `cw trigger` does. */
  trigger: (loop: string) => TriggerOutcome;
  log: (line: string) => void;
  /** How often the inboxes are looked at. */
  tickMs?: number;
}

const TICK_MS = 15_000;

/** The files waiting in an inbox: not folders, and not the hidden or temporary files a sync client writes while one arrives. */
function arrivals(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !/^[.~]/.test(entry.name) && !/\.(tmp|partial|download)$/i.test(entry.name))
    .map((entry) => entry.name);
}

/** When a file was last written; null when it is gone. */
function writtenAt(path: string): number | null {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * Starts a loop when a file lands in its `inbox`, for something that cannot reach the helper but can write to a synced
 * folder, like a Power Automate flow writing to OneDrive. A file is only a knock: neither its name nor what it holds
 * reaches the run. Files that arrive together start one run. They are removed once the run starts or takes its place
 * in line, and kept while it is skipped (its workspace busy, plan usage high), so the knock is answered once it can be.
 * A turned-off loop's files are removed unanswered, as a schedule's turn passes while it is off. A file that cannot be
 * removed is answered once, until it is written again.
 */
export class InboxTrigger {
  private timer: NodeJS.Timeout | undefined;
  /** The last thing said about each loop's inbox, so a reason that holds for many ticks is logged once. */
  private readonly said = new Map<string, string>();

  /** Files answered but still there, as they could not be removed, by path with when each was written. */
  private readonly left = new Map<string, number>();

  constructor(private readonly options: InboxTriggerOptions) {}

  start(): void {
    this.check();
    this.timer = setInterval(() => this.check(), this.options.tickMs ?? TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  check(): void {
    let loops: Loop[];
    try {
      loops = this.options.loops();
    } catch {
      // The scheduler already says when the loops file cannot be read.
      return;
    }
    for (const loop of loops) if (loop.inbox) this.look(loop, loop.inbox);
  }

  private look(loop: Loop, inbox: string): void {
    const dir = this.options.folder(inbox);
    if (!dir) {
      this.say(loop, `${inbox} is not a folder, so nothing in it starts the loop`);
      return;
    }
    let files: string[];
    try {
      files = arrivals(dir).filter((file) => !this.answered(join(dir, file)));
    } catch (error) {
      this.say(loop, `could not read ${inbox}: ${errorMessage(error)}`);
      return;
    }
    if (files.length === 0) {
      this.said.delete(loop.name);
      return;
    }
    if (loop.enabled === false) {
      this.clear(dir, files);
      this.say(loop, `${files.length} file${files.length === 1 ? '' : 's'} removed: the loop is turned off`, true);
      return;
    }
    let outcome: TriggerOutcome;
    try {
      outcome = this.options.trigger(loop.name);
    } catch (error) {
      this.say(loop, `not started: ${errorMessage(error)}`);
      return;
    }
    if (outcome.outcome === 'skipped') {
      this.say(loop, `waits: ${outcome.reason}`);
      return;
    }
    this.clear(dir, files);
    this.say(
      loop,
      outcome.outcome === 'started'
        ? `started in ${outcome.created ? 'a new workspace, ' : ''}${outcome.workspace.name}`
        : `waits for a free slot (${outcome.position} in line)`,
      true,
    );
  }

  private clear(dir: string, files: string[]): void {
    for (const file of files) {
      try {
        rmSync(join(dir, file), { force: true });
      } catch (error) {
        const written = writtenAt(join(dir, file));
        if (written !== null) this.left.set(join(dir, file), written);
        this.options.log(`loop inbox: could not remove ${file}: ${errorMessage(error)}`);
      }
    }
  }

  /** Whether a file is one already answered that could not be removed; removing it is tried again, quietly. */
  private answered(path: string): boolean {
    const written = this.left.get(path);
    if (written === undefined) return false;
    if (written !== writtenAt(path)) {
      this.left.delete(path);
      return false;
    }
    try {
      rmSync(path, { force: true });
      this.left.delete(path);
    } catch {
      // Said when it was answered.
    }
    return true;
  }

  /** Logs a line about a loop's inbox, unless it is what was said last; `always` for an event rather than a state. */
  private say(loop: Loop, line: string, always = false): void {
    if (!always && this.said.get(loop.name) === line) return;
    this.said.set(loop.name, line);
    this.options.log(`loop inbox: ${loop.name} ${line}`);
  }
}
