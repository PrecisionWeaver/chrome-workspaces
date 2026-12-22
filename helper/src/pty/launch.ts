import { MODEL_PATTERN, MONITOR_SESSION, SHELL_SESSION } from '../../../shared/protocol/protocol';
import { CODE_MODE_ENV, CW_CODE_MODE_ENV } from '../../../shared/protocol/session-file';
import type { Workspace } from '../../../shared/protocol/workspace';
import { CLAUDE_SESSION_ID } from '../claude/session-id';
import { isZsh } from '../claude/shell-init';
import type { SessionSpec } from './session';

/** An awk program that reads `claude agents --json`, split at its quotes, and prints the job id of the session `cw_session`. */
const JOB_OF_SESSION =
  '/^ *[{]/ { id = ""; found = 0 } $2 == "id" { id = $4 } $2 == "sessionId" && $4 == cw_session { found = 1 } /^ *[}]/ && found { print id; exit }';

export interface LaunchOptions {
  shell: string;
  /** Claude session to resume; by id because workspaces can share a cwd, which defeats `--continue`. */
  resumeId: string | null;
  /** Where to start, when that is not the workspace's own directory (a worktree claude was last working in). */
  cwd?: string;
  /** Used by workspaces that did not pick a model. */
  defaultModel?: string | null;
  /** `claudeCommand` from the config, already checked to be a bare command name. */
  command?: string;
  /** `claudeArgs` from the config, already checked to be plain words. */
  args?: string[];
  /** A claude settings file that adds the status hooks, from `writeHooksFile`; null leaves claude without them. */
  hooksFile?: string | null;
  /** A folder holding `cw`, put last on the PATH so claude can run it in a workspace where it was never linked. */
  binDir?: string | null;
  /** A folder of zsh startup files (`writeZshStartupFiles`) for the shell left behind, so a claude started in it by hand has the hooks too; null leaves that shell as it is. */
  zshDir?: string | null;
}

/**
 * The system monitor: btop when the login shell can find it, else top. The session ends when the program quits,
 * and `server.ts` ends it when the panel stops looking, so nothing keeps sampling the machine unseen.
 */
export function monitorSpec(shell: string, cwd: string): SessionSpec {
  return { id: MONITOR_SESSION, command: shell, args: ['-l', '-i', '-c', 'if command -v btop >/dev/null 2>&1; then exec btop; else exec top; fi'], cwd };
}

/**
 * A plain login shell. It has no workspace id, so a `claude` typed into it is not tracked, and it stays running
 * when the panel stops looking, so a dev server started in it keeps going; exiting the shell ends the session.
 */
export function shellSpec(shell: string, cwd: string, id = SHELL_SESSION): SessionSpec {
  return { id, command: shell, args: ['-l', '-i'], cwd };
}

/**
 * Runs claude inside a login shell, leaving the shell behind when claude quits. A configured wrapper
 * command must pass claude's arguments through; claude itself is the fallback when the shell cannot find it.
 */
export function launchSpec(
  workspace: Workspace,
  { shell, resumeId, cwd, defaultModel = null, command = 'claude', args: extra = [], hooksFile = null, binDir = null, zshDir = null }: LaunchOptions,
): SessionSpec {
  const env: Record<string, string> = { CW_WORKSPACE_ID: workspace.id };
  if (workspace.ticket) env.DEVSPACE_TICKET = workspace.ticket;
  // The terminal's environment outranks the user's settings file, so this decides the mode either way; unset, those settings do.
  if (workspace.codeMode !== null) env[CODE_MODE_ENV] = env[CW_CODE_MODE_ENV] = workspace.codeMode ? '1' : '0';

  // The pattern keeps quotes and spaces out, so the value is safe inside single quotes.
  const model = workspace.model ?? defaultModel;
  let args = extra.map((arg) => ` '${arg}'`).join('');
  if (model && MODEL_PATTERN.test(model)) args += ` --model '${model}'`;
  let prompt = '';
  let cleanup = '';
  let attach = '';
  if (resumeId && CLAUDE_SESSION_ID.test(resumeId)) {
    args += ` --resume ${resumeId}`;
    // A session still running in the background (claude keeps one alive when its terminal goes, as at a helper restart)
    // cannot be resumed, so a failed resume attaches to it when claude lists it. It attaches by the job's id, which is not
    // the session's once a `/clear` has started a new session in the job.
    attach = ` || { cw_job="$(claude agents --json 2>/dev/null | awk -F'"' '${JOB_OF_SESSION}' cw_session=${resumeId})"; [ -n "$cw_job" ] && claude attach "$cw_job"; }`;
  } else if (workspace.prompt) {
    // The shell expands the prompt from the environment, so its text is never parsed as shell syntax.
    env.CW_PROMPT = workspace.prompt;
    // One that starts with a dash (a bulleted list) would be read as an option. Only then, since a wrapper may add options after ours, which `--` would turn into text.
    prompt = `${workspace.prompt.startsWith('-') ? ' --' : ''} "$CW_PROMPT"`;
    cleanup = 'unset CW_PROMPT; ';
  }
  // Named after the workspace, which is how it is found in claude.ai/code and the mobile app; through the environment, so the name is never parsed as shell syntax.
  if (workspace.remote) {
    env.CW_REMOTE_NAME = workspace.name;
    args += ' --remote-control "$CW_REMOTE_NAME"';
  }
  // Through the environment, like the prompt, so the path is never parsed as shell syntax.
  if (hooksFile) {
    env.CW_HOOKS = hooksFile;
    args += ' --settings "$CW_HOOKS"';
  }
  // After every option, as nothing past a `--` is read as one.
  args += prompt;
  // Last, so a `cw` the person linked themselves is the one found; set after the login shell has built its own PATH.
  let path = '';
  if (binDir) {
    env.CW_BIN_DIR = binDir;
    path = 'export PATH="$PATH:$CW_BIN_DIR"; ';
  }
  // The shell left behind reads our startup files, which run the person's own and then wrap `claude`; their ZDOTDIR is kept for those files to find theirs.
  let left = `exec ${shell} -l -i`;
  if (zshDir && hooksFile && isZsh(shell)) {
    env.CW_ZSH_DIR = zshDir;
    left = `CW_USER_ZDOTDIR="\${ZDOTDIR-}" ZDOTDIR="$CW_ZSH_DIR" ${left}`;
  }
  const claude = command === 'claude' ? `claude${args}` : `if command -v ${command} >/dev/null 2>&1; then ${command}${args}; else claude${args}; fi`;

  return {
    id: workspace.id,
    command: shell,
    args: ['-l', '-i', '-c', `${path}${claude}${attach}; ${cleanup}${left}`],
    cwd: cwd ?? workspace.cwd,
    env,
  };
}
