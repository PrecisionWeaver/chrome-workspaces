import { describe, expect, it } from 'vitest';
import type { WorkspaceStatus } from '../../../shared/protocol/workspace';
import type { LoopRun } from '../../../shared/workspaces/loops';
import type { WorkspaceSession } from '../claude/session-status';
import { createRunStatus, RESUME_WAIT_MS } from './run-status';

const OLD = '169128c8-8b10-48e0-993f-a743c8fad9ef';
const NEW = '2b7f3c1e-5d4a-4e8b-9c6f-0a1b2c3d4e5f';

const session = (status: WorkspaceStatus, claudeSessionId = OLD, over: Partial<WorkspaceSession> = {}): WorkspaceSession => ({
  status,
  waiting: null,
  error: null,
  claudeSessionId,
  startedAt: null,
  turnOver: false,
  browserAt: null,
  compactedAt: null,
  cwd: null,
  transcriptPath: null,
  ...over,
});

const run = (state: LoopRun['state'], sent = 1): LoopRun => ({
  loop: 'Review PR',
  steps: [
    { prompt: '/code-review PR-URL', gate: false },
    { prompt: 'post it', gate: true },
  ],
  sent,
  state,
  sentAt: '2026-01-01T00:00:00.000Z',
});

function world() {
  const sessions = new Map<string, WorkspaceSession>();
  const runs = new Map<string, LoopRun>();
  const clock = { now: 0 };
  const status = createRunStatus({ session: (id) => sessions.get(id), run: (id) => runs.get(id), workspaceIds: () => ['ws-a', 'ws-b'], now: () => clock.now });
  return { sessions, runs, status, clock };
}

describe('createRunStatus', () => {
  it('reads a restarted workspace as unknown until its new conversation reports, then as that one', () => {
    const { sessions, status } = world();
    sessions.set('ws-a', session('idle'));
    expect(status.hookStatus('ws-a')).toBe('idle');
    status.markRestarting('ws-a');
    // The old conversation's idle is not the new one's: a loop would type into a claude still starting.
    expect(status.hookStatus('ws-a')).toBeNull();
    sessions.set('ws-a', session('working', NEW));
    expect(status.hookStatus('ws-a')).toBe('working');
    // Once seen, the new conversation is the workspace's from then on.
    sessions.set('ws-a', session('idle', NEW));
    expect(status.hookStatus('ws-a')).toBe('idle');
  });

  it('reads claude’s idle nudge as idle, and a question or permission prompt as needing input', () => {
    const { sessions, status } = world();
    // The nudge comes a minute after a turn ends; a run resumed after it must still find claude idle.
    sessions.set('ws-a', session('needs_input', OLD, { waiting: { type: 'idle_prompt', message: 'Claude is waiting for your input' } }));
    expect(status.hookStatus('ws-a')).toBe('idle');
    sessions.set('ws-a', session('needs_input', OLD, { waiting: { type: 'permission_prompt', message: 'Claude needs your permission to use Bash' } }));
    expect(status.hookStatus('ws-a')).toBe('needs_input');
    // A step an error ended is not done, so the loop holds there.
    sessions.set('ws-a', session('needs_input', OLD, { waiting: { type: 'api_error', message: 'API Error: 500' } }));
    expect(status.hookStatus('ws-a')).toBe('needs_input');
  });

  it('reads a workspace whose claude is starting again as unknown until it is up, or has had long enough', () => {
    const { sessions, status, clock } = world();
    const idle = (startedAt: string) => session('idle', OLD, { startedAt });
    sessions.set('ws-a', idle('2026-01-01T00:00:00.000Z'));
    status.markResuming('ws-a');
    expect(status.hookStatus('ws-a')).toBeNull();
    sessions.set('ws-a', idle('2026-01-01T09:00:00.000Z'));
    expect(status.hookStatus('ws-a')).toBe('idle');
    // One attached to in the background reports no start.
    status.markResuming('ws-a');
    expect(status.hookStatus('ws-a')).toBeNull();
    clock.now = RESUME_WAIT_MS;
    expect(status.hookStatus('ws-a')).toBe('idle');
  });

  it('reads a loop waiting out an error as working, until it leaves the error to the person', () => {
    const { sessions, runs, status } = world();
    const waiting = { type: 'api_error', message: 'API Error: 500' };
    sessions.set('ws-a', session('needs_input', OLD, { waiting, error: 'server_error' }));
    runs.set('ws-a', { ...run('running'), retryAt: '2026-01-01T00:01:00.000Z' });
    expect(status.statuses()['ws-a']).toBe('working');
    expect(status.waiting()).toEqual({});
    runs.set('ws-a', run('running'));
    expect(status.statuses()['ws-a']).toBe('needs_input');
    expect(status.waiting()).toEqual({ 'ws-a': waiting });
  });

  it('waits for a first conversation when a workspace with none is restarted', () => {
    const { sessions, status } = world();
    status.markRestarting('ws-a');
    expect(status.hookStatus('ws-a')).toBeNull();
    sessions.set('ws-a', session('working', NEW));
    expect(status.hookStatus('ws-a')).toBe('working');
  });

  it('says what an idle workspace’s loop waits on: a gate to send, or a paused run', () => {
    const { sessions, runs, status } = world();
    sessions.set('ws-a', session('idle'));
    runs.set('ws-a', run('gate', 2));
    expect(status.loopWait('ws-a')).toEqual({ type: 'loop_gate', message: expect.stringContaining('post it') });
    runs.set('ws-a', run('paused'));
    expect(status.loopWait('ws-a')).toEqual({ type: 'loop_paused', message: expect.stringContaining('paused') });
    // A running step, or a claude still working, waits on nobody.
    runs.set('ws-a', run('running'));
    expect(status.loopWait('ws-a')).toBeNull();
    runs.set('ws-a', run('gate', 2));
    sessions.set('ws-a', session('working'));
    expect(status.loopWait('ws-a')).toBeNull();
  });

  it('reads a loop waiting on the person as needing input everywhere a status is read', () => {
    const { sessions, runs, status } = world();
    sessions.set('ws-a', session('idle'));
    sessions.set('ws-b', session('needs_input', OLD, { waiting: { type: 'permission', message: 'Claude needs your permission to use Bash' } }));
    runs.set('ws-a', run('gate', 2));
    expect(status.statuses()).toEqual({ 'ws-a': 'needs_input', 'ws-b': 'needs_input' });
    expect(status.waiting()).toEqual({
      'ws-a': { type: 'loop_gate', message: expect.stringContaining('gate') },
      'ws-b': { type: 'permission', message: 'Claude needs your permission to use Bash' },
    });
    runs.delete('ws-a');
    expect(status.statuses()).toEqual({ 'ws-a': 'idle', 'ws-b': 'needs_input' });
    expect(Object.keys(status.waiting())).toEqual(['ws-b']);
  });

  it('says an idle workspace’s turn is over, unless it has taken none or a loop has more to send', () => {
    const { sessions, runs, status } = world();
    const over = { type: 'turn_over', message: '' };
    sessions.set('ws-a', session('idle', OLD, { turnOver: true }));
    sessions.set('ws-b', session('idle'));
    expect(status.statuses()).toEqual({ 'ws-a': 'idle', 'ws-b': 'idle' });
    expect(status.waiting()).toEqual({ 'ws-a': over });
    // Between a loop's steps the turn is over too, but the next one is on its way.
    runs.set('ws-a', run('running'));
    expect(status.waiting()).toEqual({});
    // At a gate the loop's own wait is what is told.
    runs.set('ws-a', run('gate', 2));
    expect(status.waiting()['ws-a']?.type).toBe('loop_gate');
    runs.delete('ws-a');
    expect(status.waiting()).toEqual({ 'ws-a': over });
    // Loops read the status the hooks gave, which this does not change.
    expect(status.hookStatus('ws-a')).toBe('idle');
  });
});
