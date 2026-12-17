import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startHarness, TOKEN, type Harness } from '../helper/testing/harness';

const execFileAsync = promisify(execFile);
const SCRIPT = join(import.meta.dirname, 'cw.ts');

let h: Harness;
let dataDir: string;

beforeEach(async () => {
  h = await startHarness();
  dataDir = mkdtempSync(join(tmpdir(), 'cw-cli-'));
  writeFileSync(join(dataDir, 'token'), `${TOKEN}\n`);
});

afterEach(async () => {
  await h.close();
});

/** Runs the command line the way a user does, as its own process against the running helper. */
async function cw(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  return cwWith({}, ...args);
}

/** As `cw`, with more in its environment: a workspace's terminal sets `CW_WORKSPACE_ID`, say. */
async function cwWith(env: Record<string, string>, ...args: string[]): Promise<{ code: number; out: string; err: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, ['--import', 'tsx', SCRIPT, ...args], {
      env: { ...process.env, CW_PORT: String(h.server.port), CW_DATA_DIR: dataDir, ...env },
      timeout: 20_000,
    });
    return { code: 0, out: stdout, err: stderr };
  } catch (error) {
    const { code, stdout, stderr } = error as { code: number; stdout: string; stderr: string };
    return { code, out: stdout, err: stderr };
  }
}

describe('cw', () => {
  it('nests what a trigger in a workspace’s terminal makes under it, unless told to stand it on its own', async () => {
    h.loopsFile.push({ name: 'Deploy check', steps: [{ prompt: 'check the deploy', gate: false }] });
    const parent = h.store.create({ name: 'Conductor', cwd: h.defaultCwd });
    expect((await cwWith({ CW_WORKSPACE_ID: parent.id }, 'trigger', 'Deploy', 'check')).code).toBe(0);
    expect((await cwWith({ CW_WORKSPACE_ID: parent.id }, 'trigger', '--standalone', 'Deploy', 'check')).code).toBe(0);
    const made = h.store.list().filter((ws) => ws.loop === 'Deploy check');
    expect(made.map((ws) => ws.parent)).toEqual([parent.id, null]);
  });

  it('lists each loop with what starts it on its own', async () => {
    h.loopsFile.push(
      { name: 'PR review', steps: [{ prompt: '/code-review PR-URL', gate: false }], on: [{ event: 'review-requested', repos: ['acme/app'] }] },
      { name: 'Deploy check', steps: [{ prompt: 'check the deploy', gate: false }] },
    );
    const { code, out } = await cw('loops');
    expect(code).toBe(0);
    expect(out).toContain('PR review  (Starts for review requests in acme/app)');
    expect(out).toContain('Deploy check\n');
    expect(out).not.toContain('held');
  });

  it('says when automatic loop runs are held for plan usage', async () => {
    h.loopsFile.push({ name: 'Deploy check', steps: [{ prompt: 'check the deploy', gate: false }] });
    h.loopHeld = 'Automatic runs are held: session usage is at 91%, at or above your 80% limit.';
    const { out } = await cw('loops');
    expect(out).toContain('Automatic runs are held: session usage is at 91%, at or above your 80% limit.\n');
  });

  it('says a scheduled loop that is turned off is turned off, not when it starts next', async () => {
    h.loopsFile.push(
      { name: 'Nightly', steps: [{ prompt: 'tidy up', gate: false }], schedule: { every: 60 }, workspace: 'acme-app', enabled: false },
      { name: 'Hourly', steps: [{ prompt: 'check in', gate: false }], schedule: { every: 60 }, workspace: 'acme-app' },
    );
    const { code, out } = await cw('loops');
    expect(code).toBe(0);
    expect(out).toContain('Nightly  (every hour, in acme-app; turned off)');
    expect(out).toMatch(/Hourly {2}\(every hour, in acme-app; next \S/);
    expect(out).not.toContain('null');
  });

  it('lists, finds and archives a workspace, then restores it', async () => {
    const made = h.store.create({ name: 'acme-app', ticket: 'PROJ-123', cwd: h.defaultCwd });
    h.statuses[made.id] = 'working';

    const list = await cw('list');
    expect(list.code).toBe(0);
    expect(list.out).toContain(`${made.id}  working     acme-app (PROJ-123)`);

    expect((await cw('status', 'PROJ-123')).out).toContain('acme-app is working');

    const removed = await cw('rm', 'acme-app');
    expect(removed.out).toContain('Archived acme-app');
    expect(h.store.list()).toHaveLength(0);

    expect((await cw('archived')).out).toContain('acme-app (PROJ-123)');
    const restored = await cw('restore', 'acme-app');
    expect(restored.out).toContain('Restored acme-app');
    expect(h.store.list().map((w) => w.name)).toEqual(['acme-app']);
  });

  it('creates a workspace', async () => {
    const created = await cw('new', 'PROJ-9');
    expect(created.code).toBe(0);
    expect(created.out).toMatch(/^Created PROJ-9 \(ws-[0-9a-f]{8}\)/);
    expect(h.store.list().map((w) => w.name)).toEqual(['PROJ-9']);
  });

  it('says plainly what is wrong, and exits 1', async () => {
    const missing = await cw('status', 'nothing');
    expect(missing).toMatchObject({ code: 1, err: expect.stringContaining('No workspace is called nothing.') });

    const unknown = await cw('frobnicate');
    expect(unknown.code).toBe(1);
    expect(unknown.err).toContain('Unknown command "frobnicate".');
  });

  it('prints the usage to stdout and exits 0 when asked for help', async () => {
    for (const ask of ['--help', '-h', 'help']) {
      const result = await cw(ask);
      expect(result).toMatchObject({ code: 0, err: '' });
      expect(result.out).toMatch(/^Usage: cw <command>/);
    }
  });

  it('exits 2 when a wait times out, so a script can tell it from a finished turn', async () => {
    const made = h.store.create({ name: 'slow', cwd: h.defaultCwd });
    h.statuses[made.id] = 'working';
    const result = await cw('wait', 'slow', '--timeout', '1');
    expect(result.code).toBe(2);
    expect(result.out).toContain('slow is working');
  });

  it('says so when the helper is not listening', async () => {
    await h.close();
    const result = await cw('list');
    expect(result.code).toBe(1);
    expect(result.err).toContain('is not listening');
    h = await startHarness();
  });
});
