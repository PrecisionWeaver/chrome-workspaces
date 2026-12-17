import { execFile } from 'node:child_process';
import { errorMessage } from '../../../shared/protocol/errors';
import { inheritedEnv } from '../pty/session';

export interface CheckResult {
  ok: boolean;
  /** Why it failed, for the step sent again: the command, its exit code and the end of what it printed. Empty when it passed. */
  output: string;
}

// A test run can take a while; one that hangs must not hold the loop for ever.
const TIMEOUT_MS = 10 * 60_000;
// Where a test run says what failed is at the end, and the step it goes back into should stay short.
const MAX_LINES = 40;

/**
 * Runs a repeating step's check: `command` from the person's loops file, through their login shell in the folder the
 * workspace's claude is in, with the same environment its terminal gets. It never throws; a command that cannot run,
 * or runs too long, fails.
 */
export function runCheck(
  shell: string,
  command: string,
  cwd: string,
  { env = {}, timeoutMs = TIMEOUT_MS, maxLines = MAX_LINES }: { env?: Record<string, string>; timeoutMs?: number; maxLines?: number } = {},
): Promise<CheckResult> {
  return new Promise((resolve) => {
    execFile(
      shell,
      ['-lc', command],
      { cwd, env: { ...inheritedEnv(), ...env }, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (!error) return resolve({ ok: true, output: '' });
        const failure = error as NodeJS.ErrnoException & { code?: number | string; killed?: boolean };
        if (failure.killed) return resolve({ ok: false, output: `\`${command}\` ran past its time limit, so it was stopped.` });
        if (typeof failure.code !== 'number') return resolve({ ok: false, output: `could not run \`${command}\`: ${errorMessage(error)}` });
        const lines = `${stdout}${stdout && !stdout.endsWith('\n') ? '\n' : ''}${stderr}`.trimEnd().split('\n');
        const tail = lines.length > maxLines ? ['…', ...lines.slice(-(maxLines - 1))] : lines;
        resolve({ ok: false, output: `\`${command}\` exited ${failure.code}:\n${tail.join('\n')}` });
      },
    );
  });
}
