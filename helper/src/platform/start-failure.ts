import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { homedir } from 'node:os';

/** Why the helper last ended on an error, and when (ISO 8601). */
export interface StartFailure {
  reason: string;
  at: string;
}

const TAIL_BYTES = 64 * 1024;
const STAMPED = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) (.*)$/;
// Up and listening, or told to stop: an error from before either is over.
const OVER = /^(chrome-workspaces helper on |stopping on )/;
const CRASHED = 'error: crashed: ';
// What node prints of an error from before main.ts could log one, such as a package that is not installed.
const BARE_ERROR = /^\w*Error(?: \[\w+\])?: (.+)$/;
// The last line node prints when an error ends it.
const NODE_ENDED = /^Node\.js v\d/;

/** The error that ended the helper, from the end of its log; null when it has started or been stopped since. */
export function startFailure(log: string, writtenAt: Date, home = homedir()): StartFailure | null {
  let failure: StartFailure | null = null;
  let bare: string | null = null;
  let logged: string | null = null;
  for (const line of log.split('\n')) {
    const [, time, text] = STAMPED.exec(line) ?? [];
    if (text !== undefined && OVER.test(text)) {
      failure = null;
      bare = null;
    } else if (text?.startsWith(CRASHED)) {
      // The log's times are local, and a date and time with no zone reads as local.
      failure = { reason: text.slice(CRASHED.length), at: new Date(time.replace(' ', 'T')).toISOString() };
      logged = text.slice(CRASHED.length);
      bare = null;
    } else if (NODE_ENDED.test(line)) {
      // Node prints one that main.ts logged again.
      if (bare && bare !== logged) failure = { reason: bare, at: writtenAt.toISOString() };
      bare = null;
      logged = null;
    } else {
      bare ??= BARE_ERROR.exec(line)?.[1] ?? null;
    }
  }
  return failure && { ...failure, reason: plain(failure.reason, home) };
}

function plain(reason: string, home: string): string {
  const port = /EADDRINUSE.*:(\d+)$/.exec(reason);
  if (port) return `port ${port[1]} is taken by another program, or by a helper started by hand`;
  return reason.replaceAll(`${home}/`, '~/');
}

/** As `startFailure`, from the log file; null when there is none to read. */
export function readStartFailure(file: string): StartFailure | null {
  let fd: number;
  try {
    fd = openSync(file, 'r');
  } catch {
    return null;
  }
  try {
    const { size, mtime } = fstatSync(fd);
    const tail = Buffer.alloc(Math.min(size, TAIL_BYTES));
    readSync(fd, tail, 0, tail.length, size - tail.length);
    return startFailure(tail.toString('utf8'), mtime);
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}
