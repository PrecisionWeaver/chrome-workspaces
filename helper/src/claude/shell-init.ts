import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

/**
 * claude's own subcommands, which manage it rather than start a conversation, so they are run as typed. A name
 * missing here only costs a `--settings` the subcommand may refuse; a conversation is never mistaken for one.
 */
const SUBCOMMANDS = [
  'accept-program',
  'agents',
  'attach',
  'auth',
  'auto-mode',
  'config',
  'doctor',
  'gateway',
  'import',
  'install',
  'kill',
  'logs',
  'mcp',
  'migrate-installer',
  'plugin',
  'plugins',
  'purge',
  'remote-control',
  'respawn',
  'rm',
  'setup-token',
  'stop',
  'ultrareview',
  'update',
  'upgrade',
];

const STARTUP_FILES = ['.zshenv', '.zprofile', '.zshrc', '.zlogin'] as const;

// Each file runs the person's own from where zsh would have read it, then points zsh back here for the next one.
const USER_FILE = (name: string) => `if [[ -n "$CW_USER_ZDOTDIR" ]]; then ZDOTDIR="$CW_USER_ZDOTDIR"; else unset ZDOTDIR; fi
[[ -f "\${ZDOTDIR:-$HOME}/${name}" ]] && source "\${ZDOTDIR:-$HOME}/${name}"`;

// The system zshrc names the history file from ZDOTDIR while that is still this folder, so it is put back where the person's history is.
const HISTORY = `[[ "$HISTFILE" == "$CW_ZSH_DIR"/* ]] && HISTFILE="\${CW_USER_ZDOTDIR:-$HOME}/\${HISTFILE:t}"`;

// Defined after the person's .zshrc, so nothing there replaces it. The hooks go first: claude takes options before a prompt.
const CLAUDE_FUNCTION = `function claude {
  if [[ -n "$CW_WORKSPACE_ID" && -r "$CW_HOOKS" ]]; then
    case "$1" in
      ${SUBCOMMANDS.join('|')}) command claude "$@" ;;
      *) command claude --settings "$CW_HOOKS" "$@" ;;
    esac
  else
    command claude "$@"
  fi
}`;

/**
 * The zsh startup files for the shell a workspace is left with when its claude quits. They run the person's own
 * startup files unchanged, and then wrap `claude` so one started by hand reports its status as the first one did:
 * the hooks reach claude through `--settings`, which only the helper's own launch would otherwise pass.
 */
export function zshStartupFiles(): Record<(typeof STARTUP_FILES)[number], string> {
  const again = 'ZDOTDIR="$CW_ZSH_DIR"';
  // The last file zsh reads leaves ZDOTDIR as the person had it, for whatever the shell starts from then on.
  const done = 'if [[ -n "$CW_USER_ZDOTDIR" ]]; then export ZDOTDIR="$CW_USER_ZDOTDIR"; else unset ZDOTDIR; fi\nunset CW_USER_ZDOTDIR';
  return {
    '.zshenv': `${USER_FILE('.zshenv')}\n${again}\n`,
    '.zprofile': `${USER_FILE('.zprofile')}\n${again}\n`,
    '.zshrc': `${HISTORY}\n${USER_FILE('.zshrc')}\n${CLAUDE_FUNCTION}\n${again}\n`,
    '.zlogin': `${USER_FILE('.zlogin')}\n${done}\n`,
  };
}

/** Whether the workspace's shell is one these startup files are for. */
export const isZsh = (shell: string): boolean => basename(shell) === 'zsh';

/** Writes the startup files and returns their folder, to be the left-behind shell's ZDOTDIR. Rewritten on every start, as the hooks file is. */
export function writeZshStartupFiles(dataDir: string): string {
  const dir = join(dataDir, 'shell', 'zsh');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const [name, text] of Object.entries(zshStartupFiles())) {
    const tmp = join(dir, `${name}.${process.pid}.tmp`);
    writeFileSync(tmp, text, { mode: 0o600 });
    renameSync(tmp, join(dir, name));
  }
  return dir;
}
