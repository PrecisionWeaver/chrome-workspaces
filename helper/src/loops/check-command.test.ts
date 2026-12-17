import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { runCheck } from './check-command';

const dir = () => realpathSync(mkdtempSync(`${tmpdir()}/cw-check-`));

describe('runCheck', () => {
  it('passes when the command exits 0, in the folder it is given', async () => {
    const cwd = dir();
    expect(await runCheck('/bin/sh', 'test "$(pwd)" = "$CW_EXPECT"', cwd, { env: { CW_EXPECT: cwd } })).toEqual({ ok: true, output: '' });
  });

  it('fails with the exit code and the end of what it printed, both streams', async () => {
    const result = await runCheck('/bin/sh', 'echo first; echo oops >&2; exit 3', dir());
    expect(result.ok).toBe(false);
    expect(result.output).toBe('`echo first; echo oops >&2; exit 3` exited 3:\nfirst\noops');
  });

  it('keeps only the last lines of a long output, which is where a test run says what failed', async () => {
    const result = await runCheck('/bin/sh', 'for i in $(seq 1 200); do echo "line $i"; done; exit 1', dir(), { maxLines: 5 });
    expect(result.output.split('\n').slice(1)).toEqual(['…', 'line 197', 'line 198', 'line 199', 'line 200']);
  });

  it('fails a command that runs past its time, and says so', async () => {
    const result = await runCheck('/bin/sh', 'sleep 5', dir(), { timeoutMs: 200 });
    expect(result).toEqual({ ok: false, output: '`sleep 5` ran past its time limit, so it was stopped.' });
  });

  it('fails when the folder is gone, rather than throwing', async () => {
    const result = await runCheck('/bin/sh', 'true', '/nonexistent/cw-check');
    expect(result.ok).toBe(false);
    expect(result.output).toContain('could not run');
  });

  it('leaves the markers of a Claude session out of the environment, as the terminals do', async () => {
    process.env.CLAUDE_CODE_SSE_PORT = '1';
    try {
      expect((await runCheck('/bin/sh', 'test -z "$CLAUDE_CODE_SSE_PORT"', dir())).ok).toBe(true);
    } finally {
      delete process.env.CLAUDE_CODE_SSE_PORT;
    }
  });
});
