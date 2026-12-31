import type { Loop, LoopRun } from '../workspaces/loops';
import type { LoopEntry, LoopsEdit } from '../workspaces/loop-draft';
import type { CustomSound, PlayableSound } from '../workspaces/notification-sounds';
import type { Template } from '../workspaces/templates';
import type { ActivityItem } from '../sessions/activity';
import type { TimelineEvent } from '../sessions/timeline';
import type { BranchPr, GitBranch, GitCommitFile, GitCompare, GitResultAction, GitState } from './git';
import type { PrDetails, PrThread, ReviewsState } from './pull-requests';
import type { ConfigEdit, ConfigEditValues, SystemSnapshot, UpdateStatus } from './system';
import type {
  ConversationHit,
  HistoryEntry,
  PastSession,
  Prompt,
  Repo,
  SlashCommand,
  WaitingOn,
  Workspace,
  WorkspaceColor,
  WorkspaceStatus,
} from './workspace';

// The messages the helper and the extension exchange, and the constants both sides agree on; the data they carry is in the files beside this one.
// Shared by the helper and the extension bundle — keep this free of Node imports.

export const PROTOCOL = 'cw.v1';

export const TOKEN_PROTOCOL_PREFIX = 'token.';

export const NATIVE_HOST_NAME = 'com.chrome_workspaces.helper';

/** The id of a terminal in `/attach`: a workspace's, or its shell's. It also names files, so it can never hold a path. */
export const TERMINAL_ID = /^[A-Za-z0-9_-]{1,64}$/;

export const MAX_PROMPT_LENGTH = 8000;

export const MAX_TAB_URLS = 20;

/** The longest web address the helper takes; a sign-in or dashboard link can run to thousands of characters. */
export const MAX_URL_LENGTH = 8192;

/** The most text a `sendText` carries; the helper pastes the start of it and says so. */
export const MAX_SEND_TEXT = 100_000;

/** The shortest query the palette sends to search the conversations, and the longest the helper takes. */
export const MIN_CONVERSATION_QUERY = 3;
export const MAX_CONVERSATION_QUERY = 200;

/** The largest file that can be dropped or pasted into a terminal. */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/** What `--model` accepts that is safe to put in a shell command: an alias or id, optionally with a `[1m]`-style suffix. */
export const MODEL_PATTERN = /^[A-Za-z0-9][\w.-]{0,63}(\[\w{1,8}\])?$/;

export const MODEL_ALIASES = ['fable', 'opus', 'sonnet', 'haiku'] as const;

/** The id of the helper session that runs the system monitor. Workspace ids are `ws-` and eight hex digits, so none can collide. */
export const MONITOR_SESSION = 'monitor';

/** The id of the helper session that runs a plain login shell, for a command line that belongs to no workspace. */
export const SHELL_SESSION = 'shell';

/** A shell of a workspace's own, started in its directory: `shell-<workspace id>`. */
export const WORKSPACE_SHELL_PREFIX = 'shell-';

export const workspaceShellSession = (workspaceId: string): string => `${WORKSPACE_SHELL_PREFIX}${workspaceId}`;

/** The workspace a `shell-<workspace id>` session belongs to, or null for any other session. */
export const shellOwner = (session: string): string | null =>
  session.startsWith(WORKSPACE_SHELL_PREFIX) ? session.slice(WORKSPACE_SHELL_PREFIX.length) : null;

export type ClientMessage =
  | { type: 'input'; data: string }
  | { type: 'resize'; cols: number; rows: number }
  /** A file dropped or pasted into the terminal, `data` as base64; answered with `uploaded`. */
  | { type: 'file'; name: string; data: string };

export type ServerMessage =
  /** `replay` is saved scrollback: its queries were already answered, so the panel must not answer them again. */
  | { type: 'output'; data: string; replay?: boolean }
  | { type: 'exit'; code: number }
  /** Where a `file` was saved, or why it was not. */
  | { type: 'uploaded'; name: string; path: string | null; error: string | null };

export type NativeHostRequest = { type: 'hello' } | { type: 'start' } | { type: 'failure' };

/** The reply to `failure`: the error the helper last ended on and when (ISO 8601), or null when it was stopped, or is up. */
export type NativeFailureReply = { ok: true; failure: { reason: string; at: string } | null };

export type NativeHostReply = { ok: true; token: string; port: number } | { ok: false; error: string };

/** The reply to `start`: the helper was asked to start, which does not mean it is listening yet. */
export type NativeStartReply = { ok: true } | { ok: false; error: string };

export type AdminAction =
  /** Ends the workspace's shell and everything in it; it starts again, resuming the conversation, when opened. */
  | { action: 'restartSession'; id: string }
  /** Ends the workspace's own shell (`shell-<id>`), as closing its pane does; claude is left as it is. */
  | { action: 'endShell'; id: string }
  /** Signals a process in a workspace's tree, and its descendants. */
  | { action: 'killProcess'; id: string; pid: number; force?: boolean }
  /** Fast-forwards this copy of the app, installs and rebuilds, then restarts the helper. */
  | { action: 'applyUpdate' }
  /** Keeps a sound file for notifications; `data` is its bytes as base64. */
  | { action: 'addSound'; name: string; data: string }
  | { action: 'removeSound'; sound: CustomSound }
  | { action: 'restartHelper' | 'stopHelper' | 'clearUploads' | 'clearLog' | 'pruneWorktrees' | 'checkGh' };

export type ControlToClient =
  | {
      type: 'state';
      workspaces: Workspace[];
      statuses: Record<string, WorkspaceStatus>;
      waiting: Record<string, WaitingOn>;
      reviews: ReviewsState;
      /** Whether a workspace that picks no Code Mode starts in it, from the user's own claude settings. */
      codeModeDefault: boolean;
    }
  | { type: 'open'; id: string }
  /** Make the workspace's tab group in the window it was paired with. */
  | { type: 'group'; id: string }
  | { type: 'focus'; id: string }
  /** Closes the tab group, or the whole window when `groupId` is null, of a workspace that was just archived. */
  | { type: 'closeTabs'; windowId: number; groupId: number | null }
  /** The workspace's claude used Claude in Chrome at `at` (epoch ms). */
  | { type: 'browser'; id: string; at: number }
  /** The workspace's claude compacted its conversation by itself at `at` (epoch ms). */
  | { type: 'compacted'; id: string; at: number }
  /** The loop running in the workspace had its last step answered. Not sent for a run that was stopped or whose workspace was removed. */
  | { type: 'loopFinished'; id: string; loop: string }
  /** Reply to `listPrompts`, sent only to the client that asked. */
  | { type: 'prompts'; prompts: Prompt[]; error: string | null }
  /** Reply to `listCommands`, sent only to the client that asked. */
  | { type: 'commands'; id: string; commands: SlashCommand[]; error: string | null }
  /** Reply to `listReplies`, sent only to the client that asked: what its pull request calls for and what is usually said next, likeliest first, for a claude that was in `mode` when they were worked out. */
  | { type: 'replies'; id: string; mode: 'ready' | 'working'; suggestions: string[] }
  /** Reply to `listCommandsIn`, sent only to the client that asked; `cwd` as it was asked. */
  | { type: 'commandsIn'; cwd: string; commands: SlashCommand[]; error: string | null }
  /** The team's templates from `templatesFile`, read-only in the panel. */
  | { type: 'templates'; templates: Template[]; error: string | null }
  /** Reply to `listLoops`, sent only to the client that asked. */
  | { type: 'loops'; loops: Loop[]; error: string | null }
  /** Reply to `getLoopsEdit`, and sent again to the asker after each change it makes. */
  | { type: 'loopsEdit'; edit: LoopsEdit | null; error: string | null }
  /** What became of a change made from the Loops view. */
  | { type: 'loopsResult'; ok: boolean; message: string }
  /** The loops running, by workspace id; sent on connect and whenever one starts, moves on or ends. */
  | { type: 'loopRuns'; runs: Record<string, LoopRun> }
  /** Recently removed workspaces, newest first; sent on connect and whenever they change. */
  | { type: 'history'; entries: HistoryEntry[] }
  /** Reply to `checkUpdates`. */
  | { type: 'updates'; status: UpdateStatus | null; error: string | null }
  /** Reply to `timeline`. */
  | { type: 'timeline'; id: string; events: TimelineEvent[]; error: string | null }
  /** Reply to `activity`, and sent again to the same client whenever the workspace's claude does something. */
  | { type: 'activity'; id: string; items: ActivityItem[]; error: string | null }
  /** Reply to `sendText`. */
  | { type: 'sent'; id: string; ok: boolean; message: string }
  /** A `create` that made no workspace, and why; sent to the context that asked. */
  | { type: 'createError'; name: string; message: string }
  /** The helper refused a message it could not take (a value too long, say), so what it asked for did not happen. */
  | { type: 'rejected'; request: string }
  /** Reply to `system`, to the client that asked. */
  | { type: 'system'; snapshot: SystemSnapshot | null; error: string | null }
  | { type: 'adminResult'; action: AdminAction['action']; ok: boolean; message: string }
  | { type: 'systemLog'; text: string }
  /** Reply to `getConfigEdit`, to the client that asked. */
  | { type: 'configEdit'; edit: ConfigEdit | null; error: string | null }
  /** Reply to `saveConfigEdit`: whether it was saved and applied, and the fields as they now stand. */
  | { type: 'configSaved'; ok: boolean; message: string; edit: ConfigEdit | null }
  | { type: 'exportData'; json: string }
  /** The workspace's session was replaced; a panel attached to it should attach again. */
  | { type: 'sessionReset'; id: string }
  /** A workspace's sessions, newest first, in answer to `listSessions`. */
  | { type: 'sessions'; id: string; sessions: PastSession[] }
  /** Reply to `searchConversations`, sent only to the client that asked; `query` as it was asked, so a late answer can be told apart. */
  | { type: 'conversationResults'; query: string; hits: ConversationHit[] }
  /** Reply to `listRepos`, sent only to the client that asked. */
  | { type: 'repos'; repos: Repo[] }
  /** Reply to `git`, to the client that asked; `state` is null when the workspace is not in a git repository. */
  | { type: 'git'; id: string; state: GitState | null; error: string | null }
  | { type: 'gitCommit'; id: string; sha: string; files: GitCommitFile[]; error: string | null }
  /** A file's diff, with `context`, the new side of the file whole, for showing the lines around a change; null when there is none to show. */
  | { type: 'gitDiff'; id: string; path: string; sha: string | null; diff: string; truncated: boolean; context: string | null; error: string | null }
  /** Every file git knows in the workspace's repository (tracked, and untracked but not ignored), as paths from its root. */
  | { type: 'fileTree'; id: string; paths: string[]; error: string | null }
  /** A file's text; `binary` when it is not text, `truncated` when it was cut at the size limit. */
  | { type: 'fileRead'; id: string; path: string; content: string; truncated: boolean; binary: boolean; error: string | null }
  /** Reply to a staging, discard, commit or branch-switch request. */
  /** `url` comes with a pull request just made, for the panel to open. */
  | { type: 'gitResult'; id: string; action: GitResultAction; ok: boolean; message: string; url?: string }
  | { type: 'gitBranches'; id: string; branches: GitBranch[]; error: string | null }
  /** `pr` is null when the branch has no pull request. */
  | { type: 'gitChecks'; id: string; pr: BranchPr | null; checks: PrDetails['checks'] | null; error: string | null }
  | { type: 'gitCompare'; id: string; compare: GitCompare | null; error: string | null }
  /** Reply to `prThreads`, sent only to the client that asked; `total` can exceed `threads.length`. */
  | { type: 'prThreads'; url: string; threads: PrThread[]; total: number; error: string | null }
  /** Reply to `prDetails`, sent only to the client that asked. */
  | { type: 'prDetails'; url: string; details: PrDetails | null; error: string | null };

export type ControlToHelper =
  /** Sent on a timer to keep the connection, and the extension's service worker, alive; it asks for nothing. */
  | { type: 'ping' }
  | { type: 'pair'; id: string; windowId: number; groupId?: number }
  /** Adds a workspace that has no window to `windowId`, as a tab group with its tabs; one that has a window stays where it is. */
  | { type: 'join'; id: string; windowId: number }
  | { type: 'unpair'; windowId: number }
  /** The tab group closed; its workspace keeps its window. */
  | { type: 'unpairGroup'; groupId: number }
  | { type: 'tabs'; windowId: number; urls: string[]; groupId?: number }
  /** With `pr`, focuses the PR's existing workspace instead of creating another. */
  | {
      type: 'create';
      name: string;
      windowId: number | null;
      pr?: string;
      prompt?: string;
      cwd?: string;
      model?: string;
      /** Start its claude with Code Mode on or off; left out, claude's own settings decide. */
      codeMode?: boolean;
      /** Start its claude with Remote Control on, to carry the conversation on from a phone. */
      remote?: boolean;
      color?: WorkspaceColor;
      group?: boolean;
      urls?: string[];
      /** Start in a new git worktree of `cwd` on this branch (made if it does not exist), under the repo's `.claude/worktrees/`. */
      worktree?: string;
      /** A loop to run in it, by name: its first step is the first message, and `prompt` is ignored. */
      loop?: string;
    }
  /** Archives a workspace; with `closeTabs` its tab group (or window, when it has no group) closes too. */
  | { type: 'remove'; id: string; closeTabs?: boolean }
  | { type: 'rename'; id: string; name: string }
  /** Pins or colors a workspace; a missing field is left as it is. */
  /** `parent: null` moves a nested workspace out from under the one that started it; nothing here puts one under another. */
  | { type: 'mark'; id: string; pinned?: boolean; color?: WorkspaceColor | null; parent?: null }
  /** `index` is the workspace's position in the list once moved. */
  | { type: 'move'; id: string; index: number }
  /** Sets the whole list order at once; ignored unless `ids` is exactly the current workspaces. */
  | { type: 'order'; ids: string[] }
  /** Brings a removed workspace back, in `windowId` or a new window, resuming its conversation, or `sessionId` when given. */
  | { type: 'restore'; historyId: string; windowId: number | null; sessionId?: string }
  /** Forgets a removed workspace. */
  | { type: 'forget'; historyId: string }
  /** Forgets every archived workspace. */
  | { type: 'forgetAll' }
  /** Pastes text into the workspace's terminal without submitting it; answered with `sent`. */
  | { type: 'sendText'; id: string; text: string }
  /** Presses Enter in the workspace's terminal, once the panel has seen that the input box holds what it pasted; refused at a prompt, and answered with `sent`. */
  | { type: 'pressEnter'; id: string }
  /** What is usually said next, for the quick replies; answered with `replies`. `again` asks whether anything has changed since a turn ended, and looks less far. */
  | { type: 'listReplies'; id: string; again?: boolean }
  | { type: 'listSessions'; id: string }
  /** Searches what was said in every workspace's conversations, archived ones and earlier sessions included; answered with `conversationResults`. */
  | { type: 'searchConversations'; query: string }
  /** Ends the workspace's terminal and starts it again on this earlier session. */
  | { type: 'resumeSession'; id: string; sessionId: string }
  /**
   * Ends the workspace's terminal and starts a new conversation with Code Mode on or off. Claude cannot move a
   * conversation between the two, so the new one opens with a message pointing it at the one it continues.
   */
  | { type: 'switchCodeMode'; id: string; codeMode: boolean }
  | { type: 'listPrompts' }
  /** The loops in the loops file. */
  | { type: 'listLoops' }
  /** Runs a loop in a workspace, from its first step; a failure is answered with `sent`. */
  | { type: 'startLoop'; id: string; name: string }
  /** Ends a workspace's run; what claude is doing carries on. */
  | { type: 'stopLoop'; id: string }
  /** Carries a paused run on from its next step. */
  | { type: 'resumeLoop'; id: string }
  /** The loops file for the Loops view: the loops, its version, what is scheduled and what waits. */
  | { type: 'getLoopsEdit' }
  /**
   * Changes one loop in the loops file: `previous` names the loop changed (null adds one), `loop` is what it becomes
   * (null deletes it). Refused when the file has changed since `version`. Only the panel can do this: the HTTP API, and
   * so `cw` and the claudes that use it, cannot write the steps the helper sends.
   */
  | { type: 'saveLoop'; previous: string | null; loop: LoopEntry | null; version: string }
  /** Moves the loop `name` to just before `before` (null: to the end) in the loops file. Refused when the file has changed since `version`. */
  | { type: 'moveLoop'; name: string; before: string | null; version: string }
  /** Starts a loop where its entry says, as its schedule would. */
  /** `pr` starts it for a pull request, as `cw trigger --pr` does. */
  | { type: 'triggerLoop'; name: string; pr?: string }
  /** Takes a loop out of the line for a free slot. */
  | { type: 'cancelQueuedLoop'; name: string }
  /** Forgets the posts a watcher has handled, so it acts on them again. */
  | { type: 'forgetSeen'; key: string }
  /** Lets a watcher's folder run it unattended: search Teams, `cw seen <key>`, and `cw trigger` for these loops only. */
  | { type: 'writeWatcherSettings'; cwd: string; key: string; loops: string[]; prLoops: string[] }
  /** The slash commands and skills claude offers in the workspace's directory. */
  | { type: 'listCommands'; id: string }
  /** The slash commands and skills claude offers in a folder (`~` allowed; the default folder when empty), for the loop form. */
  | { type: 'listCommandsIn'; cwd: string }
  | { type: 'listTemplates' }
  | { type: 'listRepos' }
  /** A snapshot of the helper, the workspaces' sessions and their processes. */
  | { type: 'system' }
  | { type: 'admin'; request: AdminAction }
  | { type: 'systemLog' }
  /** The fields Settings can edit, with the prompts note's text. */
  | { type: 'getConfigEdit' }
  /** Writes the editable fields to config.json and applies them to new workspaces; `prompts` replaces the note's text, null leaves it. */
  | { type: 'saveConfigEdit'; values: ConfigEditValues; prompts: string | null }
  /** Fetches and reports whether a newer version of the app is available. */
  | { type: 'checkUpdates' }
  /** What the workspace's claude has recently done, from its transcript. */
  | { type: 'timeline'; id: string }
  /** Follow a workspace's activity: the reply, then an update after every event. Null stops following. */
  | { type: 'activity'; id: string | null }
  | { type: 'exportData' }
  /** Status and recent history of the workspace's repository. */
  | { type: 'git'; id: string }
  | { type: 'gitCommit'; id: string; sha: string }
  /** A file's diff against HEAD, or its change in commit `sha`. */
  | {
      type: 'gitDiff';
      id: string;
      path: string;
      sha?: string;
      /** The file's change since the branch forked from its base. */
      base?: boolean;
    }
  /** The paths of every file in the workspace's repository, for the Files tree. */
  | { type: 'fileTree'; id: string }
  /** A file of the workspace's repository, to read. */
  | { type: 'fileRead'; id: string; path: string }
  /** Stages or unstages `paths`; with no paths, everything. */
  | { type: 'gitStage'; id: string; paths: string[]; stage: boolean }
  /** Throws away the working-tree changes of `paths`, deleting untracked ones. */
  | { type: 'gitDiscard'; id: string; paths: string[] }
  /** Commits what is staged. */
  | { type: 'gitSave'; id: string; message: string }
  | { type: 'gitBranches'; id: string }
  | { type: 'gitChecks'; id: string }
  | { type: 'gitSwitch'; id: string; branch: string }
  /** `git push -u origin <branch>`. */
  | { type: 'gitPush'; id: string }
  /** Pushes, then opens a draft pull request for the branch with `gh pr create`. */
  | { type: 'gitCreatePr'; id: string }
  | { type: 'gitCompare'; id: string }
  | { type: 'refreshReviews' }
  /** Plays a sound, for a notification whose sound was chosen in Settings. */
  | { type: 'playSound'; sound: PlayableSound }
  | { type: 'prDetails'; url: string }
  /** The review threads on a pull request; read-only. */
  | { type: 'prThreads'; url: string };
