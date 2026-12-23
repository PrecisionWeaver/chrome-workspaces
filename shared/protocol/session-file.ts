import type { WaitingOn } from './workspace';

export type HookStatus = 'idle' | 'working' | 'needs_input' | 'ended';

/** The events the hook listens to, and the status each leaves a session in. */
export const STATUS_BY_EVENT: Record<string, HookStatus> = {
  SessionStart: 'idle',
  UserPromptSubmit: 'working',
  Notification: 'needs_input',
  // A tool starting means any permission prompt was answered, so a session left at needs_input is working again.
  PreToolUse: 'working',
  PostToolUse: 'working',
  PostToolUseFailure: 'working',
  Stop: 'idle',
  // Sent instead of Stop when an API error ends the turn: nothing more happens until the person sends something.
  StopFailure: 'needs_input',
  SessionEnd: 'ended',
};

/** The type of the wait a StopFailure leaves, beside claude's own notification types. */
export const API_ERROR = 'api_error';

/** Notifications that report something (a sign-in, a subagent done, a plugin's news) rather than wait on the user. */
const PASSIVE_NOTIFICATIONS: ReadonlySet<string> = new Set([
  'auth_success',
  'elicitation_complete',
  'elicitation_response',
  'agent_completed',
  'quota_auto_resume_fired',
  'quota_auto_resume_stale',
  'quota_auto_resume_disabled',
  'plugin_notification',
]);

/** Whether a Notification of this type leaves claude waiting on the user. An unknown type is taken to, as every one did before types were told apart. */
export const notificationWaits = (type: string | undefined): boolean => !type || !PASSIVE_NOTIFICATIONS.has(type);

/** One claude session, as hooks/session-state.ts writes it to `sessions/<id>.json`. */
export interface SessionFile {
  session_id?: string;
  /** Set by the helper in the terminal's environment, so a session can be matched to its workspace. */
  cw_workspace_id?: string | null;
  status?: HookStatus;
  /** Set while `status` is `needs_input`: what the Notification said claude waits on, or the error that ended its turn. */
  waiting?: WaitingOn;
  /** The kind of error that ended the turn (`server_error`, `rate_limit`, ...), while `waiting` is for one. */
  error?: string;
  /** The subagent that raised the notification `waiting` came from; its next tool call means the prompt was answered. */
  waiting_agent_id?: string;
  status_since?: string;
  last_event?: string;
  started_at?: string;
  /** Last Claude in Chrome tool call; used to find which session opened a tab group. */
  browser_at?: string;
  /** When claude last compacted the conversation by itself, not for a `/compact` the person typed. */
  compacted_at?: string;
  /** The directory claude started in. */
  cwd?: string;
  transcript_path?: string;
  /**
   * The background job the session runs in, when it runs in one: the first eight characters of the id of the job's first session.
   * It stays the same through a `/clear`, which starts a new session, and is the id `claude attach` takes.
   */
  job_id?: string;
  /** Whether the session was started with Code Mode on or off; null when its terminal left that to claude's own settings. */
  code_mode?: boolean | null;
}

/** The variable claude reads to start a session in Code Mode (`1`) or keep it out (`0`). */
export const CODE_MODE_ENV = 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE';

/** The helper's own copy of what it asked for, which claude's settings cannot rewrite on the way to a hook. */
export const CW_CODE_MODE_ENV = 'CW_CODE_MODE';

/** What the variable's value asks for; null when it is unset or anything else, which leaves the choice to claude. */
export const codeModeFromEnv = (value: string | undefined): boolean | null => (value === '1' ? true : value === '0' ? false : null);
