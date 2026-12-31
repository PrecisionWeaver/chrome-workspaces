import {
  MAX_CONVERSATION_QUERY,
  MAX_PROMPT_LENGTH,
  MAX_SEND_TEXT,
  MAX_TAB_URLS,
  MAX_URL_LENGTH,
  MIN_CONVERSATION_QUERY,
  MODEL_PATTERN,
  type ClientMessage,
  type ControlToHelper,
} from '../../../shared/protocol/protocol';
import { WORKSPACE_COLORS } from '../../../shared/protocol/workspace';
import { isBranchName } from '../../../shared/workspaces/branch-name';
import { MAX_LOOP_NAME, MAX_LOOPS } from '../../../shared/workspaces/loops';
import { isCustomSound, isPlayableSound, MAX_SOUND_BYTES } from '../../../shared/workspaces/notification-sounds';
import { SEEN_KEY } from '../../../shared/workspaces/teams-watcher';
import { CLAUDE_SESSION_ID } from '../claude/session-id';
import { isPullRequestUrl } from '../git/pr-workspace';

/** Validation of the messages an extension context sends to the helper; anything that fails is dropped. */

/** A Chrome window or tab group id: a positive integer (`-1` means none, and is never a workspace's). */
function isWindowId(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) > 0;
}

function isWebUrl(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_URL_LENGTH && /^https?:\/\/\S+$/i.test(value);
}

function isWorkspaceName(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 80;
}

function isLoopName(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_LOOP_NAME;
}

function isPathList(value: unknown): boolean {
  return Array.isArray(value) && value.length <= 500 && value.every((p) => typeof p === 'string' && p.length > 0 && p.length <= 1024);
}

// The editable config fields: short strings, none of them containing a line break.
function isConfigEditValues(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return ['defaultCwd', 'defaultModel', 'claudeCommand', 'promptsFile', 'loopUsageLimit'].every(
    (key) => typeof v[key] === 'string' && (v[key] as string).length <= 1024 && !/[\r\n]/.test(v[key] as string),
  );
}

// A terminal's size; node-pty throws on zero or a non-number, and nothing real is this large.
function isTerminalSize(value: unknown): boolean {
  return Number.isInteger(value) && (value as number) > 0 && (value as number) <= 1000;
}

/** Validation of what a terminal view sends on `/attach`; anything that fails is dropped. */
export function isClientMessage(value: unknown): value is ClientMessage {
  if (typeof value !== 'object' || value === null) return false;
  const m = value as Record<string, unknown>;
  switch (m.type) {
    case 'input':
      return typeof m.data === 'string';
    case 'resize':
      return isTerminalSize(m.cols) && isTerminalSize(m.rows);
    case 'file':
      return typeof m.name === 'string' && typeof m.data === 'string';
    default:
      return false;
  }
}

const PLAIN_ACTIONS = new Set(['applyUpdate', 'restartHelper', 'stopHelper', 'clearUploads', 'clearLog', 'pruneWorktrees', 'checkGh']);

function isAdminAction(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  if (typeof r.action !== 'string') return false;
  if (PLAIN_ACTIONS.has(r.action)) return true;
  if (r.action === 'restartSession' || r.action === 'endShell') return typeof r.id === 'string';
  // Four base64 characters carry three bytes.
  if (r.action === 'addSound')
    return typeof r.name === 'string' && r.name.length <= 255 && typeof r.data === 'string' && r.data.length <= Math.ceil(MAX_SOUND_BYTES / 3) * 4;
  if (r.action === 'removeSound') return isCustomSound(r.sound);
  if (r.action === 'killProcess')
    return typeof r.id === 'string' && Number.isInteger(r.pid) && (r.pid as number) > 1 && (r.force === undefined || typeof r.force === 'boolean');
  return false;
}

export function isControlToHelper(value: unknown): value is ControlToHelper {
  if (typeof value !== 'object' || value === null) return false;
  const m = value as Record<string, unknown>;
  switch (m.type) {
    case 'pair':
      return typeof m.id === 'string' && isWindowId(m.windowId) && (m.groupId === undefined || isWindowId(m.groupId));
    case 'join':
      return typeof m.id === 'string' && isWindowId(m.windowId);
    case 'unpair':
      return isWindowId(m.windowId);
    case 'unpairGroup':
      return isWindowId(m.groupId);
    case 'tabs':
      // Every web tab of a window, saved as what re-pairs it after a restart: bounded, but far more than a new workspace's own list.
      return (
        isWindowId(m.windowId) &&
        (m.groupId === undefined || isWindowId(m.groupId)) &&
        Array.isArray(m.urls) &&
        m.urls.length <= 500 &&
        m.urls.every((u) => typeof u === 'string' && u.length <= MAX_URL_LENGTH)
      );
    case 'remove':
      return typeof m.id === 'string' && (m.closeTabs === undefined || typeof m.closeTabs === 'boolean');
    case 'restore':
      return (
        typeof m.historyId === 'string' &&
        (m.windowId === null || isWindowId(m.windowId)) &&
        (m.sessionId === undefined || (typeof m.sessionId === 'string' && CLAUDE_SESSION_ID.test(m.sessionId)))
      );
    case 'forget':
      return typeof m.historyId === 'string';
    case 'forgetAll':
      return true;
    case 'rename':
      return typeof m.id === 'string' && isWorkspaceName(m.name);
    case 'mark':
      return (
        typeof m.id === 'string' &&
        (m.pinned === undefined || typeof m.pinned === 'boolean') &&
        (m.color === undefined || m.color === null || (WORKSPACE_COLORS as readonly string[]).includes(m.color as string)) &&
        (m.parent === undefined || m.parent === null)
      );
    case 'sendText':
      return typeof m.id === 'string' && typeof m.text === 'string' && m.text.length > 0 && m.text.length <= MAX_SEND_TEXT;
    case 'order':
      return Array.isArray(m.ids) && m.ids.length <= 500 && m.ids.every((id) => typeof id === 'string');
    case 'move':
      return typeof m.id === 'string' && Number.isInteger(m.index) && (m.index as number) >= 0;
    case 'create':
      return (
        isWorkspaceName(m.name) &&
        (m.windowId === null || isWindowId(m.windowId)) &&
        (m.pr === undefined || (typeof m.pr === 'string' && isPullRequestUrl(m.pr))) &&
        (m.prompt === undefined || (typeof m.prompt === 'string' && m.prompt.length <= MAX_PROMPT_LENGTH)) &&
        (m.cwd === undefined || (typeof m.cwd === 'string' && m.cwd.length <= 1024)) &&
        (m.model === undefined || (typeof m.model === 'string' && MODEL_PATTERN.test(m.model))) &&
        (m.codeMode === undefined || typeof m.codeMode === 'boolean') &&
        (m.remote === undefined || typeof m.remote === 'boolean') &&
        (m.color === undefined || (WORKSPACE_COLORS as readonly string[]).includes(m.color as string)) &&
        (m.group === undefined || typeof m.group === 'boolean') &&
        (m.urls === undefined || (Array.isArray(m.urls) && m.urls.length <= MAX_TAB_URLS && m.urls.every(isWebUrl))) &&
        (m.worktree === undefined || isBranchName(m.worktree)) &&
        (m.loop === undefined || isLoopName(m.loop))
      );
    case 'timeline':
    case 'listSessions':
      return typeof m.id === 'string';
    case 'searchConversations':
      return typeof m.query === 'string' && m.query.trim().length >= MIN_CONVERSATION_QUERY && m.query.length <= MAX_CONVERSATION_QUERY;
    case 'resumeSession':
      return typeof m.id === 'string' && typeof m.sessionId === 'string' && CLAUDE_SESSION_ID.test(m.sessionId);
    case 'switchCodeMode':
      return typeof m.id === 'string' && typeof m.codeMode === 'boolean';
    case 'activity':
      return m.id === null || typeof m.id === 'string';
    case 'system':
    case 'systemLog':
    case 'exportData':
    case 'checkUpdates':
    case 'getConfigEdit':
      return true;
    case 'saveConfigEdit':
      return isConfigEditValues(m.values) && (m.prompts === null || (typeof m.prompts === 'string' && m.prompts.length <= 600_000));
    case 'admin':
      return isAdminAction(m.request);
    case 'git':
      return typeof m.id === 'string';
    case 'gitCommit':
      return typeof m.id === 'string' && typeof m.sha === 'string' && /^[0-9a-f]{7,40}$/.test(m.sha);
    case 'gitDiff':
      return (
        typeof m.id === 'string' &&
        typeof m.path === 'string' &&
        m.path.length > 0 &&
        m.path.length <= 1024 &&
        (m.sha === undefined || (typeof m.sha === 'string' && /^[0-9a-f]{7,40}$/.test(m.sha))) &&
        (m.base === undefined || typeof m.base === 'boolean')
      );
    case 'fileRead':
      return typeof m.id === 'string' && typeof m.path === 'string' && m.path.length > 0 && m.path.length <= 1024;
    case 'fileTree':
    case 'gitBranches':
    case 'gitChecks':
    case 'gitCompare':
    case 'gitPush':
    case 'gitCreatePr':
      return typeof m.id === 'string';
    case 'gitStage':
      return typeof m.id === 'string' && typeof m.stage === 'boolean' && isPathList(m.paths);
    case 'gitDiscard':
      return typeof m.id === 'string' && isPathList(m.paths);
    case 'gitSave':
      return typeof m.id === 'string' && typeof m.message === 'string' && m.message.length <= 10_000;
    case 'gitSwitch':
      return typeof m.id === 'string' && typeof m.branch === 'string' && m.branch.length > 0 && m.branch.length <= 255;
    case 'listReplies':
      return typeof m.id === 'string' && (m.again === undefined || typeof m.again === 'boolean');
    case 'pressEnter':
    case 'listCommands':
      return typeof m.id === 'string';
    case 'listCommandsIn':
      return typeof m.cwd === 'string' && m.cwd.length <= 1024;
    case 'startLoop':
      return typeof m.id === 'string' && isLoopName(m.name);
    case 'stopLoop':
    case 'resumeLoop':
      return typeof m.id === 'string';
    case 'saveLoop':
      // The entry itself is read by the same parser as the file before anything is written.
      return (
        (m.previous === null || isLoopName(m.previous)) &&
        typeof m.version === 'string' &&
        m.version.length <= 64 &&
        (m.loop === null || (typeof m.loop === 'object' && !Array.isArray(m.loop) && JSON.stringify(m.loop).length <= 200_000))
      );
    case 'moveLoop':
      return isLoopName(m.name) && (m.before === null || isLoopName(m.before)) && typeof m.version === 'string' && m.version.length <= 64;
    case 'triggerLoop':
      return isLoopName(m.name) && (m.pr === undefined || (typeof m.pr === 'string' && isPullRequestUrl(m.pr)));
    case 'cancelQueuedLoop':
      return isLoopName(m.name);
    case 'forgetSeen':
      return typeof m.key === 'string' && SEEN_KEY.test(m.key);
    case 'writeWatcherSettings':
      return (
        typeof m.cwd === 'string' &&
        m.cwd.trim().length > 0 &&
        m.cwd.length <= 1024 &&
        !/[\r\n]/.test(m.cwd) &&
        typeof m.key === 'string' &&
        SEEN_KEY.test(m.key) &&
        Array.isArray(m.loops) &&
        m.loops.length <= MAX_LOOPS &&
        m.loops.every(isLoopName) &&
        Array.isArray(m.prLoops) &&
        m.prLoops.length <= MAX_LOOPS &&
        m.prLoops.every(isLoopName)
      );
    case 'playSound':
      return isPlayableSound(m.sound);
    case 'ping':
    case 'listPrompts':
    case 'listLoops':
    case 'getLoopsEdit':
    case 'listTemplates':
    case 'listRepos':
    case 'refreshReviews':
      return true;
    case 'prDetails':
    case 'prThreads':
      return typeof m.url === 'string' && isPullRequestUrl(m.url);
    default:
      return false;
  }
}
