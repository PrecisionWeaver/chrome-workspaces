import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readStartFailure, startFailure } from './start-failure';

const WRITTEN = new Date('2026-01-02T12:00:00Z');
const read = (...lines: string[]) => startFailure(lines.join('\n'), WRITTEN, '/Users/me');
const UP = '2026-01-02 03:00:00 chrome-workspaces helper on 127.0.0.1:4178 for extension abc';
const CRASH = '2026-01-02 03:04:05 error: crashed: /Users/me/.chrome-workspaces/config.json is not valid JSON: Unexpected end of JSON input';
const TRACE = [
  '/src/config.ts:109',
  'Error: /Users/me/.chrome-workspaces/config.json is not valid JSON: Unexpected end of JSON input',
  '    at parseConfig',
  '',
  'Node.js v24.1.0',
];

describe('startFailure', () => {
  it('gives the error that ended the helper, when it did, and the home folder as ~', () => {
    expect(read(UP, CRASH, ...TRACE, '')).toEqual({
      reason: '~/.chrome-workspaces/config.json is not valid JSON: Unexpected end of JSON input',
      at: new Date(2026, 0, 2, 3, 4, 5).toISOString(),
    });
  });

  it('gives none once the helper has started or been stopped since', () => {
    expect(read(CRASH, ...TRACE, UP)).toBeNull();
    expect(read(CRASH, ...TRACE, '2026-01-02 03:05:00 stopping on SIGTERM, ending 0 terminals')).toBeNull();
    expect(read(UP, '2026-01-02 03:05:00 error: could not save the log')).toBeNull();
    expect(read('')).toBeNull();
  });

  it('reads an error from before the helper could log one', () => {
    const missing = "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'ws' imported from /src/server.ts";
    expect(read(UP, missing, '    at resolve', '', 'Node.js v24.1.0')).toEqual({
      reason: "Cannot find package 'ws' imported from /src/server.ts",
      at: WRITTEN.toISOString(),
    });
    // One that did not end the helper is only something it printed.
    expect(read(UP, missing)).toBeNull();
  });

  it('says a taken port in words', () => {
    expect(read('2026-01-02 03:04:05 error: crashed: listen EADDRINUSE: address already in use 127.0.0.1:4178')?.reason).toBe(
      'port 4178 is taken by another program, or by a helper started by hand',
    );
  });
});

describe('readStartFailure', () => {
  it('reads the end of the log, and nothing from one that is not there', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'cw-log-')), 'helper.log');
    expect(readStartFailure(file)).toBeNull();
    writeFileSync(file, `${'x'.repeat(100_000)}\n2026-01-02 03:04:05 error: crashed: boom\n`);
    expect(readStartFailure(file)?.reason).toBe('boom');
  });
});
