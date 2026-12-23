import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, watch } from 'node:fs';
import { tailLines } from './tail';
import { dirname, join } from 'node:path';
import { errorMessage } from '../../../shared/protocol/errors';
import { parseActivityLine } from '../../../shared/sessions/activity';
import type { PastSession, WaitingOn, WorkspaceStatus } from '../../../shared/protocol/workspace';
import type { SessionFile } from '../../../shared/protocol/session-file';
import { hasRunningSubagent } from './activity';
import { StatCache } from './stat-cache';

export interface WorkspaceSession {
  status: WorkspaceStatus;
  /** What claude waits on while `status` is `needs_input`. */
  waiting: WaitingOn | null;
  /** The kind of API error that ended claude's turn (`server_error`, ...), until it goes on. */
  error: string | null;
  claudeSessionId: string;
  /** When claude last started in it (ISO 8601). */
  startedAt: string | null;
  /** Whether claude is idle because it answered a turn, rather than because it has only started. */
  turnOver: boolean;
  /** Last Claude in Chrome tool call (epoch ms). */
  browserAt: number | null;
  /** When claude last compacted the conversation by itself (epoch ms). */
  compactedAt: number | null;
  /** The directory claude started in. It does not follow claude into a worktree; see `lastTranscriptCwd`. */
  cwd: string | null;
  /** claude's conversation log, which records the directory of every message. */
  transcriptPath: string | null;
}

function isInside(path: string, directory: string): boolean {
  return path === directory || path.startsWith(directory.endsWith('/') ? directory : `${directory}/`);
}

const SESSION_ID = /^[A-Za-z0-9_-]+$/;
const MISS_MS = 60_000;
const MAX_LOCATED = 1000;
const located = new Map<string, { path: string | null; at: number }>();

/**
 * Where a session's transcript is. The hook records the folder of the directory claude started in, but claude files
 * the conversation under the directory it is in, so a session that moved into a worktree (a quest does) or started
 * in one and was resumed elsewhere has its transcript in another project folder than the one recorded, and the recorded
 * path is missing while the conversation is there. Falls back to `<session id>.jsonl` in the other project folders, and
 * to null when it is nowhere, as for a transcript claude has deleted. A miss is remembered for a minute, because every
 * old session whose transcript is gone would otherwise look through every folder on each refresh.
 */
export function locateTranscript(session: Pick<SessionFile, 'session_id' | 'transcript_path'>, now = Date.now()): string | null {
  const recorded = session.transcript_path;
  if (!recorded) return null;
  if (existsSync(recorded)) return recorded;
  const id = session.session_id;
  if (!id || !SESSION_ID.test(id)) return null;
  if (located.size > MAX_LOCATED) {
    for (const [key, entry] of located) if (!entry.path && now - entry.at >= MISS_MS) located.delete(key);
    if (located.size > MAX_LOCATED) located.clear();
  }
  const seen = located.get(id);
  if (seen && (seen.path ? existsSync(seen.path) : now - seen.at < MISS_MS)) return seen.path;
  let found: string | null = null;
  const projects = dirname(dirname(recorded));
  try {
    for (const folder of readdirSync(projects)) {
      const candidate = join(projects, folder, `${id}.jsonl`);
      if (existsSync(candidate)) {
        found = candidate;
        break;
      }
    }
  } catch {
    // No projects folder to look in.
  }
  located.set(id, { path: found, at: now });
  return found;
}

// Every file is read on each hook event, oldest entry dropped first, so a limit below their number would never hit. They
// are small, and `pruneSessions` keeps a month of them.
const sessionFiles = new StatCache<SessionFile | null>(Number.POSITIVE_INFINITY, 20_000);

/** A session's status file, parsed once for as long as it is unchanged; null when it cannot be read as JSON. */
function readSessionFile(path: string): SessionFile | null {
  return sessionFiles.get(path, () => {
    try {
      return JSON.parse(readFileSync(path, 'utf8')) as SessionFile;
    } catch {
      return null;
    }
  });
}

const MAX_CONTINUATIONS = 5;

/**
 * The newest session of the background job `session` runs in, or began. `/clear` starts a new session in the same job and
 * leaves no link to it in the old transcript. A job is named after its first session, whose own file may not say it is one.
 */
function newestOfJob(session: SessionFile, strays: ReadonlyMap<string, SessionFile>): SessionFile | undefined {
  const job = session.job_id ?? session.session_id?.slice(0, 8);
  let newest: SessionFile | undefined;
  if (job) for (const other of strays.values()) if (other.job_id === job && (other.started_at ?? '') > (newest?.started_at ?? '')) newest = other;
  return newest;
}

/**
 * Follows a workspace's session to a newer one that carries its conversation on but was kept out for its id or directory:
 * by the "continued in" link its transcript ends in, or by the background job both ran in.
 */
function followContinuations(session: SessionFile, strays: ReadonlyMap<string, SessionFile>): SessionFile {
  let current = session;
  for (let hop = 0; hop < MAX_CONTINUATIONS; hop++) {
    const transcript = locateTranscript(current);
    const nextId = transcript ? continuedInSession(transcript) : null;
    const next = (nextId ? strays.get(nextId) : undefined) ?? newestOfJob(current, strays);
    if (!next || (next.started_at ?? '') <= (current.started_at ?? '')) break;
    current = next;
  }
  return current;
}

const LIVE_STATUSES = new Set(['needs_input', 'working', 'idle']);

let lastReadFailure = '';

/** Says once, until it changes, why the sessions folder could not be read. */
function reportReadFailure(dir: string, error: unknown): void {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
  const message = `sessions: cannot read ${dir}: ${errorMessage(error)}`;
  if (message === lastReadFailure) return;
  lastReadFailure = message;
  console.error(message);
}

/**
 * The hook in hooks/session-state.ts writes one file per Claude session; this groups them by workspace.
 * With `workspaceCwds` (workspace id → directory), a session started elsewhere is not the workspace's:
 * a `claude` run from its shell in another project inherits its id, and would otherwise be the one resumed.
 * An ended session that never recorded a message has nothing to resume, so it does not stand in for the last real one.
 */
export function readSessionStatus(dir: string, workspaceCwds: ReadonlyMap<string, string> = new Map()): Map<string, WorkspaceSession> {
  const newest = new Map<string, SessionFile>();
  // Sessions kept out of their workspace for starting elsewhere, by session id: a continuation may still belong to it.
  const strays = new Map<string, SessionFile>();
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith('.json'));
  } catch (error) {
    // No folder yet is normal until the first hook runs; anything else (permissions, say) would otherwise read as "no sessions".
    reportReadFailure(dir, error);
    return new Map();
  }

  for (const name of names) {
    const session = readSessionFile(join(dir, name));
    if (!session) continue;
    const workspaceId = session.cw_workspace_id;
    if (!workspaceId || !session.session_id) continue;
    const home = workspaceCwds.get(workspaceId);
    if (session.status === 'ended' && session.transcript_path && !locateTranscript(session)) continue;
    // A session carrying the id of a workspace that has since gone is nobody's, so a conversation may continue in it.
    // A background job's id is no surer: claude's daemon runs every job with the environment of whichever terminal started the daemon.
    if (!home || session.job_id) strays.set(session.session_id, session);
    if (home && session.cwd && !isInside(session.cwd, home)) {
      strays.set(session.session_id, session);
      continue;
    }
    const current = newest.get(workspaceId);
    if (!current || (session.started_at ?? '') > (current.started_at ?? '')) newest.set(workspaceId, session);
  }

  // A fork started from another workspace's shell carries that workspace's id, but it is this conversation carried on.
  for (const [workspaceId, session] of newest) {
    newest.set(workspaceId, followContinuations(session, strays));
  }

  const result = new Map<string, WorkspaceSession>();
  for (const [workspaceId, session] of newest) {
    let status = LIVE_STATUSES.has(session.status ?? '') ? (session.status as WorkspaceStatus) : null;
    // Refusing a prompt fires no hook, so the session would stay red until the next prompt; its transcript says it was turned down.
    if (status === 'needs_input' && session.status_since && interruptedSince(locateTranscript(session), session.status_since)) status = 'idle';
    // claude is idle once it has answered, even with a subagent still running in the background.
    if (status === 'idle' && hasRunningSubagent(join(dir, `${session.session_id}.events.jsonl`))) status = 'working';
    const browserAt = session.browser_at ? Date.parse(session.browser_at) : NaN;
    const compactedAt = session.compacted_at ? Date.parse(session.compacted_at) : NaN;
    const waiting = session.waiting;
    result.set(workspaceId, {
      status,
      waiting:
        status === 'needs_input' && waiting && typeof waiting.type === 'string' && typeof waiting.message === 'string'
          ? { type: waiting.type, message: waiting.message }
          : null,
      error: status === 'needs_input' ? (session.error ?? null) : null,
      claudeSessionId: session.session_id!,
      startedAt: session.started_at ?? null,
      turnOver: status === 'idle' && session.last_event === 'Stop',
      browserAt: Number.isNaN(browserAt) ? null : browserAt,
      compactedAt: Number.isNaN(compactedAt) ? null : compactedAt,
      cwd: session.cwd ?? null,
      transcriptPath: locateTranscript(session) ?? session.transcript_path ?? null,
    });
  }
  return result;
}

/** Whether two readings agree on a workspace's status, what it waits on and whether its turn is over, which is all that `state` carries from them. */
export function sameStatuses(a: ReadonlyMap<string, WorkspaceSession>, b: ReadonlyMap<string, WorkspaceSession>): boolean {
  if (a.size !== b.size) return false;
  for (const [id, was] of a) {
    const now = b.get(id);
    if (
      !now ||
      was.status !== now.status ||
      was.turnOver !== now.turnOver ||
      was.waiting?.type !== now.waiting?.type ||
      was.waiting?.message !== now.waiting?.message
    )
      return false;
  }
  return true;
}

const FIRST_PROMPT_BYTES = 64 * 1024;

/** The first prompt a session's event file recorded, from its head; null without one. */
function firstPrompt(eventsPath: string): string | null {
  let fd: number | undefined;
  try {
    fd = openSync(eventsPath, 'r');
    const buffer = Buffer.alloc(FIRST_PROMPT_BYTES);
    const read = readSync(fd, buffer, 0, FIRST_PROMPT_BYTES, 0);
    for (const line of buffer.toString('utf8', 0, read).split('\n')) {
      const event = parseActivityLine(line);
      if (event?.event === 'UserPromptSubmit' && event.summary) return event.summary;
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Every session of one workspace, newest first, for picking an earlier conversation. The same rules as
 * `readSessionStatus` keep out sessions started elsewhere; an ended one whose transcript is gone cannot be resumed.
 */
export function listWorkspaceSessions(dir: string, workspaceId: string, home: string | null): PastSession[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith('.json'));
  } catch {
    return [];
  }
  const sessions: PastSession[] = [];
  for (const name of names) {
    const session = readSessionFile(join(dir, name));
    if (!session) continue;
    if (session.cw_workspace_id !== workspaceId || !session.session_id || !session.started_at) continue;
    if (home && session.cwd && !isInside(session.cwd, home)) continue;
    if (session.status === 'ended' && session.transcript_path && !locateTranscript(session)) continue;
    sessions.push({
      id: session.session_id,
      startedAt: session.started_at,
      status: LIVE_STATUSES.has(session.status ?? '') ? (session.status as WorkspaceStatus) : null,
      firstPrompt: firstPrompt(join(dir, `${session.session_id}.events.jsonl`)),
      codeMode: session.code_mode ?? null,
    });
  }
  return sessions.sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0));
}

/**
 * The transcripts of each workspace in `homes` (workspace id → its directory, or null to take any), newest session
 * first, for searching what was said. The same rules as `listWorkspaceSessions` keep out sessions started elsewhere;
 * a session whose transcript is gone is left out, and a workspace with none has no entry.
 */
export function workspaceTranscripts(dir: string, homes: ReadonlyMap<string, string | null>): Map<string, string[]> {
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith('.json'));
  } catch {
    return new Map();
  }
  const found = new Map<string, { startedAt: string; path: string }[]>();
  for (const name of names) {
    const session = readSessionFile(join(dir, name));
    const id = session?.cw_workspace_id;
    if (!session || !id || !homes.has(id)) continue;
    const home = homes.get(id);
    if (home && session.cwd && !isInside(session.cwd, home)) continue;
    const path = locateTranscript(session);
    if (!path) continue;
    found.set(id, [...(found.get(id) ?? []), { startedAt: session.started_at ?? '', path }]);
  }
  return new Map([...found].map(([id, list]) => [id, list.sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1)).map((entry) => entry.path)]));
}

/** The transcript of one session, by its id, from its status file; null when either is gone. For an archived workspace that kept only its session. */
export function sessionTranscript(dir: string, sessionId: string): string | null {
  if (!SESSION_ID.test(sessionId)) return null;
  const session = readSessionFile(join(dir, `${sessionId}.json`));
  return session ? locateTranscript(session) : null;
}

const TRANSCRIPT_TAIL_BYTES = 256 * 1024;

/** The lines at the end of a claude transcript, oldest first. Only the end is read, since transcripts grow large. */
const transcriptTail = (path: string): string[] | null => tailLines(path, TRANSCRIPT_TAIL_BYTES);

const transcriptFields = new StatCache<string | null>();
const interruptions = new StatCache<boolean>();

/** Claude writes this user message when a prompt is refused or Esc stops a turn. */
const INTERRUPT_MARK = '[Request interrupted by user';

/** Whether the transcript's newest message is claude being interrupted after `since` (an ISO time), with nothing said or done since. */
export function interruptedSince(path: string | null, since: string): boolean {
  if (!path) return false;
  return interruptions.get(
    path,
    () => {
      const lines = transcriptTail(path);
      if (!lines) return false;
      for (let i = lines.length - 1; i >= 0; i--) {
        try {
          const line = JSON.parse(lines[i]) as { type?: string; timestamp?: string; message?: { content?: unknown } };
          if (line.type !== 'user' && line.type !== 'assistant') continue;
          if (!line.timestamp || line.timestamp <= since) return false;
          return line.type === 'user' && JSON.stringify(line.message?.content ?? '').includes(INTERRUPT_MARK);
        } catch {
          // A line cut off by a write in progress.
        }
      }
      return false;
    },
    `interrupted:${since}:${path}`,
  );
}

/** The value of `field` on the newest transcript line that has a string for it. */
function lastTranscriptField(path: string, field: string): string | null {
  return transcriptFields.get(
    path,
    () => {
      const lines = transcriptTail(path);
      if (!lines) return null;
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].includes(`"${field}"`)) continue;
        try {
          const value = (JSON.parse(lines[i]) as Record<string, unknown>)[field];
          if (typeof value === 'string' && value) return value;
        } catch {
          // A line cut off by a write in progress.
        }
      }
      return null;
    },
    `${field}:${path}`,
  );
}

/**
 * The directory of the newest message in a claude transcript. Claude records its current directory
 * on every message, so this follows it into a worktree, which the session file's `cwd` does not.
 */
export function lastTranscriptCwd(path: string): string | null {
  return lastTranscriptField(path, 'cwd');
}

/** The session a transcript was continued in (a fork, or a new session carrying the conversation on), if it records one. */
export function continuedInSession(path: string): string | null {
  return lastTranscriptField(path, 'continuedInSessionId');
}

/**
 * The text of claude's newest message dated after `since` (an ISO time), its text blocks joined; null when it has
 * said nothing since. Read once, when a loop run ends, so it is not cached.
 */
export function lastReply(path: string, since: string): string | null {
  const lines = transcriptTail(path);
  if (!lines) return null;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"assistant"')) continue;
    try {
      const line = JSON.parse(lines[i]) as { type?: string; timestamp?: string; message?: { content?: unknown } };
      if (line.type !== 'assistant') continue;
      if (!line.timestamp || line.timestamp <= since) return null;
      const content = line.message?.content;
      const text = Array.isArray(content)
        ? content
            .flatMap((block: { type?: string; text?: unknown }) => (block?.type === 'text' && typeof block.text === 'string' ? [block.text] : []))
            .join('\n')
        : '';
      if (text.trim()) return text;
    } catch {
      // A line cut off by a write in progress.
    }
  }
  return null;
}

/**
 * Calls `onChange` (debounced) whenever a session's state file changes. Returns a stop function.
 * Events closer together than `debounceMs` are folded into one call, but never held back longer than `maxWaitMs`: parallel subagents can
 * fire hook events without a pause, and status and activity would otherwise stand still for as long as they keep going.
 */
export function watchSessionStatus(dir: string, onChange: () => void, debounceMs = 200, maxWaitMs = 1000): () => void {
  if (!existsSync(dir)) return () => {};
  let timer: NodeJS.Timeout | undefined;
  let firstAt = 0;
  const fire = () => {
    firstAt = 0;
    onChange();
  };
  const watcher = watch(dir, () => {
    clearTimeout(timer);
    const now = Date.now();
    if (!firstAt) firstAt = now;
    timer = setTimeout(fire, Math.max(0, Math.min(debounceMs, firstAt + maxWaitMs - now)));
  });
  // An error event nobody listens to is thrown; status would go stale quietly, so say why instead.
  watcher.on('error', (error) => console.error(`watching ${dir} failed: ${error.message}`));
  return () => {
    clearTimeout(timer);
    watcher.close();
  };
}

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
// A hook's write takes milliseconds, so a temporary file this old was left by one that failed.
const TMP_RETENTION_MS = 60 * 60 * 1000;

function retention(name: string): number | null {
  if (name.endsWith('.json') || name.endsWith('.jsonl')) return RETENTION_MS;
  return name.endsWith('.tmp') ? TMP_RETENTION_MS : null;
}

/** Deletes state and event files nothing has touched in a month, and stale temporary files, so ended sessions do not pile up. */
export function pruneSessions(dir: string, now = Date.now()): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const keepFor = retention(name);
    if (keepFor === null) continue;
    try {
      if (now - statSync(join(dir, name)).mtimeMs > keepFor) rmSync(join(dir, name), { force: true });
    } catch {
      // Gone already, or not ours to remove.
    }
  }
}
