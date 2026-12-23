// What a workspace is, as the helper stores it and the panel lists it. Shared by the helper and the extension bundle — keep this free of Node imports.

/** Colors a workspace can be marked with; the names Chrome uses for tab groups. */
export const WORKSPACE_COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'] as const;

export type WorkspaceColor = (typeof WORKSPACE_COLORS)[number];

/** A removed workspace, kept so it can be restored. */
export interface HistoryEntry {
  id: string;
  name: string;
  cwd: string;
  ticket: string | null;
  url: string | null;
  pr: string | null;
  model: string | null;
  /** Absent in entries from before this was kept. */
  codeMode?: boolean | null;
  /** Absent in entries from before this was kept. */
  remote?: boolean;
  tabs: string[];
  pinned: boolean;
  color: WorkspaceColor | null;
  /** Its claude session, resumed when restored. */
  resumeId: string | null;
  /** The id the workspace had, which its session files are kept under; absent in entries from before this was kept. */
  workspaceId?: string;
  closedAt: string;
}

export interface Workspace {
  /** `ws-<8 hex>`; also the id of its terminal session. */
  id: string;
  /** Ticket key or a user-chosen name. */
  name: string;
  ticket: string | null;
  cwd: string;
  /** First URL to open in a new window for this workspace, e.g. its Jira ticket. */
  url: string | null;
  /** The window it lives in; several workspaces can share one. */
  windowId: number | null;
  /** The Chrome tab group holding its tabs, for a workspace that shares a window; null when it has none. */
  groupId: number | null;
  /** Whether it was last open as a tab group. A Chrome restart frees its window and group, and this is what reopens it as a group in the focused window rather than in a window of its own. */
  grouped: boolean;
  /** Kept at the top of the list. */
  pinned: boolean;
  color: WorkspaceColor | null;
  /** A claude session to resume the first time this workspace's terminal starts. */
  resume: string | null;
  /** `claude --model` value; null uses the helper's `defaultModel`. */
  model: string | null;
  /**
   * Whether its claude starts in Code Mode: true turns it on, false keeps it off (Claude in Chrome and computer use
   * need it off), null leaves it to claude's own settings. A conversation stays in the mode it started in.
   */
  codeMode: boolean | null;
  /** Whether its claude starts with Remote Control on, so the conversation can be carried on from claude.ai/code or the Claude mobile app. */
  remote: boolean;
  /** Tab URLs last seen in its window or group; used to re-pair after Chrome restarts. */
  lastTabUrls: string[];
  /** GitHub PR URL the workspace was created to work on. */
  pr: string | null;
  /** First message for claude; cleared once a session has started with it. */
  prompt: string | null;
  /** The workspace whose `cw trigger` made this one, e.g. a watcher; the list nests it there while that workspace is around. */
  parent: string | null;
  /** The loop a run of which made this workspace; the loop's card in the Loops view lists it. */
  loop: string | null;
  createdAt: string;
}

export type WorkspaceStatus = 'needs_input' | 'working' | 'idle' | null;

/** One of a workspace's claude sessions, for picking an earlier conversation to resume. */
export interface PastSession {
  id: string;
  startedAt: string;
  /** Live status when it is the running one, else null. */
  status: WorkspaceStatus;
  /** The first words typed to it, when its hooks recorded them. */
  firstPrompt: string | null;
  /** The Code Mode setting it was started with; null when that was left to claude's own settings. */
  codeMode: boolean | null;
}

/** A message in one of a workspace's conversations that matched a search from the command palette. */
export interface ConversationHit {
  /** The live workspace it was said in; null when the workspace is archived. */
  workspaceId: string | null;
  /** The archived workspace's history entry, for restoring it; null when the workspace is live. */
  historyId: string | null;
  /** The workspace's name. */
  name: string;
  who: 'you' | 'claude';
  /** When it was said, ISO 8601; '' when the transcript did not record it. */
  at: string;
  /** A line around the match, and where the match sits in it (`start` to `end`, as for `slice`). */
  snippet: string;
  start: number;
  end: number;
}

/**
 * What a workspace at `needs_input` waits on, from claude's Notification: its type (`permission_prompt`, `idle_prompt`, ...) and its words;
 * `api_error` for a turn an error ended. An `idle` workspace has one only once claude has answered a turn: `TURN_OVER`.
 */
export interface WaitingOn {
  type: string;
  message: string;
}

/** The type of what an idle workspace waits on once its claude has answered a turn: your next message, whenever you like. */
export const TURN_OVER = 'turn_over';

/** One reusable prompt from the vault note, under the bold heading above it. */
export interface Prompt {
  section: string;
  text: string;
}

/** A slash command or skill claude offers in a workspace's directory, from a plugin, `~/.claude` or the project's `.claude`. */
export interface SlashCommand {
  /** What follows the slash when typed: `ai-tooling:quest` for a plugin's, `deploy` for one of your own. */
  name: string;
  kind: 'command' | 'skill';
  description: string;
  /** The arguments it takes, as its frontmatter writes them; empty when it says nothing. */
  argumentHint: string;
}

/** A git repo that a new workspace can start in. */
export interface Repo {
  name: string;
  path: string;
  /** The folder it was found in, to tell apart repos that share a name. */
  root: string;
}
