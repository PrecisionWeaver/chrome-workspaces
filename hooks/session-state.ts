#!/usr/bin/env node
// Run by claude on session events (see helper/src/hooks-config.ts), with the event on stdin.
// It must always exit 0: a failing hook would disrupt the session it observes.
import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { ACTIVITY_EVENTS, type ActivityEvent, type ActivityEventName } from '../shared/sessions/activity.ts';
import { API_ERROR, CODE_MODE_ENV, CW_CODE_MODE_ENV, codeModeFromEnv, notificationWaits, STATUS_BY_EVENT } from '../shared/protocol/session-file.ts';
import type { HookStatus, SessionFile } from '../shared/protocol/session-file.ts';
import { describeTool, oneLine } from '../shared/sessions/timeline.ts';

interface HookInput {
  hook_event_name?: string;
  /** On a SessionStart: `startup`, `resume`, `clear` or `compact`. */
  source?: string;
  session_id?: string;
  prompt_id?: string;
  agent_id?: string;
  agent_type?: string;
  cwd?: string;
  transcript_path?: string;
  tool_name?: string;
  tool_input?: unknown;
  tool_use_id?: string;
  prompt?: string;
  trigger?: string;
  notification_type?: string;
  message?: string;
  /** On a StopFailure: the kind of error (`rate_limit`, `server_error`, ...), and what claude showed for it. */
  error?: string;
  last_assistant_message?: string;
}

const dir = join(process.env.CW_DATA_DIR || join(homedir(), '.chrome-workspaces'), 'sessions');
const str = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

const LOCK_ATTEMPTS = 50;
const LOCK_WAIT_MS = 10;
const LOCK_STALE_MS = 2000;

/**
 * Runs `fn` while holding a lock file beside `file`. claude runs the hooks of parallel tool calls at the same time, and each one reads
 * the session file, changes it and renames it over the original, so without this one's change (the Chrome timestamp, say) is lost to another's.
 * A lock that stays held is taken to be a dead hook's and is removed; after the last attempt `fn` runs anyway, since a hook must never block claude.
 */
function withLock<T>(file: string, fn: () => T): T {
  const lock = `${file}.lock`;
  for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt++) {
    let held = false;
    try {
      closeSync(openSync(lock, 'wx', 0o600));
      held = true;
    } catch {
      try {
        if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmSync(lock, { force: true });
      } catch {
        // The holder finished between the two calls: try again.
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_WAIT_MS);
    }
    if (held) {
      try {
        return fn();
      } finally {
        rmSync(lock, { force: true });
      }
    }
  }
  return fn();
}

/** One line for the activity view: who did what, with the tool call in a sentence rather than its whole input. */
function activityLine(input: HookInput, now: string): ActivityEvent {
  const line: ActivityEvent = { at: now, event: input.hook_event_name as ActivityEventName };
  if (str(input.prompt_id)) line.promptId = input.prompt_id;
  if (str(input.agent_id)) line.agentId = input.agent_id;
  if (str(input.agent_type)) line.agentType = input.agent_type;
  if (str(input.tool_name)) {
    line.tool = input.tool_name;
    const toolInput = typeof input.tool_input === 'object' && input.tool_input !== null ? (input.tool_input as Record<string, unknown>) : {};
    const { summary, file } = describeTool(input.tool_name as string, toolInput);
    if (summary) line.summary = summary;
    const subagent = str(toolInput.subagent_type);
    if (subagent) line.subagentType = subagent;
    if (file) line.file = file;
  }
  if (str(input.tool_use_id)) line.toolUseId = input.tool_use_id;
  // claude wraps a long paste (a loop's step, say) in tags; the prompt is what was pasted.
  if (input.hook_event_name === 'UserPromptSubmit' && str(input.prompt))
    line.summary = oneLine((input.prompt as string).replace(/<\/?pasted_content(?: id="[^"]*")?>/g, ''));
  if (input.hook_event_name === 'PreCompact' && str(input.trigger)) line.summary = input.trigger;
  if (input.hook_event_name === 'Notification') {
    if (str(input.message)) line.summary = oneLine(input.message as string);
    if (str(input.notification_type)) line.waitType = input.notification_type;
  }
  return line;
}

try {
  const input = JSON.parse(readFileSync(0, 'utf8')) as HookInput;
  // claude also reports a session start once it has compacted the conversation, often in the middle of a turn, which goes on.
  const event = input.hook_event_name === 'SessionStart' && input.source === 'compact' ? undefined : input.hook_event_name;
  // A notification that only reports something changes nothing: claude is still doing what it was.
  // Nor does a subagent's own tool call: it can arrive after claude's Stop, and would leave an idle session working for good.
  // The one exception is the subagent that raised the notification the session is waiting on: its next tool call means the prompt was answered.
  const subagentToolCall = Boolean(input.agent_id) && event !== undefined && event !== 'Notification' && STATUS_BY_EVENT[event] === 'working';
  const status =
    event && !(input.agent_id && event !== 'Notification') && (event !== 'Notification' || notificationWaits(input.notification_type))
      ? STATUS_BY_EVENT[event]
      : undefined;
  // A compaction claude chose to make is kept for a notification; one the person asked for with /compact is not news to them.
  const compacted = event === 'PreCompact' && !input.agent_id && input.trigger !== 'manual';
  // The id becomes a file name, so only a plain one is accepted.
  if (event && (status || subagentToolCall || ACTIVITY_EVENTS.has(event)) && input.session_id && /^[A-Za-z0-9_-]+$/.test(input.session_id)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, `${input.session_id}.json`);
    const now = new Date().toISOString();

    if (status || subagentToolCall || compacted) {
      withLock(file, () => {
        let state: SessionFile = {};
        try {
          state = JSON.parse(readFileSync(file, 'utf8')) as SessionFile;
        } catch {
          // A first event, or a file that is not readable: start again.
        }
        const save = () => {
          const tmp = `${file}.${process.pid}.tmp`;
          writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
          renameSync(tmp, file);
        };
        // A compaction changes no status: claude is still doing what it was. A session with no record yet has nobody to tell.
        if (compacted) {
          if (state.session_id) {
            state.compacted_at = now;
            save();
          }
          return;
        }
        // A subagent's tool call changes nothing unless it answers the prompt that subagent raised.
        if (!status && !(state.status === 'needs_input' && state.waiting_agent_id === input.agent_id)) return;
        const next: HookStatus = status ?? 'working';
        // A (re)start begins a new record, so the newest session of a workspace sorts last.
        if (event === 'SessionStart') state = { started_at: now };
        // claude's idle nudge, a minute after a fresh or just-cleared session starts, has nothing to wait on: no turn has been taken.
        // After an error it would hide it: the turn would read as finished, and a loop would go on to its next step.
        const failed = state.status === 'needs_input' && state.waiting?.type === API_ERROR;
        const untouched = event === 'Notification' && input.notification_type === 'idle_prompt' && (state.last_event === 'SessionStart' || failed);

        // A session resumed before its first SessionStart reached us still gets its fields filled in.
        state.session_id = input.session_id;
        state.started_at ||= now;
        state.cwd ||= input.cwd;
        state.transcript_path ||= input.transcript_path;
        state.cw_workspace_id ||= process.env.CW_WORKSPACE_ID || null;
        // claude keeps a background job's files in a folder named after it.
        if (process.env.CLAUDE_JOB_DIR) state.job_id ||= basename(process.env.CLAUDE_JOB_DIR);
        state.code_mode ??= codeModeFromEnv(process.env[CW_CODE_MODE_ENV] || process.env[CODE_MODE_ENV]);
        if (event === 'PostToolUse' && input.tool_name?.startsWith('mcp__claude-in-chrome__')) state.browser_at = now;
        state.status = next;
        delete state.waiting_agent_id;
        delete state.error;
        if (event === 'StopFailure' && str(input.error)) state.error = input.error;
        if (next === 'needs_input') {
          state.waiting =
            event === 'StopFailure'
              ? { type: API_ERROR, message: oneLine(str(input.last_assistant_message) ?? str(input.error) ?? '') }
              : { type: str(input.notification_type) ?? '', message: oneLine(str(input.message) ?? '') };
          if (str(input.agent_id)) state.waiting_agent_id = input.agent_id;
        } else delete state.waiting;
        state.status_since = now;
        state.last_event = event;

        if (!untouched) save();
      });
    }

    // Appends are atomic for a line this size, so concurrent events (a subagent's and claude's own) do not interleave.
    // Of the notifications, only one that leaves claude waiting is kept: what it waited on, and when.
    if (ACTIVITY_EVENTS.has(event) && (event !== 'Notification' || notificationWaits(input.notification_type)))
      appendFileSync(join(dir, `${input.session_id}.events.jsonl`), `${JSON.stringify(activityLine(input, now))}\n`, { mode: 0o600 });
  }
} catch {
  // Never fail the session being observed.
}
process.exit(0);
