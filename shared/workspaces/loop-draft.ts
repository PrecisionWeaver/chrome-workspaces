// Used by the extension bundle — keep this free of Node imports.
import { MAX_PROMPT_LENGTH } from '../protocol/protocol';
import type { LoopHistory } from './loop-history';
import { isRepoName, type LoopTrigger, TRIGGER_EVENTS, type TriggerEvent } from './loop-triggers';
import { type Loop, type LoopStep, MAX_CWD, MAX_LOOP_NAME, MAX_LOOP_STEPS, MAX_ROUNDS, MAX_WORKSPACE_NAME, parseLoops, type StepCheck } from './loops';
import { MAX_EVERY_MINUTES, MAX_TIMES, MIN_EVERY_MINUTES, type LoopSchedule } from './schedule';

/** A loop as the loops file holds it, which is what the Loops view writes. */
export interface LoopEntry {
  name: string;
  steps: (string | { prompt: string; gate: true } | { prompt: string; until: StepCheck; rounds: number })[];
  schedule?: { every: string } | { at: string[]; days: string | string[] };
  workspace?: string;
  cwd?: string;
  fresh?: true;
  enabled?: false;
  on?: LoopTrigger[];
  inbox?: string;
}

export type IntervalUnit = 'm' | 'h' | 'd';

/** A schedule as the form edits it. */
export type ScheduleDraft = { kind: 'none' } | { kind: 'every'; amount: number; unit: IntervalUnit } | { kind: 'at'; times: string[]; days: number[] };

/** A loop as the form edits it: every field present, blanks for what is left out. */
export interface LoopDraft {
  name: string;
  steps: LoopStep[];
  schedule: ScheduleDraft;
  workspace: string;
  cwd: string;
  fresh: boolean;
  enabled: boolean;
  /** One per event, in `TRIGGER_EVENTS` order: whether it starts the loop, and its repos as typed. */
  triggers: TriggerDraft[];
  inbox: string;
}

/** A pull request event as the form edits it. */
export interface TriggerDraft {
  event: TriggerEvent;
  on: boolean;
  repos: string;
}

/** The loops file as the Loops view shows it. */
export interface LoopsEdit {
  path: string;
  loops: Loop[];
  /** What the file held when read, so a save does not overwrite an edit made by hand since. */
  version: string;
  /** Entries in the file that cannot be read, which the helper leaves out. */
  skipped: number;
  /** When each scheduled loop next starts (ISO 8601), by name. */
  next: Record<string, string>;
  /** Loops waiting for a free slot, first to start first. */
  queued: string[];
  /** The runs that have ended, newest first, by loop name in lower case. */
  history: LoopHistory;
  /** The repos in `repoDirs` with a folder, which a loop's pull request triggers can watch. */
  repos?: string[];
  /** Why scheduled and triggered runs are held for plan usage, a sentence; null or absent when they are not. */
  held?: string | null;
}

export const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const WEEKDAYS = [1, 2, 3, 4, 5];
const UNIT_MINUTES: Record<IntervalUnit, number> = { m: 1, h: 60, d: 24 * 60 };
const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;

export function emptyDraft(): LoopDraft {
  return {
    name: '',
    steps: [{ prompt: '', gate: false }],
    schedule: { kind: 'none' },
    workspace: '',
    cwd: '',
    fresh: false,
    enabled: true,
    triggers: triggerDrafts(undefined),
    inbox: '',
  };
}

/** A row for every event, filled from the loop's own triggers. */
function triggerDrafts(on: readonly LoopTrigger[] | undefined): TriggerDraft[] {
  return TRIGGER_EVENTS.map((event) => {
    const trigger = on?.find((each) => each.event === event);
    return { event, on: trigger !== undefined, repos: trigger?.repos.join(', ') ?? '' };
  });
}

const splitRepos = (text: string): string[] => text.split(/[,\s]+/).filter(Boolean);

function scheduleDraft(schedule: LoopSchedule | undefined): ScheduleDraft {
  if (!schedule) return { kind: 'none' };
  if ('every' in schedule) {
    const unit: IntervalUnit = schedule.every % UNIT_MINUTES.d === 0 ? 'd' : schedule.every % UNIT_MINUTES.h === 0 ? 'h' : 'm';
    return { kind: 'every', amount: schedule.every / UNIT_MINUTES[unit], unit };
  }
  return { kind: 'at', times: [...schedule.at], days: [...schedule.days] };
}

export function draftFromLoop(loop: Loop): LoopDraft {
  return {
    name: loop.name,
    steps: loop.steps.map((step) => ({ ...step })),
    schedule: scheduleDraft(loop.schedule),
    workspace: loop.workspace ?? '',
    cwd: loop.cwd ?? '',
    fresh: loop.fresh === true,
    enabled: loop.enabled !== false,
    triggers: triggerDrafts(loop.on),
    inbox: loop.inbox ?? '',
  };
}

function days(picked: number[]): string | string[] {
  const sorted = [...new Set(picked)].sort();
  if (sorted.length === 7) return 'daily';
  if (sorted.join() === WEEKDAYS.join()) return 'weekdays';
  return sorted.map((day) => DAY_NAMES[day]);
}

/** The entry the loops file gets for a draft. Blanks are left out, and a step without a gate is written as its text. */
export function entryFromDraft(draft: LoopDraft): LoopEntry {
  const { schedule } = draft;
  const workspace = draft.workspace.trim();
  const cwd = draft.cwd.trim();
  const inbox = draft.inbox.trim();
  const on = draft.triggers.filter((trigger) => trigger.on).map(({ event, repos }) => ({ event, repos: splitRepos(repos) }));
  return {
    name: draft.name.trim(),
    steps: draft.steps.map((step) => {
      if (step.gate) return { prompt: step.prompt.trim(), gate: true as const };
      const command = step.until?.command?.trim();
      const reply = step.until?.reply?.trim();
      if (!step.until) return step.prompt.trim();
      return { prompt: step.prompt.trim(), until: { ...(command ? { command } : {}), ...(reply ? { reply } : {}) }, rounds: step.rounds ?? 5 };
    }),
    ...(schedule.kind === 'every' ? { schedule: { every: `${schedule.amount}${schedule.unit}` } } : {}),
    ...(schedule.kind === 'at' ? { schedule: { at: schedule.times.map((time) => time.trim()), days: days(schedule.days) } } : {}),
    ...(workspace ? { workspace } : {}),
    ...(cwd ? { cwd } : {}),
    ...(draft.fresh && workspace ? { fresh: true as const } : {}),
    ...(draft.enabled ? {} : { enabled: false as const }),
    ...(on.length ? { on } : {}),
    ...(inbox ? { inbox } : {}),
  };
}

const EVENT_NAMES: Record<TriggerEvent, string> = { 'review-requested': 'review requests', 'new-pr': 'new PRs', 'ci-failed': 'failing checks' };

/** What is wrong with a draft's pull request triggers; `folders` (the repos with a folder) is checked only when known. */
function triggerProblems(draft: LoopDraft, folders: readonly string[] | undefined): string[] {
  const problems: string[] = [];
  const on = draft.triggers.filter((trigger) => trigger.on);
  if (on.length && draft.workspace.trim()) problems.push('A loop started for pull requests gets a workspace for each one; leave Workspace empty.');
  const known = folders && new Set(folders.map((repo) => repo.toLowerCase()));
  for (const trigger of on) {
    const repos = splitRepos(trigger.repos);
    if (repos.length === 0) problems.push(`List the repos to watch for ${EVENT_NAMES[trigger.event]}.`);
    else if (!repos.every(isRepoName)) problems.push('Write each repo as owner/name, like acme/app.');
    else if (known)
      for (const repo of repos)
        if (!known.has(repo.toLowerCase())) problems.push(`${repo} has no folder in repoDirs, so a run for its PRs has nowhere to start.`);
  }
  return [...new Set(problems)];
}

/** A copy of a loop under a name no other loop has: "Name copy", then "Name copy 2". */
export function copyName(name: string, taken: readonly string[]): string {
  const used = new Set(taken.map((other) => other.toLowerCase()));
  const base = `${name} copy`.slice(0, MAX_LOOP_NAME);
  if (!used.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) {
    const next = `${name.slice(0, MAX_LOOP_NAME - ` copy ${n}`.length)} copy ${n}`;
    if (!used.has(next.toLowerCase())) return next;
  }
}

/**
 * What stops a draft from being saved, in words for the form; empty when it can be. `others` are the names of the
 * other loops, which it may not share.
 */
export function draftProblems(draft: LoopDraft, others: readonly string[], folders?: readonly string[]): string[] {
  const problems: string[] = [];
  const name = draft.name.trim();
  if (!name) problems.push('Give the loop a name.');
  else if (name.length > MAX_LOOP_NAME) problems.push(`The name is longer than ${MAX_LOOP_NAME} characters.`);
  else if (others.some((other) => other.toLowerCase() === name.toLowerCase())) problems.push(`Another loop is already called "${name}".`);
  if (draft.steps.length === 0) problems.push('Add a step.');
  if (draft.steps.length > MAX_LOOP_STEPS) problems.push(`A loop has at most ${MAX_LOOP_STEPS} steps.`);
  draft.steps.forEach((step, index) => {
    if (!step.prompt.trim()) problems.push(`Step ${index + 1} is empty.`);
    else if (step.prompt.length > MAX_PROMPT_LENGTH) problems.push(`Step ${index + 1} is longer than ${MAX_PROMPT_LENGTH} characters.`);
    if (!step.until) return;
    if (step.gate) problems.push(`Step ${index + 1} waits for you, so it cannot also repeat on its own.`);
    if (!step.until.command?.trim() && !step.until.reply?.trim()) problems.push(`Step ${index + 1} repeats until… what? Give it a command, a word, or both.`);
    const rounds = step.rounds ?? 5;
    if (!Number.isInteger(rounds) || rounds < 1 || rounds > MAX_ROUNDS) problems.push(`Step ${index + 1} can repeat 1 to ${MAX_ROUNDS} times.`);
  });
  const { schedule } = draft;
  if (schedule.kind === 'every') {
    const minutes = schedule.amount * UNIT_MINUTES[schedule.unit];
    if (!Number.isInteger(schedule.amount) || minutes < MIN_EVERY_MINUTES || minutes > MAX_EVERY_MINUTES)
      problems.push(`Repeat every ${MIN_EVERY_MINUTES} minutes at the most often, and every 7 days at the least.`);
  }
  if (schedule.kind === 'at') {
    if (schedule.times.length === 0) problems.push('Add a time of day.');
    if (schedule.times.length > MAX_TIMES) problems.push(`A loop starts at most ${MAX_TIMES} times a day.`);
    if (schedule.times.some((time) => !TIME.test(time.trim()))) problems.push('Write each time as HH:MM, like 09:00.');
    if (schedule.days.length === 0) problems.push('Pick at least one day.');
  }
  if (draft.workspace.trim().length > MAX_WORKSPACE_NAME) problems.push(`The workspace name is longer than ${MAX_WORKSPACE_NAME} characters.`);
  if (draft.cwd.trim().length > MAX_CWD) problems.push('The folder path is too long.');
  if (draft.inbox.trim().length > MAX_CWD) problems.push('The inbox folder path is too long.');
  if (draft.fresh && !draft.workspace.trim()) problems.push('A new conversation each run needs a workspace for the runs to go to.');
  problems.push(...triggerProblems(draft, folders));
  // The helper reads the entry the same way it reads the file, so nothing the form lets through is left out there.
  if (problems.length === 0 && parseLoops([entryFromDraft(draft)]).length !== 1) problems.push('The helper could not read this loop.');
  return problems;
}
