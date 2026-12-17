/** The command line of scripts/cw.ts, kept apart from the requests so it can be tested. */

import { KEYS } from '../shared/sessions/screen';

export interface CreateBody {
  name?: string;
  cwd?: string;
  url?: string;
  prompt?: string;
  pr?: string;
  worktree?: string;
  loop?: string;
}

export type Command =
  | { command: 'help' | 'list' | 'archived' | 'loops' | 'conductor' }
  | { command: 'loop'; ref: string; action: 'start'; name: string }
  | { command: 'loop'; ref: string; action: 'stop' | 'resume' | 'approve' }
  | { command: 'trigger'; name: string; pr: string | null; standalone?: true }
  | { command: 'seen'; key: string; ids: string[] }
  | { command: 'new'; body: CreateBody }
  | { command: 'focus' | 'rm' | 'status' | 'restore'; ref: string }
  | { command: 'wait'; ref: string; timeoutSeconds: number }
  | { command: 'send'; ref: string; text: string; submit: boolean }
  | { command: 'screen'; ref: string; lines: number | null }
  | { command: 'key'; ref: string; keys: string[] }
  | { error: string };

export const DEFAULT_WAIT_SECONDS = 600;

export const usage = [
  'Usage: cw <command>',
  '  list                                   every workspace and its status',
  '  status <workspace>                     its status, and what it is waiting on',
  '  wait <workspace> [--timeout SECONDS]   block until claude waits on you or finishes its turn (default 600)',
  '  new <name> [--cwd DIR] [--url URL] [--prompt TEXT] [--worktree BRANCH] [--loop NAME]',
  '  new --pr URL [--prompt TEXT] [--loop NAME]  a workspace for a pull request',
  '  focus <workspace>                      switch Chrome to it',
  '  send <workspace> [--submit] <text...>  paste text into its terminal; --submit sends it too',
  '  screen <workspace> [--lines N]         the last lines its terminal shows, as plain text',
  `  key <workspace> <key...>               press keys in its terminal: ${Object.keys(KEYS).join(', ')}`,
  '  loops                                  every loop in the loops file',
  '  loop <workspace> <name...>             run a loop in it, from its first step',
  '  loop <workspace> --stop | --resume | --approve   end its run, carry a paused one on, or send the gate step it waits at',
  '  trigger <loop...> [--pr <url>] [--standalone]  start a loop where its loops-file entry says, as its schedule would;',
  '                                         with --pr, in a new workspace for that pull request; with --standalone,',
  '                                         not nested under the workspace whose terminal runs it',
  '  seen <key> <id...>                     print the ids not seen before under key, and remember them',
  '  conductor                              open the workspace that directs the others, reachable from your phone',
  '  rm <workspace>                         end its session and archive it',
  '  archived                               every archived workspace',
  '  restore <archived workspace>           bring one back, resuming its conversation',
  '  help                                   this list (also --help or -h)',
  'A workspace is its id, ticket or name.',
].join('\n');

const OPTIONS: Record<string, keyof CreateBody> = {
  '--cwd': 'cwd',
  '--url': 'url',
  '--prompt': 'prompt',
  '--pr': 'pr',
  '--worktree': 'worktree',
  '--loop': 'loop',
};

export function parseCommand(argv: readonly string[]): Command {
  const [command, ...rest] = argv;
  switch (command) {
    case undefined:
      return { error: usage };
    case 'help':
    case '--help':
    case '-h':
      return { command: 'help' };
    case 'list':
    case 'archived':
    case 'loops':
    case 'conductor':
      return { command };
    case 'loop': {
      const [ref, ...words] = rest;
      if (!ref || ref.startsWith('--')) return { error: 'loop needs a workspace: its id, name or ticket.' };
      const action = words.length === 1 ? ({ '--stop': 'stop', '--resume': 'resume', '--approve': 'approve' } as const)[words[0]] : undefined;
      if (action) return { command, ref, action };
      const name = words.join(' ');
      if (!name || name.startsWith('--')) return { error: 'loop needs the name of a loop after the workspace, or --stop, --resume or --approve.' };
      return { command, ref, action: 'start', name };
    }
    case 'trigger': {
      // Run from a workspace's terminal, a trigger nests what it makes under that workspace; --standalone does not.
      const standalone = rest.includes('--standalone') ? { standalone: true as const } : {};
      const args = rest.filter((arg) => arg !== '--standalone');
      const at = args.indexOf('--pr');
      const words = at < 0 ? args : args.slice(0, at);
      const name = words.join(' ');
      if (!name || name.startsWith('--')) return { error: 'trigger needs the name of a loop.' };
      if (at < 0) return { command, name, pr: null, ...standalone };
      const after = args.slice(at + 1);
      if (after.length !== 1 || after[0].startsWith('--')) return { error: '--pr needs one pull request link, and nothing after it.' };
      return { command, name, pr: after[0], ...standalone };
    }
    case 'seen': {
      const [key, ...ids] = rest;
      if (!key || ids.length === 0) return { error: 'seen needs a key and at least one id.' };
      return { command, key, ids };
    }
    case 'new': {
      const body: CreateBody = {};
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i];
        if (arg.startsWith('--')) {
          const key = OPTIONS[arg];
          if (!key) return { error: `Unknown option "${arg}".` };
          const value = rest[++i];
          if (value === undefined) return { error: `${arg} needs a value.` };
          body[key] = value;
        } else if (body.name === undefined) body.name = arg;
        else return { error: `Unexpected argument "${arg}".` };
      }
      if (!body.name && !body.pr) return { error: 'new needs a name, or --pr.' };
      return { command: 'new', body };
    }
    case 'focus':
    case 'rm':
    case 'status':
    case 'restore':
      if (!rest[0]) return { error: `${command} needs a workspace: its id, name or ticket.` };
      return { command, ref: rest[0] };
    case 'wait': {
      const [ref, flag, value, extra] = rest;
      if (!ref || ref.startsWith('--')) return { error: 'wait needs a workspace: its id, name or ticket.' };
      if (flag === undefined) return { command, ref, timeoutSeconds: DEFAULT_WAIT_SECONDS };
      if (flag !== '--timeout') return { error: flag.startsWith('--') ? `Unknown option "${flag}".` : `Unexpected argument "${flag}".` };
      const timeoutSeconds = Number(value);
      if (value === undefined || !Number.isFinite(timeoutSeconds) || timeoutSeconds < 0) return { error: '--timeout needs a number of seconds.' };
      if (extra !== undefined) return { error: `Unexpected argument "${extra}".` };
      return { command, ref, timeoutSeconds };
    }
    case 'screen': {
      const [ref, flag, value, extra] = rest;
      if (!ref || ref.startsWith('--')) return { error: 'screen needs a workspace: its id, name or ticket.' };
      if (flag === undefined) return { command, ref, lines: null };
      const lines = Number(value);
      if (flag !== '--lines' || extra !== undefined || !Number.isInteger(lines) || lines < 1) return { error: 'screen takes only --lines and a whole number.' };
      return { command, ref, lines };
    }
    case 'key': {
      const [ref, ...keys] = rest;
      if (!ref) return { error: 'key needs a workspace: its id, name or ticket.' };
      const unknown = keys.find((key) => !Object.hasOwn(KEYS, key));
      if (keys.length === 0 || unknown !== undefined)
        return { error: `${unknown === undefined ? 'key needs a key to press' : `Unknown key "${unknown}"`}. Keys: ${Object.keys(KEYS).join(', ')}.` };
      return { command, ref, keys };
    }
    case 'send': {
      if (!rest[0]) return { error: 'send needs a workspace: its id, name or ticket.' };
      const submit = rest[1] === '--submit';
      const text = rest.slice(submit ? 2 : 1).join(' ');
      if (!text) return { error: 'send needs text after the workspace.' };
      return { command: 'send', ref: rest[0], text, submit };
    }
    default:
      return { error: `Unknown command "${command}".\n${usage}` };
  }
}

/** The workspace a person meant: by id, else ticket, else name, case ignored. */
export function findWorkspace<T extends { id: string; name: string; ticket: string | null }>(list: readonly T[], ref: string): T | undefined {
  const wanted = ref.toLowerCase();
  return list.find((ws) => ws.id === ref) ?? list.find((ws) => ws.ticket?.toLowerCase() === wanted) ?? list.find((ws) => ws.name.toLowerCase() === wanted);
}
