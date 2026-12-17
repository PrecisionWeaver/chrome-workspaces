// Used by the extension bundle — keep this free of Node imports.
import { MAX_PROMPT_LENGTH } from '../protocol/protocol';
import { type ActivityItem, SYSTEM_PROMPT_LABELS } from '../sessions/activity';
import { oneLine } from '../sessions/timeline';
import { type LoopTrigger, parseTriggers } from './loop-triggers';
import { fillPrompt, type PromptValues } from './prompts';
import { describeSchedule, type LoopSchedule, parseSchedule } from './schedule';

/** One message of a loop. A gate is pasted and left for the person to send; any other step is sent for them. */
export interface LoopStep {
  prompt: string;
  gate: boolean;
}

/** A named sequence of messages, each sent to a workspace's claude once the one before it has been answered. */
export interface Loop {
  name: string;
  steps: LoopStep[];
  /** When the loop starts on its own; absent for one that runs only when asked. */
  schedule?: LoopSchedule;
  /** The workspace a triggered run goes to, by name, made when none has it; absent for a new workspace each time. */
  workspace?: string;
  /** Where a workspace made for a triggered run starts; absent for the default directory. */
  cwd?: string;
  /** Each triggered run in `workspace` starts a new conversation there, so a loop that runs often does not build one long one. */
  fresh?: true;
  /** Turned off: neither its schedule, its triggers nor `cw trigger` starts it, only a start by hand. */
  enabled?: false;
  /** The pull request events that start it, each run in a workspace of its own for the PR; never with `workspace`. */
  on?: LoopTrigger[];
}

export const MAX_LOOPS = 30;

const PULL_REQUEST_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/;

/** Whether `url` is a GitHub pull request link, the only kind a run takes. */
export const isPullRequestUrl = (url: string): boolean => PULL_REQUEST_URL.test(url);

/** Whether a loop wants a pull request to run: a step uses `PR-URL`, and it has no workspace of its own, which could not take one. */
export const wantsPullRequest = (loop: Pick<Loop, 'steps' | 'workspace'>): boolean =>
  !loop.workspace && loop.steps.some((step) => /PR-URL(?![\w-])/.test(step.prompt));
export const MAX_LOOP_STEPS = 20;
export const MAX_LOOP_NAME = 60;
export const MAX_WORKSPACE_NAME = 80;
export const MAX_CWD = 1024;

function parseStep(raw: unknown): LoopStep | null {
  // A step with nothing to decide can be written as its text alone.
  const prompt = typeof raw === 'string' ? raw : typeof raw === 'object' && raw !== null ? (raw as { prompt?: unknown }).prompt : undefined;
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > MAX_PROMPT_LENGTH) return null;
  return { prompt: prompt.trim(), gate: typeof raw === 'object' && raw !== null && (raw as { gate?: unknown }).gate === true };
}

/**
 * The loops in a loops file, keeping only well-formed entries, since the file is written by hand. A loop with a step
 * that cannot be read is left out whole: running the rest of it would send messages their author meant to follow another.
 */
export function parseLoops(stored: unknown): Loop[] {
  if (!Array.isArray(stored)) return [];
  const result: Loop[] = [];
  for (const raw of stored) {
    if (typeof raw !== 'object' || raw === null) continue;
    const { name, steps, schedule, workspace, cwd, fresh, enabled, on } = raw as {
      name?: unknown;
      steps?: unknown;
      schedule?: unknown;
      workspace?: unknown;
      cwd?: unknown;
      fresh?: unknown;
      enabled?: unknown;
      on?: unknown;
    };
    if (typeof name !== 'string' || !name.trim() || name.trim().length > MAX_LOOP_NAME) continue;
    if (!Array.isArray(steps) || steps.length === 0 || steps.length > MAX_LOOP_STEPS) continue;
    const parsed = steps.map(parseStep);
    if (parsed.some((step) => step === null)) continue;
    if (result.some((loop) => loop.name.toLowerCase() === name.trim().toLowerCase())) continue;
    // A loop whose trigger settings cannot be read is left out too: it would start at the wrong time, or in the wrong place.
    const when = parseSchedule(schedule);
    if (when === null) continue;
    const where = optionalText(workspace, MAX_WORKSPACE_NAME);
    const dir = optionalText(cwd, MAX_CWD);
    if (where === null || dir === null || (fresh !== undefined && typeof fresh !== 'boolean') || (enabled !== undefined && typeof enabled !== 'boolean'))
      continue;
    // A run for a PR gets a workspace of its own, which a loop that names one could not give it.
    const triggers = parseTriggers(on);
    if (triggers === null || (triggers && where)) continue;
    result.push({
      name: name.trim(),
      steps: parsed as LoopStep[],
      ...(when ? { schedule: when } : {}),
      ...(where ? { workspace: where } : {}),
      ...(dir ? { cwd: dir } : {}),
      ...(fresh === true ? { fresh: true as const } : {}),
      ...(enabled === false ? { enabled: false as const } : {}),
      ...(triggers ? { on: triggers } : {}),
    });
  }
  return result.slice(0, MAX_LOOPS);
}

/** Text that may be left out: undefined when it is, null when it is there but not usable. */
function optionalText(raw: unknown, max: number): string | null | undefined {
  if (raw === undefined) return undefined;
  return typeof raw === 'string' && raw.trim() && raw.trim().length <= max ? raw.trim() : null;
}

/** The loop a person named, case ignored. */
export const findLoop = (loops: readonly Loop[], name: string): Loop | undefined => loops.find((loop) => loop.name.toLowerCase() === name.trim().toLowerCase());

/**
 * Where a run is:
 * - `ready`: the next step goes to the terminal as soon as claude is idle;
 * - `running`: the last step was sent, and claude has yet to finish answering it;
 * - `gate`: the last step was pasted, and waits for the person to send it;
 * - `paused`: the person sent a message of their own, so nothing more is sent until they resume.
 */
export type LoopRunState = 'ready' | 'running' | 'gate' | 'paused';

/** One loop running in one workspace. The steps are a copy taken at the start, placeholders filled, so an edit to the file does not change a run under way. */
export interface LoopRun {
  loop: string;
  steps: LoopStep[];
  /** How many steps have been handed to the terminal, sent or pasted. */
  sent: number;
  state: LoopRunState;
  /** When the last step was handed over (ISO 8601); turns started since are the step's own, or the person's. */
  sentAt: string;
  /** When the run started (ISO 8601); missing on a run saved before it was kept. */
  startedAt?: string;
}

/** Fills a standalone `LAST-RUN` with when the loop last started (ISO 8601), so a step can ask only about what is new since. */
export function fillLastRun(text: string, lastRun: string | null): string {
  return lastRun ? text.replace(/LAST-RUN(?![\w-])/g, () => lastRun) : text;
}

/**
 * A run of `loop`. With `firstSent`, its first step is already on its way, as the first message of a new workspace.
 * `lastRun` fills `LAST-RUN` in its steps.
 */
export function newRun(loop: Loop, values: PromptValues, now: string, firstSent: boolean, lastRun: string | null = null): LoopRun {
  return {
    loop: loop.name,
    steps: loop.steps.map((step) => ({ prompt: fillLastRun(fillPrompt(step.prompt, values), lastRun), gate: step.gate })),
    sent: firstSent ? 1 : 0,
    state: firstSent ? 'running' : 'ready',
    sentAt: now,
    startedAt: now,
  };
}

/** A persisted run, checked before it is trusted to put text in a terminal. */
export function isLoopRun(value: unknown): value is LoopRun {
  if (typeof value !== 'object' || value === null) return false;
  const run = value as Record<string, unknown>;
  return (
    typeof run.loop === 'string' &&
    typeof run.sentAt === 'string' &&
    (run.startedAt === undefined || typeof run.startedAt === 'string') &&
    Array.isArray(run.steps) &&
    run.steps.length > 0 &&
    run.steps.length <= MAX_LOOP_STEPS &&
    run.steps.every((step) => parseStep(step) !== null && typeof (step as LoopStep).gate === 'boolean') &&
    Number.isInteger(run.sent) &&
    (run.sent as number) >= 0 &&
    (run.sent as number) <= run.steps.length &&
    ['ready', 'running', 'gate', 'paused'].includes(run.state as string) &&
    // Running or at a gate means a step went, and the next look reads that step.
    (run.sent !== 0 || (run.state !== 'running' && run.state !== 'gate'))
  );
}

/**
 * The prompts of the turns started since `since`, oldest first, leaving out claude's own plumbing (a subagent
 * reporting back). A turn whose start was not read has an empty prompt.
 */
export function turnPrompts(items: readonly ActivityItem[], since: string): string[] {
  return items.flatMap((item) => (item.kind === 'turn' && item.startedAt >= since && !SYSTEM_PROMPT_LABELS.has(item.prompt) ? [item.prompt] : []));
}

export type LoopAction = 'none' | 'deliver' | 'pause' | 'finish';

/**
 * What a run does next, given whether claude is idle and the prompts of the turns started since its last step
 * (`turnPrompts`). Nothing happens while claude works. A step's turn must have started before the next one goes,
 * so being idle just after a step was handed over, before claude has taken it, does not send the next. A prompt
 * that is not the step's own is the person taking over, which pauses the run; at a gate the first prompt is theirs
 * by design, edited or not, and stands for the step.
 */
export function nextAction(run: LoopRun, idle: boolean, prompts: readonly string[]): LoopAction {
  if (!idle || run.state === 'paused') return 'none';
  const more = run.sent < run.steps.length;
  if (run.state === 'ready') return more ? 'deliver' : 'finish';
  if (prompts.length === 0) return 'none';
  const own = run.state === 'gate' ? prompts[0] : oneLine(run.steps[run.sent - 1].prompt);
  // An unread prompt cannot be told apart, and is taken to be the step's.
  if (prompts.some((prompt) => prompt !== '' && own !== '' && prompt !== own)) return 'pause';
  return more ? 'deliver' : 'finish';
}

/** The run once its next step has been handed to the terminal. */
export function delivered(run: LoopRun, now: string): LoopRun {
  return { ...run, sent: run.sent + 1, state: run.steps[run.sent].gate ? 'gate' : 'running', sentAt: now };
}

/** What a run that waits on the person is waiting for, in a sentence; null for one that is not waiting on them. */
export function describeRunWait(run: LoopRun): string | null {
  const place = `step ${run.sent} of ${run.steps.length}`;
  if (run.state === 'gate')
    return `Loop "${run.loop}" is at a gate, ${place}: press Enter in the terminal to send "${oneLine(run.steps[run.sent - 1].prompt)}".`;
  if (run.state === 'paused') return `Loop "${run.loop}" paused after ${place}, because you sent a message of your own. Resume or stop it.`;
  return null;
}

/** A loop in a few words: how many steps, where it stops for the person, and when it starts on its own. */
export function loopOutline(loop: Pick<Loop, 'steps' | 'schedule'>): string {
  const count = `${loop.steps.length} step${loop.steps.length === 1 ? '' : 's'}`;
  const gates = loop.steps.flatMap((step, index) => (step.gate ? [index + 1] : []));
  const stops = gates.length === 0 ? 'no gate' : `${gates.length === 1 ? 'gate' : 'gates'} at ${gates.join(' and ')}`;
  return `${count}, ${stops}${loop.schedule ? `, ${describeSchedule(loop.schedule)}` : ''}`;
}

/** Where a run is, in a line, for the strip above the terminal. */
export function describeRun(run: LoopRun): string {
  const total = run.steps.length;
  switch (run.state) {
    case 'ready':
      return `Step ${run.sent + 1} of ${total} goes when Claude is idle`;
    case 'running':
      return `Step ${run.sent} of ${total} is with Claude`;
    case 'gate':
      return `Step ${run.sent} of ${total} is yours to send: press Enter`;
    case 'paused':
      return `Paused after step ${run.sent} of ${total}: you sent a message of your own`;
  }
}

/** The step a run is on, counting from 1: the one with Claude or at a gate, the next one to go, or the last sent before a pause. */
export function runStep(run: LoopRun): number {
  return run.state === 'ready' ? run.sent + 1 : run.sent;
}

/** Each step's place in a run: behind it, the one in hand, or still to come. */
export function stepPlaces(run: LoopRun): ('done' | 'current' | 'pending')[] {
  const inHand = run.state === 'running' || run.state === 'gate' ? run.sent - 1 : -1;
  return run.steps.map((_, index) => (index === inHand ? 'current' : index < run.sent ? 'done' : 'pending'));
}
