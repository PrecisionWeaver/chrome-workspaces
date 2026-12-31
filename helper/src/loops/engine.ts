import { errorMessage } from '../../../shared/protocol/errors';
import type { Workspace, WorkspaceStatus } from '../../../shared/protocol/workspace';
import type { ActivityItem } from '../../../shared/sessions/activity';
import type { LoopRunOutcome } from '../../../shared/workspaces/loop-history';
import {
  carriedOn,
  delivered,
  findLoop,
  isLoopRun,
  isPassingError,
  lastTurnUnfinished,
  type Loop,
  type LoopAction,
  type LoopRun,
  newRun,
  noLongerWaiting,
  nextAction,
  passed,
  retried,
  retryLater,
  type StepCheck,
  turnPrompts,
  wantsCheck,
} from '../../../shared/workspaces/loops';
import type { CheckResult } from './check-command';
import type { PromptValues } from '../../../shared/workspaces/prompts';
import { asPaste } from '../pty/paste';
import { loadJson, trySaveJson } from '../store/json-file';

/** What the control hub and the HTTP API ask of the loops. */
export interface LoopService {
  /** The loops in the loops file; throws when it cannot be read. */
  list(): Loop[];
  /** Every run, by workspace id. */
  runs(): Record<string, LoopRun>;
  get(id: string): LoopRun | undefined;
  /** Starts a loop in an existing workspace, from its first step; throws with the reason when it cannot. */
  start(id: string, name: string): LoopRun;
  /**
   * A loop for a workspace about to be made: its first step, to be the workspace's first message, and `commit`
   * to call with the new workspace's id. The prompt is null when the first step is a gate, which is pasted once
   * claude is up like any other gate, never sent. Throws when no loop has that name.
   */
  prepare(name: string, values: PromptValues): { prompt: string | null; commit(id: string): void };
  /** Ends a run; false when the workspace has none. */
  stop(id: string): boolean;
  /** Carries a paused run on; false when the workspace has no paused run. */
  resume(id: string): boolean;
  /** Presses Enter on the gate step a run has pasted, for a person who approves it from elsewhere; false when no run waits at a gate there. */
  approve(id: string): boolean;
  /** Sends text to a workspace's claude as a message: pasted, then Enter. False when it has no running terminal. */
  submit(id: string, text: string): boolean;
}

export interface LoopEngineOptions {
  /** Where runs are kept, so a helper restart does not lose them. */
  file: string;
  loops: () => Loop[];
  workspace: (id: string) => Pick<Workspace, 'pr' | 'ticket'> | undefined;
  /** The status claude's hooks report, not the one shown, which a waiting run changes. */
  status: (id: string) => WorkspaceStatus;
  /** The recent turns of the workspace's claude; null when it has no session. */
  activity: (id: string) => ActivityItem[] | null;
  /** The kind of API error that ended claude's turn there, until it goes on; null without one. */
  error?: (id: string) => string | null;
  /** When the workspace's claude last started (ISO 8601): what was pasted before it, and not sent, is gone. */
  claudeStartedAt?: (id: string) => string | null;
  /** Whether the person stopped claude themselves (Esc) after `since` (ISO 8601), with nothing done since. */
  stoppedByHand?: (id: string, since: string) => boolean;
  terminal: (id: string) => { write(data: string): void; readonly exited: boolean } | undefined;
  /** Called after a run starts, moves on or ends. */
  onChange: () => void;
  /** When a loop last started (ISO 8601), to fill `LAST-RUN` in its steps. */
  lastRun?: (name: string) => string | null;
  /** Told when a run of a loop starts, so the next one knows. */
  onStart?: (name: string, at: string) => void;
  /** Told when a run ends, before it is dropped, so it can be kept in the loop's history. */
  onEnd?: (id: string, run: LoopRun, outcome: LoopRunOutcome) => void;
  /** Runs a repeating step's check command for a workspace, in the folder its claude is in. */
  runCommand?: (id: string, command: string) => Promise<CheckResult>;
  /** Claude's newest reply in the workspace since `since` (ISO 8601), for a check on a word in it; null when there is none. */
  reply?: (id: string, since: string) => string | null;
  /** How long claude must stay idle before the next step goes. */
  settleMs?: number;
  /** How long after pasting a step Enter is pressed. */
  submitDelayMs?: number;
  now?: () => number;
  log?: (line: string) => void;
}

// claude can go idle for a moment between a background subagent finishing and its report starting the next turn.
const SETTLE_MS = 2000;
// Enter in the same write as a paste is read as part of the pasted text.
const SUBMIT_DELAY_MS = 300;

/**
 * Runs loops: when a workspace's claude finishes a turn, hands the next step of its run to the terminal. A step is
 * sent for the person, and comes from their loops file alone; a gate is pasted and left for them. The engine is also
 * where text a holder of the API token asks to send is typed (`submit`), so pasting then pressing Enter lives in one place.
 */
export class LoopEngine implements LoopService {
  private readonly active = new Map<string, LoopRun>();
  private readonly idleSince = new Map<string, number>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  /** Runs that had a step with claude when the helper last stopped, which ended their terminals; each is dropped once it moves on. */
  private readonly restarted = new Set<string>();
  private readonly settleMs: number;
  private readonly submitDelayMs: number;
  private readonly now: () => number;

  constructor(private readonly options: LoopEngineOptions) {
    this.settleMs = options.settleMs ?? SETTLE_MS;
    this.submitDelayMs = options.submitDelayMs ?? SUBMIT_DELAY_MS;
    this.now = options.now ?? Date.now;
    for (const [id, run] of Object.entries(this.load())) {
      this.active.set(id, run);
      if (run.state === 'running') this.restarted.add(id);
    }
  }

  list(): Loop[] {
    return this.options.loops();
  }

  runs(): Record<string, LoopRun> {
    return Object.fromEntries(this.active);
  }

  get(id: string): LoopRun | undefined {
    return this.active.get(id);
  }

  start(id: string, name: string): LoopRun {
    const workspace = this.options.workspace(id);
    if (!workspace) throw new Error('No such workspace.');
    const running = this.active.get(id);
    if (running) throw new Error(`This workspace is already running the loop "${running.loop}". Stop it first.`);
    const loop = this.find(name);
    const run = newRun(loop, { prUrl: workspace.pr, ticket: workspace.ticket }, this.stamp(), false, this.options.lastRun?.(loop.name) ?? null);
    this.options.onStart?.(loop.name, run.sentAt);
    this.set(id, run);
    this.look(id);
    return run;
  }

  prepare(name: string, values: PromptValues): { prompt: string | null; commit(id: string): void } {
    const loop = this.find(name);
    // A first message is sent, so a gate cannot be one.
    const first = !loop.steps[0].gate;
    const run = newRun(loop, values, this.stamp(), first, this.options.lastRun?.(loop.name) ?? null);
    return {
      prompt: first ? run.steps[0].prompt : null,
      commit: (id) => {
        // Stamped again, since making the workspace (a worktree, say) can take a while.
        const at = this.stamp();
        this.options.onStart?.(loop.name, at);
        this.set(id, { ...run, sentAt: at, startedAt: at });
      },
    };
  }

  stop(id: string): boolean {
    const run = this.active.get(id);
    if (!run) return false;
    this.end(id, run, 'stopped');
    return true;
  }

  resume(id: string): boolean {
    const run = this.active.get(id);
    if (run?.state !== 'paused') return false;
    // A step that was cut off goes again before the next one does.
    this.set(id, { ...run, state: run.cutOff ? 'running' : 'ready', sentAt: this.stamp() });
    this.look(id);
    return true;
  }

  approve(id: string): boolean {
    const terminal = this.options.terminal(id);
    if (this.active.get(id)?.state !== 'gate' || !terminal || terminal.exited) return false;
    terminal.write('\r');
    return true;
  }

  submit(id: string, text: string): boolean {
    const terminal = this.options.terminal(id);
    if (!terminal || terminal.exited) return false;
    this.type(terminal, text, true);
    return true;
  }

  /** Looks at every run again; called whenever a session's status may have changed, or a workspace has gone. */
  check(): void {
    for (const id of [...this.active.keys()]) this.look(id);
  }

  /** Stops the timers, for a helper that is shutting down; the runs stay on disk. */
  close(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private find(name: string): Loop {
    const loop = findLoop(this.options.loops(), name);
    if (!loop) throw new Error(`No loop is called "${name.trim()}".`);
    return loop;
  }

  private stamp(): string {
    return new Date(this.now()).toISOString();
  }

  private look(id: string): void {
    const run = this.active.get(id);
    if (!run) return;
    // An archived workspace takes its run with it.
    if (!this.options.workspace(id)) {
      this.end(id, run, 'removed');
      return;
    }
    if (this.options.status(id) !== 'idle') {
      this.unsettle(id);
      this.waitOutError(id, run);
      return;
    }
    const now = this.now();
    const since = this.idleSince.get(id);
    if (since === undefined) {
      this.idleSince.set(id, now);
      this.lookIn(id, this.settleMs);
      return;
    }
    // A timer can fire a moment before the clock says its time is up; with none pending, nothing else would look again.
    if (now - since < this.settleMs) {
      if (!this.timers.has(id)) this.lookIn(id, this.settleMs - (now - since));
      return;
    }
    if (run.state === 'running' && run.cutOff) {
      this.carryOn(id, run);
      return;
    }
    const action = this.nextFor(id, run);
    if (action === 'none' && run.state === 'gate') this.pasteAgain(id, run);
    // An idle claude has not always done the step: it reads the same once started again in the middle of one.
    if ((action === 'deliver' || action === 'finish') && run.state !== 'ready' && lastTurnUnfinished(this.options.activity(id) ?? [], run.sentAt)) {
      // The helper's own restart did it, so the run goes on by itself; a claude restarted by hand may have been stopped on purpose.
      if (run.state === 'running' && this.restarted.has(id) && !this.options.stoppedByHand?.(id, run.sentAt)) this.carryOn(id, run);
      else {
        this.log(`${run.loop} paused in ${id}: step ${run.sent} was cut off`);
        this.set(id, { ...run, state: 'paused', cutOff: true });
      }
      return;
    }
    // A repeating step's turn is over: it moves on only once its check passes.
    if ((action === 'deliver' || action === 'finish') && wantsCheck(run)) {
      this.verify(id, run);
      return;
    }
    switch (action) {
      case 'deliver':
        this.deliver(id, run);
        break;
      case 'pause':
        this.pause(id, run);
        break;
      case 'finish':
        this.log(`${run.loop} finished in ${id}`);
        this.end(id, run, 'finished');
        break;
    }
  }

  /** What the run does next if claude is idle, going by the prompts it has been sent since the step. */
  private nextFor(id: string, run: LoopRun): LoopAction {
    return nextAction(run, true, turnPrompts(this.options.activity(id) ?? [], run.sentAt));
  }

  private pause(id: string, run: LoopRun): void {
    this.log(`${run.loop} paused in ${id}: a message that is not the loop's was sent`);
    this.set(id, { ...noLongerWaiting(run), state: 'paused' });
  }

  private deliver(id: string, run: LoopRun): void {
    const terminal = this.options.terminal(id);
    // Nothing to type into until the workspace is opened; its claude starting is a status change, which looks again.
    if (!terminal || terminal.exited) return;
    const step = run.steps[run.sent];
    // Stamped before the write, so the turn the step starts is not taken for an earlier one.
    const at = this.stamp();
    this.type(terminal, step.prompt, !step.gate);
    this.log(`${run.loop} step ${run.sent + 1} of ${run.steps.length} ${step.gate ? 'pasted into' : 'sent to'} ${id}`);
    // The next step waits for claude to be idle afresh.
    this.unsettle(id);
    this.set(id, delivered(run, at));
  }

  /** Sends a step that a passing error ended again after a while, a few times over; then the error is left for the person. */
  private waitOutError(id: string, run: LoopRun): void {
    // Only an error of the claude that is up now: one from before a restart would have the step typed into a claude still starting.
    const error = this.options.status(id) === 'needs_input' ? (this.options.error?.(id) ?? null) : null;
    if (run.state !== 'running' || !isPassingError(error)) {
      if (run.retryAt) this.set(id, noLongerWaiting(run));
      return;
    }
    const sent = turnPrompts(this.options.activity(id) ?? [], run.sentAt);
    // The step has just gone again, and claude has yet to take it.
    if (run.retryAt && run.retryAt <= run.sentAt && sent.length === 0) return;
    if (this.nextFor(id, run) === 'pause') {
      this.pause(id, run);
      return;
    }
    const now = this.now();
    if (run.retryAt && run.retryAt > run.sentAt) {
      const left = Date.parse(run.retryAt) - now;
      if (left > 0) this.lookIn(id, left);
      else this.carryOn(id, run);
      return;
    }
    const next = retryLater(run, now);
    if (!next) {
      // Every try is used: the error is the person's now.
      if (run.retryAt) this.set(id, noLongerWaiting(run));
      return;
    }
    const at = Date.parse(next.retryAt as string);
    this.log(`${run.loop} step ${run.sent} of ${run.steps.length} hit an error in ${id}; it goes again at ${new Date(at).toLocaleTimeString()}`);
    this.lookIn(id, at - now);
    this.set(id, next);
  }

  /** Hands over the step claude was cut off in again. */
  private carryOn(id: string, run: LoopRun): void {
    const terminal = this.options.terminal(id);
    if (!terminal || terminal.exited) return;
    const next = carriedOn(run, this.stamp());
    this.type(terminal, next.sentPrompt as string, true);
    this.log(`${run.loop} step ${run.sent} of ${run.steps.length} was cut off in ${id}, and sent again`);
    this.unsettle(id);
    this.set(id, next);
  }

  /** Pastes a gate's step again when claude has started since, which emptied its input. */
  private pasteAgain(id: string, run: LoopRun): void {
    const started = this.options.claudeStartedAt?.(id);
    const terminal = this.options.terminal(id);
    if (!started || started <= run.sentAt || !terminal || terminal.exited) return;
    this.type(terminal, run.sentPrompt ?? run.steps[run.sent - 1].prompt, false);
    this.log(`${run.loop} step ${run.sent} of ${run.steps.length} pasted into ${id} again`);
    this.set(id, { ...run, sentAt: this.stamp() });
  }

  /** Checks the step in hand; the run waits as `checking` until the answer, which is dropped if the run changed meanwhile. */
  private verify(id: string, run: LoopRun): void {
    const checking: LoopRun = { ...run, state: 'checking' };
    this.unsettle(id);
    this.set(id, checking);
    this.log(`${run.loop} checking step ${run.sent} of ${run.steps.length} in ${id}`);
    void this.evaluate(id, run.steps[run.sent - 1].until as StepCheck, run.sentAt).then((result) => {
      if (this.active.get(id) !== checking) return;
      // A check can run for minutes, and the person may have taken over meanwhile.
      if (this.nextFor(id, run) === 'pause') {
        this.pause(id, run);
        return;
      }
      // Claude is busy, or asking something that a retry's Enter would answer: the step is checked again once it is idle.
      if (this.options.status(id) !== 'idle') {
        this.set(id, run);
        return;
      }
      if (result.ok) {
        const next = passed(run, this.stamp());
        this.log(`${run.loop} step ${run.sent} passed its check in ${id}`);
        if (!next) {
          this.log(`${run.loop} finished in ${id}`);
          this.end(id, run, 'finished');
          return;
        }
        this.set(id, next);
        this.look(id);
        return;
      }
      this.retry(id, run, result.output);
    });
  }

  /** Whether a step's check passes: the word in Claude's reply since the round went, then the command. */
  private async evaluate(id: string, check: StepCheck, since: string): Promise<CheckResult> {
    if (check.reply && !(this.options.reply?.(id, since) ?? '').includes(check.reply))
      return { ok: false, output: `Your last reply did not include "${check.reply}".` };
    if (!check.command) return { ok: true, output: '' };
    if (!this.options.runCommand) return { ok: false, output: `\`${check.command}\` could not be run here.` };
    try {
      return await this.options.runCommand(id, check.command);
    } catch (error) {
      return { ok: false, output: `could not run \`${check.command}\`: ${errorMessage(error)}` };
    }
  }

  /** Hands the failed step over again with what failed; on its last round it is pasted and left as a gate. */
  private retry(id: string, run: LoopRun, failure: string): void {
    const terminal = this.options.terminal(id);
    // With no terminal to type into, the run waits as it was, and is checked again once its claude is idle.
    if (!terminal || terminal.exited) {
      this.set(id, run);
      return;
    }
    const next = retried(run, failure, this.stamp());
    this.type(terminal, next.sentPrompt as string, next.state !== 'gate');
    this.log(
      `${run.loop} step ${run.sent} failed its check in ${id}; ${next.state === 'gate' ? `left for you after ${next.round} rounds` : `round ${next.round} sent`}`,
    );
    this.unsettle(id);
    this.set(id, next);
  }

  /** Pastes text, and presses Enter after it when it is to be sent. */
  private type(terminal: { write(data: string): void }, text: string, enter: boolean): void {
    terminal.write(asPaste(text));
    if (enter) setTimeout(() => terminal.write('\r'), this.submitDelayMs).unref();
  }

  private lookIn(id: string, ms: number): void {
    const timer = setTimeout(() => {
      this.timers.delete(id);
      this.look(id);
    }, ms);
    timer.unref();
    this.timers.set(id, timer);
  }

  private unsettle(id: string): void {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    this.idleSince.delete(id);
  }

  private set(id: string, run: LoopRun): void {
    this.restarted.delete(id);
    this.active.set(id, run);
    this.changed();
  }

  private end(id: string, run: LoopRun, outcome: LoopRunOutcome): void {
    try {
      this.options.onEnd?.(id, run, outcome);
    } catch (error) {
      // Keeping the run in its history must not keep it running.
      this.log(`could not keep the run in ${id}: ${errorMessage(error)}`);
    }
    this.drop(id);
  }

  private drop(id: string): void {
    this.unsettle(id);
    this.restarted.delete(id);
    this.active.delete(id);
    this.changed();
  }

  private changed(): void {
    this.save();
    this.options.onChange();
  }

  private log(line: string): void {
    this.options.log?.(`loop: ${line}`);
  }

  private load(): Record<string, LoopRun> {
    const kept = (raw: unknown): Record<string, LoopRun> =>
      Object.fromEntries(
        Object.entries((raw as { runs?: unknown }).runs ?? {})
          .filter((entry): entry is [string, LoopRun] => isLoopRun(entry[1]))
          // A check the helper stopped in the middle of is made again, once claude is next idle.
          .map(([id, run]) => [id, run.state === 'checking' ? { ...run, state: 'running' as const } : run]),
      );
    return loadJson(this.options.file, {}, kept, (line) => this.log(line));
  }

  private save(): void {
    trySaveJson(this.options.file, JSON.stringify({ runs: this.runs() }, null, 2), (line) => this.log(line));
  }
}
