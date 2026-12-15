/** How a run ended: its last step answered, stopped from the panel or the API, or its workspace removed under it. */
export type LoopRunOutcome = 'finished' | 'stopped' | 'removed';

/** A run that has ended, kept so the Loops view can say what a loop's recent runs did. */
export interface LoopRunRecord {
  loop: string;
  workspaceId: string;
  /** The workspace's name when the run ended; null when it had already gone. */
  workspace: string | null;
  /** The conversation the run was in, to open it again; null when no session had reported. */
  sessionId: string | null;
  startedAt: string;
  endedAt: string;
  outcome: LoopRunOutcome;
  /** Claude's last words in the run, cut to `MAX_REPLY_LENGTH`; null when it said nothing after the run started. */
  reply: string | null;
}

/** Past runs, newest first, by loop name in lower case. */
export type LoopHistory = Record<string, LoopRunRecord[]>;

export const RUNS_KEPT_PER_LOOP = 20;
export const MAX_REPLY_LENGTH = 500;

const OUTCOMES: readonly string[] = ['finished', 'stopped', 'removed'];
const nullableString = (value: unknown) => value === null || typeof value === 'string';

/** A persisted record, checked before it is shown. */
export function isLoopRunRecord(value: unknown): value is LoopRunRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.loop === 'string' &&
    typeof record.workspaceId === 'string' &&
    nullableString(record.workspace) &&
    nullableString(record.sessionId) &&
    typeof record.startedAt === 'string' &&
    typeof record.endedAt === 'string' &&
    OUTCOMES.includes(record.outcome as string) &&
    nullableString(record.reply)
  );
}

/** Cuts a reply to what a card shows; null for one that is empty. */
export function trimReply(text: string | null): string | null {
  const trimmed = text?.trim();
  if (!trimmed) return null;
  return trimmed.length > MAX_REPLY_LENGTH ? `${trimmed.slice(0, MAX_REPLY_LENGTH - 1)}…` : trimmed;
}

/** `history` with `record` first among its loop's runs, keeping the newest `RUNS_KEPT_PER_LOOP`. */
export function addRecord(history: LoopHistory, record: LoopRunRecord): LoopHistory {
  const key = record.loop.toLowerCase();
  return { ...history, [key]: [record, ...(history[key] ?? [])].slice(0, RUNS_KEPT_PER_LOOP) };
}

/** A loop's past runs, newest first. */
export function runsOfLoop(history: LoopHistory, name: string): LoopRunRecord[] {
  return history[name.toLowerCase()] ?? [];
}
