import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  continuedInSession,
  lastReply,
  lastTranscriptCwd,
  listWorkspaceSessions,
  locateTranscript,
  pruneSessions,
  readSessionStatus,
  sameStatuses,
  sessionTranscript,
  watchSessionStatus,
  workspaceTranscripts,
  type WorkspaceSession,
} from './session-status';
import { existsSync, readFileSync, utimesSync } from 'node:fs';

function stateDir(files: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'cw-sessions-'));
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(dir, name), typeof body === 'string' ? body : JSON.stringify(body));
  }
  return dir;
}

const ID_OLD = '11111111-1111-1111-1111-111111111111';
const ID_NEW = '22222222-2222-2222-2222-222222222222';
const ID_GONE = '33333333-3333-3333-3333-333333333333';

describe('readSessionStatus', () => {
  it('reports working while a subagent runs after claude stopped, and idle again once it ends', () => {
    const at = new Date().toISOString();
    const events = (...lines: object[]) => lines.map((line) => JSON.stringify(line)).join('\n');
    const session = { session_id: ID_NEW, cw_workspace_id: 'ws-1', status: 'idle', started_at: at };
    const running = stateDir({
      [`${ID_NEW}.json`]: session,
      [`${ID_NEW}.events.jsonl`]: events({ at, event: 'SubagentStart', agentId: 'a1' }, { at, event: 'Stop' }),
    });
    expect(readSessionStatus(running).get('ws-1')?.status).toBe('working');
    const done = stateDir({
      [`${ID_NEW}.json`]: session,
      [`${ID_NEW}.events.jsonl`]: events({ at, event: 'SubagentStart', agentId: 'a1' }, { at, event: 'SubagentStop', agentId: 'a1' }),
    });
    expect(readSessionStatus(done).get('ws-1')?.status).toBe('idle');
    const stale = stateDir({
      [`${ID_NEW}.json`]: session,
      [`${ID_NEW}.events.jsonl`]: events({ at: '2020-01-01T00:00:00Z', event: 'SubagentStart', agentId: 'a1' }),
    });
    expect(readSessionStatus(stale).get('ws-1')?.status).toBe('idle');
  });

  it('does not read an unchanged file again, however many sessions there are', () => {
    const files: Record<string, unknown> = {};
    for (let i = 0; i < 600; i++)
      files[`s${i}.json`] = { session_id: `id-${i}`, cw_workspace_id: `ws-${i}`, status: 'idle', started_at: '2026-01-01T00:00:00Z' };
    const dir = stateDir(files);
    const first = join(dir, 's0.json');
    utimesSync(first, 1_700_000_000, 1_700_000_000);
    expect(readSessionStatus(dir).get('ws-0')?.claudeSessionId).toBe('id-0');
    // Changed behind the cache's back: the same size, time and inode, so only a second read would show it.
    writeFileSync(first, readFileSync(first, 'utf8').replace('id-0', 'id-X'));
    utimesSync(first, 1_700_000_000, 1_700_000_000);
    expect(readSessionStatus(dir).get('ws-0')?.claudeSessionId).toBe('id-0');
  });

  it('uses the most recently started session per workspace', () => {
    const dir = stateDir({
      'a.json': { session_id: ID_OLD, cw_workspace_id: 'ws-1', status: 'idle', started_at: '2026-01-01T00:00:00Z' },
      'b.json': { session_id: ID_NEW, cw_workspace_id: 'ws-1', status: 'needs_input', started_at: '2026-01-02T00:00:00Z' },
    });
    expect(readSessionStatus(dir).get('ws-1')).toEqual({
      status: 'needs_input',
      waiting: null,
      error: null,
      claudeSessionId: ID_NEW,
      startedAt: '2026-01-02T00:00:00Z',
      turnOver: false,
      browserAt: null,
      compactedAt: null,
      cwd: null,
      transcriptPath: null,
    });
  });

  it('reports no live status for ended sessions but keeps their id for resuming', () => {
    const dir = stateDir({ 'a.json': { session_id: ID_OLD, cw_workspace_id: 'ws-1', status: 'ended', started_at: '2026-01-01T00:00:00Z' } });
    expect(readSessionStatus(dir).get('ws-1')).toEqual({
      status: null,
      waiting: null,
      error: null,
      claudeSessionId: ID_OLD,
      startedAt: '2026-01-01T00:00:00Z',
      turnOver: false,
      browserAt: null,
      compactedAt: null,
      cwd: null,
      transcriptPath: null,
    });
  });

  it('reports what a waiting session is waiting on, and nothing for one that is not waiting', () => {
    const dir = stateDir({
      [`${ID_OLD}.json`]: {
        session_id: ID_OLD,
        cw_workspace_id: 'ws-a',
        status: 'needs_input',
        waiting: { type: 'permission_prompt', message: 'Claude needs your permission to use Bash' },
      },
      [`${ID_NEW}.json`]: { session_id: ID_NEW, cw_workspace_id: 'ws-b', status: 'working', waiting: { type: 'idle_prompt', message: 'stale' } },
    });
    const result = readSessionStatus(dir);
    expect(result.get('ws-a')?.waiting).toEqual({ type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
    expect(result.get('ws-b')?.waiting).toBeNull();
  });

  it('says a turn is over when claude stopped at the end of one, not when it has only started or still has a subagent running', () => {
    const at = new Date().toISOString();
    const dir = stateDir({
      'a.json': { session_id: ID_OLD, cw_workspace_id: 'ws-a', status: 'idle', last_event: 'Stop' },
      'b.json': { session_id: ID_NEW, cw_workspace_id: 'ws-b', status: 'idle', last_event: 'SessionStart' },
      'c.json': { session_id: ID_GONE, cw_workspace_id: 'ws-c', status: 'idle', last_event: 'Stop' },
      [`${ID_GONE}.events.jsonl`]: `${JSON.stringify({ at, event: 'SubagentStart', agentId: 'a1' })}\n${JSON.stringify({ at, event: 'Stop' })}`,
      'd.json': { session_id: 'id-d', cw_workspace_id: 'ws-d', status: 'working', last_event: 'Stop' },
    });
    const result = readSessionStatus(dir);
    expect(result.get('ws-a')).toMatchObject({ status: 'idle', turnOver: true });
    expect(result.get('ws-b')).toMatchObject({ status: 'idle', turnOver: false });
    expect(result.get('ws-c')).toMatchObject({ status: 'working', turnOver: false });
    expect(result.get('ws-d')).toMatchObject({ status: 'working', turnOver: false });
  });

  it('reports when the session last compacted its conversation by itself', () => {
    const dir = stateDir({
      'a.json': {
        session_id: ID_OLD,
        cw_workspace_id: 'ws-1',
        status: 'working',
        started_at: '2026-01-01T00:00:00Z',
        compacted_at: '2026-01-01T00:07:00.000Z',
      },
      'b.json': { session_id: ID_NEW, cw_workspace_id: 'ws-2', status: 'working', started_at: '2026-01-01T00:00:00Z', compacted_at: 'not a date' },
    });
    expect(readSessionStatus(dir).get('ws-1')?.compactedAt).toBe(Date.parse('2026-01-01T00:07:00.000Z'));
    expect(readSessionStatus(dir).get('ws-2')?.compactedAt).toBeNull();
  });

  it('reports when the session last used Claude in Chrome', () => {
    const dir = stateDir({
      'a.json': { session_id: ID_OLD, cw_workspace_id: 'ws-1', status: 'working', started_at: '2026-01-01T00:00:00Z', browser_at: '2026-01-01T00:05:00.000Z' },
    });
    expect(readSessionStatus(dir).get('ws-1')?.browserAt).toBe(Date.parse('2026-01-01T00:05:00.000Z'));
  });

  it('reports the directory the session is working in', () => {
    const dir = stateDir({
      'a.json': { session_id: ID_OLD, cw_workspace_id: 'ws-1', status: 'working', started_at: '2026-01-01T00:00:00Z', cwd: '/repo/.worktrees/topic' },
    });
    expect(readSessionStatus(dir).get('ws-1')?.cwd).toBe('/repo/.worktrees/topic');
  });

  it('skips sessions that are not in a workspace, and unreadable files', () => {
    const dir = stateDir({
      'a.json': { session_id: ID_OLD, status: 'working', started_at: '2026-01-01T00:00:00Z' },
      'b.json': '{ broken',
      'notes.txt': 'ignored',
    });
    expect(readSessionStatus(dir).size).toBe(0);
  });

  it('returns nothing when there is no sessions folder', () => {
    expect(readSessionStatus(join(tmpdir(), 'cw-sessions-does-not-exist')).size).toBe(0);
  });

  it("ignores a newer session started outside the workspace's directory, e.g. one that inherited its id", () => {
    const dir = stateDir({
      'a.json': { session_id: ID_OLD, cw_workspace_id: 'ws-1', status: 'ended', started_at: '2026-01-01T00:00:00Z', cwd: '/acme/app' },
      'b.json': { session_id: ID_NEW, cw_workspace_id: 'ws-1', status: 'working', started_at: '2026-01-02T00:00:00Z', cwd: '/acme/other' },
    });
    expect(readSessionStatus(dir, new Map([['ws-1', '/acme/app']])).get('ws-1')?.claudeSessionId).toBe(ID_OLD);
  });

  it('keeps a session started in a worktree inside the workspace directory', () => {
    const dir = stateDir({
      'a.json': { session_id: ID_NEW, cw_workspace_id: 'ws-1', status: 'idle', started_at: '2026-01-02T00:00:00Z', cwd: '/acme/app/.worktrees/topic' },
    });
    expect(readSessionStatus(dir, new Map([['ws-1', '/acme/app']])).get('ws-1')?.claudeSessionId).toBe(ID_NEW);
    // A sibling directory that merely shares the prefix is not inside it.
    const sibling = stateDir({
      'a.json': { session_id: ID_NEW, cw_workspace_id: 'ws-1', status: 'idle', started_at: '2026-01-02T00:00:00Z', cwd: '/acme/app-two' },
    });
    expect(readSessionStatus(sibling, new Map([['ws-1', '/acme/app']])).has('ws-1')).toBe(false);
  });

  describe('a conversation continued in a fork started from another workspace', () => {
    const ID_FORK = '33333333-3333-3333-3333-333333333333';
    const transcriptWith = (lines: unknown[]) => {
      const file = join(mkdtempSync(join(tmpdir(), 'cw-transcript-')), 't.jsonl');
      writeFileSync(file, lines.map((line) => JSON.stringify(line)).join('\n'));
      return file;
    };
    const files = (continuedIn: string | null) => ({
      'a.json': {
        session_id: ID_OLD,
        cw_workspace_id: 'ws-1',
        status: 'idle',
        started_at: '2026-01-01T00:00:00Z',
        cwd: '/acme/app',
        transcript_path: transcriptWith(continuedIn ? [{ type: 'continued-in', sessionId: ID_OLD, continuedInSessionId: continuedIn }] : [{ type: 'user' }]),
      },
      // The fork inherited the id of the workspace whose shell started it, and began in the project directory.
      'b.json': { session_id: ID_FORK, cw_workspace_id: 'ws-2', status: 'working', started_at: '2026-01-02T00:00:00Z', cwd: '/acme/app' },
    });
    const homes = new Map([
      ['ws-1', '/acme/app'],
      ['ws-2', '/acme/tools'],
    ]);

    it('belongs to the workspace the conversation was in, so its status shows there', () => {
      const result = readSessionStatus(stateDir(files(ID_FORK)), homes);
      expect(result.get('ws-1')).toMatchObject({ claudeSessionId: ID_FORK, status: 'working' });
      expect(result.has('ws-2')).toBe(false);
    });

    it('is left out when the earlier session never continued in it', () => {
      const result = readSessionStatus(stateDir(files(null)), homes);
      expect(result.get('ws-1')).toMatchObject({ claudeSessionId: ID_OLD, status: 'idle' });
    });

    it('is not taken from a workspace it really belongs to', () => {
      const result = readSessionStatus(stateDir(files(ID_FORK)), new Map([...homes, ['ws-2', '/acme/app']]));
      expect(result.get('ws-1')?.claudeSessionId).toBe(ID_OLD);
      expect(result.get('ws-2')?.claudeSessionId).toBe(ID_FORK);
    });

    it('is followed when the workspace whose shell started it no longer exists', () => {
      const result = readSessionStatus(stateDir(files(ID_FORK)), new Map([['ws-1', '/acme/app']]));
      expect(result.get('ws-1')).toMatchObject({ claudeSessionId: ID_FORK, status: 'working' });
    });
  });

  describe('a background job, whose /clear starts a new session with nothing linking to it', () => {
    const JOB = ID_OLD.slice(0, 8);
    const first = { session_id: ID_OLD, cw_workspace_id: 'ws-1', status: 'ended', started_at: '2026-01-01T00:00:00Z', cwd: '/acme/app' };
    // claude's daemon gives the job the environment of the terminal that started the daemon, here a workspace since closed.
    const cleared = {
      session_id: ID_NEW,
      cw_workspace_id: 'ws-closed',
      job_id: JOB,
      status: 'working',
      started_at: '2026-01-02T00:00:00Z',
      cwd: '/acme/app',
    };
    const home = new Map([['ws-1', '/acme/app']]);

    it('is followed to the newest session of the job', () => {
      const older = { ...cleared, session_id: ID_GONE, status: 'ended', started_at: '2026-01-01T12:00:00Z' };
      const result = readSessionStatus(stateDir({ 'a.json': first, 'b.json': cleared, 'c.json': older }), home);
      expect(result.get('ws-1')).toMatchObject({ claudeSessionId: ID_NEW, status: 'working' });
    });

    it('is followed from a later session of the job too', () => {
      const later = { ...first, session_id: ID_GONE, job_id: JOB };
      expect(readSessionStatus(stateDir({ 'a.json': later, 'b.json': cleared }), home).get('ws-1')?.claudeSessionId).toBe(ID_NEW);
    });

    it('is followed when the terminal that started the daemon is another open workspace', () => {
      const homes = new Map([...home, ['ws-closed', '/acme/app']]);
      expect(readSessionStatus(stateDir({ 'a.json': first, 'b.json': cleared }), homes).get('ws-1')?.claudeSessionId).toBe(ID_NEW);
    });

    it('is left alone when the session is of another job, or older', () => {
      const other = { ...cleared, job_id: 'ffffffff' };
      expect(readSessionStatus(stateDir({ 'a.json': first, 'b.json': other }), home).get('ws-1')).toMatchObject({ claudeSessionId: ID_OLD, status: null });
      const older = { ...cleared, started_at: '2025-12-31T00:00:00Z' };
      expect(readSessionStatus(stateDir({ 'a.json': first, 'b.json': older }), home).get('ws-1')?.claudeSessionId).toBe(ID_OLD);
    });
  });

  it('does not let an ended session that never recorded a message hide the conversation before it', () => {
    const empty = join(tmpdir(), 'cw-no-such-transcript.jsonl');
    const dir = stateDir({
      'a.json': { session_id: ID_OLD, cw_workspace_id: 'ws-1', status: 'ended', started_at: '2026-01-01T00:00:00Z' },
      'b.json': { session_id: ID_NEW, cw_workspace_id: 'ws-1', status: 'ended', started_at: '2026-01-02T00:00:00Z', transcript_path: empty },
    });
    expect(readSessionStatus(dir).get('ws-1')?.claudeSessionId).toBe(ID_OLD);
  });
});

describe('a prompt that was refused', () => {
  const since = '2026-11-20T15:31:33.983Z';
  const waiting = (transcript: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), 'cw-refused-'));
    const path = join(dir, `${ID_OLD}.jsonl`);
    writeFileSync(path, transcript.join('\n'));
    return stateDir({
      [`${ID_OLD}.json`]: {
        session_id: ID_OLD,
        cw_workspace_id: 'ws-a',
        status: 'needs_input',
        status_since: since,
        transcript_path: path,
        waiting: { type: 'permission_prompt', message: 'Claude needs your permission' },
      },
    });
  };
  const message = (type: string, timestamp: string, content: unknown) => JSON.stringify({ type, timestamp, message: { content } });
  const refusal = message('user', '2026-11-20T15:35:42.600Z', [{ type: 'text', text: '[Request interrupted by user for tool use]' }]);

  it('is idle once the transcript records the interruption, with nothing waited on', () => {
    const result = readSessionStatus(waiting([message('assistant', '2026-11-20T15:31:27.763Z', []), refusal])).get('ws-a');
    expect(result?.status).toBe('idle');
    expect(result?.waiting).toBeNull();
  });

  it('keeps waiting while the newest message came before the prompt, or is not an interruption', () => {
    const before = message('assistant', '2026-11-20T15:31:27.763Z', [{ type: 'tool_use' }]);
    expect(readSessionStatus(waiting([before])).get('ws-a')?.status).toBe('needs_input');
    const result = message('user', '2026-11-20T15:35:42.600Z', [{ type: 'tool_result', content: 'ok' }]);
    expect(readSessionStatus(waiting([before, refusal, result])).get('ws-a')?.status).toBe('needs_input');
  });

  it('keeps waiting when the transcript is missing or has only a cut-off line', () => {
    expect(readSessionStatus(waiting(['{"type":"user","timest'])).get('ws-a')?.status).toBe('needs_input');
  });
});

describe('lastTranscriptCwd', () => {
  const transcript = (lines: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), 'cw-transcript-'));
    const file = join(dir, 't.jsonl');
    writeFileSync(file, lines.join('\n'));
    return file;
  };

  it('returns the directory of the newest message that has one', () => {
    const file = transcript([
      JSON.stringify({ type: 'user', cwd: '/repo' }),
      JSON.stringify({ type: 'assistant', cwd: '/repo/.worktrees/topic' }),
      JSON.stringify({ type: 'summary' }),
      '',
    ]);
    expect(lastTranscriptCwd(file)).toBe('/repo/.worktrees/topic');
  });

  it('skips a line cut off mid-write, and a file with no directory', () => {
    expect(lastTranscriptCwd(transcript([JSON.stringify({ cwd: '/a' }), '{"cwd": "/b']))).toBe('/a');
    expect(lastTranscriptCwd(transcript([JSON.stringify({ type: 'user' })]))).toBeNull();
    expect(lastTranscriptCwd('/no/such/file.jsonl')).toBeNull();
  });

  it('reads only the end of a large file, ignoring the partial line it starts in', () => {
    const filler = JSON.stringify({ cwd: '/old', pad: 'x'.repeat(2000) });
    const lines = Array.from({ length: 400 }, () => filler);
    lines.push(JSON.stringify({ cwd: '/new' }));
    expect(lastTranscriptCwd(transcript(lines))).toBe('/new');
    // Nothing in the last 256 KB but filler without a directory, so the old one is out of reach.
    const bare = JSON.stringify({ pad: 'x'.repeat(2000) });
    expect(lastTranscriptCwd(transcript([JSON.stringify({ cwd: '/old' }), ...Array.from({ length: 300 }, () => bare)]))).toBeNull();
  });
});

describe('lastReply', () => {
  const transcript = (lines: string[]) => {
    const file = join(mkdtempSync(join(tmpdir(), 'cw-transcript-')), 't.jsonl');
    writeFileSync(file, lines.join('\n'));
    return file;
  };
  const say = (timestamp: string, content: unknown[]) => JSON.stringify({ type: 'assistant', timestamp, message: { content } });

  it("returns claude's newest words since the run started, past tool calls and a cut-off line", () => {
    const file = transcript([
      say('2026-01-01T00:00:05Z', [{ type: 'text', text: 'Looking.' }]),
      say('2026-01-01T00:00:09Z', [
        { type: 'text', text: 'Started nothing:' },
        { type: 'text', text: 'all handled.' },
      ]),
      say('2026-01-01T00:00:10Z', [{ type: 'tool_use', name: 'Bash', input: {} }]),
      JSON.stringify({ type: 'user', timestamp: '2026-01-01T00:00:11Z', message: { content: 'ok' } }),
      '{"type":"assistant","timest',
    ]);
    expect(lastReply(file, '2026-01-01T00:00:00Z')).toBe('Started nothing:\nall handled.');
  });

  it('is null when claude said nothing after the run started, and for a file that is not there', () => {
    const file = transcript([say('2026-01-01T00:00:05Z', [{ type: 'text', text: 'From an earlier run.' }])]);
    expect(lastReply(file, '2026-01-01T00:00:06Z')).toBeNull();
    expect(lastReply('/no/such/file.jsonl', '2026-01-01T00:00:00Z')).toBeNull();
  });
});

describe('continuedInSession', () => {
  const transcript = (lines: string[]) => {
    const file = join(mkdtempSync(join(tmpdir(), 'cw-transcript-')), 't.jsonl');
    writeFileSync(file, lines.join('\n'));
    return file;
  };

  it('returns the session the transcript was continued in', () => {
    const file = transcript([JSON.stringify({ type: 'user' }), JSON.stringify({ type: 'continued-in', continuedInSessionId: ID_NEW })]);
    expect(continuedInSession(file)).toBe(ID_NEW);
  });

  it('is null without one, and for a file that is not there', () => {
    expect(continuedInSession(transcript([JSON.stringify({ type: 'user' })]))).toBeNull();
    expect(continuedInSession('/no/such/file.jsonl')).toBeNull();
  });
});

describe('pruneSessions', () => {
  it('deletes state files untouched for a month, and keeps recent ones and other files', () => {
    const dir = stateDir({ 'old.json': { session_id: ID_OLD }, 'old.events.jsonl': '{}', 'new.json': { session_id: ID_NEW }, 'notes.txt': 'keep' });
    const old = Date.now() / 1000 - 31 * 24 * 60 * 60;
    for (const name of ['old.json', 'old.events.jsonl', 'notes.txt']) utimesSync(join(dir, name), old, old);
    pruneSessions(dir);
    expect(['old.json', 'old.events.jsonl', 'new.json', 'notes.txt'].map((name) => existsSync(join(dir, name)))).toEqual([false, false, true, true]);
  });

  it('deletes a temporary file a failed hook write left behind once it is an hour old', () => {
    const dir = stateDir({ 'a.json.123.tmp': '{}', 'b.json.456.tmp': '{}' });
    const stale = Date.now() / 1000 - 2 * 60 * 60;
    utimesSync(join(dir, 'a.json.123.tmp'), stale, stale);
    pruneSessions(dir);
    expect(['a.json.123.tmp', 'b.json.456.tmp'].map((name) => existsSync(join(dir, name)))).toEqual([false, true]);
  });

  it('does nothing for a folder that does not exist', () => {
    expect(() => pruneSessions(join(tmpdir(), 'cw-sessions-does-not-exist'))).not.toThrow();
  });
});

describe('sameStatuses', () => {
  const session = (over: Partial<WorkspaceSession> = {}): WorkspaceSession => ({
    status: 'working',
    waiting: null,
    error: null,
    claudeSessionId: ID_OLD,
    startedAt: null,
    turnOver: false,
    browserAt: null,
    compactedAt: null,
    cwd: '/repo',
    transcriptPath: null,
    ...over,
  });
  const readings = (...entries: [string, WorkspaceSession][]) => new Map(entries);

  it('is true when only what `state` does not carry has changed', () => {
    expect(
      sameStatuses(
        readings(['ws-a', session()]),
        readings(['ws-a', session({ cwd: '/other', browserAt: 5, transcriptPath: '/t.jsonl', claudeSessionId: ID_NEW })]),
      ),
    ).toBe(true);
    expect(sameStatuses(new Map(), new Map())).toBe(true);
  });

  it('is false when a status, what it waits on, or the set of workspaces differs', () => {
    expect(sameStatuses(readings(['ws-a', session()]), readings(['ws-a', session({ status: 'idle' })]))).toBe(false);
    const waiting = (message: string) => session({ status: 'needs_input', waiting: { type: 'permission_prompt', message } });
    expect(sameStatuses(readings(['ws-a', waiting('one')]), readings(['ws-a', waiting('two')]))).toBe(false);
    expect(sameStatuses(readings(['ws-a', session()]), new Map())).toBe(false);
    // A fresh session read again only after its first turn: idle both times, but now with a turn that is over.
    expect(sameStatuses(readings(['ws-a', session({ status: 'idle' })]), readings(['ws-a', session({ status: 'idle', turnOver: true })]))).toBe(false);
    expect(sameStatuses(readings(['ws-a', session()]), readings(['ws-b', session()]))).toBe(false);
  });
});

describe('readSessionStatus with a file that changes', () => {
  it('reads a status file again once it has been rewritten', () => {
    const dir = stateDir({ 'a.json': { session_id: ID_OLD, cw_workspace_id: 'ws-a', status: 'working', started_at: '2026-01-01T10:00:00Z' } });
    expect(readSessionStatus(dir).get('ws-a')?.status).toBe('working');
    writeFileSync(
      join(dir, 'a.json'),
      JSON.stringify({ session_id: ID_OLD, cw_workspace_id: 'ws-a', status: 'needs_input', started_at: '2026-01-01T10:00:00Z' }),
    );
    expect(readSessionStatus(dir).get('ws-a')?.status).toBe('needs_input');
  });
});

describe('listWorkspaceSessions', () => {
  const ID_OTHER = '33333333-3333-3333-3333-333333333333';
  const ID_STRAY = '44444444-4444-4444-4444-444444444444';

  it("lists a workspace's sessions newest first, each with its first prompt, and the Code Mode setting it started with, leaving out other workspaces' and strays", () => {
    const dir = stateDir({
      [`${ID_OLD}.json`]: { session_id: ID_OLD, cw_workspace_id: 'ws-a', cwd: '/repo', status: 'ended', started_at: '2026-01-01T10:00:00Z' },
      [`${ID_OLD}.events.jsonl`]: [
        JSON.stringify({ at: '2026-01-01T10:00:00Z', event: 'SessionStart' }),
        JSON.stringify({ at: '2026-01-01T10:00:05Z', event: 'UserPromptSubmit', summary: 'fix the email table' }),
        JSON.stringify({ at: '2026-01-01T10:01:00Z', event: 'UserPromptSubmit', summary: 'and the tests' }),
      ].join('\n'),
      [`${ID_NEW}.json`]: {
        session_id: ID_NEW,
        cw_workspace_id: 'ws-a',
        cwd: '/repo/.claude/worktrees/x',
        status: 'idle',
        started_at: '2026-02-01T10:00:00Z',
        code_mode: false,
      },
      [`${ID_OTHER}.json`]: { session_id: ID_OTHER, cw_workspace_id: 'ws-b', cwd: '/repo', status: 'idle', started_at: '2026-03-01T10:00:00Z' },
      [`${ID_STRAY}.json`]: { session_id: ID_STRAY, cw_workspace_id: 'ws-a', cwd: '/elsewhere', status: 'idle', started_at: '2026-03-01T10:00:00Z' },
      'junk.json': 'not json',
    });
    expect(listWorkspaceSessions(dir, 'ws-a', '/repo')).toEqual([
      { id: ID_NEW, startedAt: '2026-02-01T10:00:00Z', status: 'idle', firstPrompt: null, codeMode: false },
      { id: ID_OLD, startedAt: '2026-01-01T10:00:00Z', status: null, firstPrompt: 'fix the email table', codeMode: null },
    ]);
    expect(listWorkspaceSessions(dir, 'ws-c', '/repo')).toEqual([]);
    expect(listWorkspaceSessions('/no/such/dir', 'ws-a', '/repo')).toEqual([]);
  });
});

describe('workspaceTranscripts and sessionTranscript', () => {
  const ID_OTHER = '77777777-7777-7777-7777-777777777777';
  const ID_STRAY = '44444444-4444-4444-4444-444444444444';
  const ID_NONE = '55555555-5555-5555-5555-555555555555';
  // A gone transcript is looked for in the folders beside its own, the temp folder here, so its id must be one no other test uses.
  const gone = randomUUID();

  it('finds every transcript of each workspace asked for, newest session first, leaving out strays and transcripts that are gone', () => {
    const files = mkdtempSync(join(tmpdir(), 'cw-transcripts-'));
    const transcript = (id: string) => {
      const path = join(files, `${id}.jsonl`);
      writeFileSync(path, '{}\n');
      return path;
    };
    const dir = stateDir({
      [`${ID_OLD}.json`]: {
        session_id: ID_OLD,
        cw_workspace_id: 'ws-a',
        cwd: '/repo',
        started_at: '2026-01-01T10:00:00Z',
        transcript_path: transcript(ID_OLD),
      },
      [`${ID_NEW}.json`]: {
        session_id: ID_NEW,
        cw_workspace_id: 'ws-a',
        cwd: '/repo/sub',
        started_at: '2026-02-01T10:00:00Z',
        transcript_path: transcript(ID_NEW),
      },
      [`${ID_OTHER}.json`]: {
        session_id: ID_OTHER,
        cw_workspace_id: 'ws-b',
        cwd: '/other',
        started_at: '2026-02-01T10:00:00Z',
        transcript_path: transcript(ID_OTHER),
      },
      [`${ID_STRAY}.json`]: {
        session_id: ID_STRAY,
        cw_workspace_id: 'ws-a',
        cwd: '/elsewhere',
        started_at: '2026-03-01T10:00:00Z',
        transcript_path: transcript(ID_STRAY),
      },
      [`${gone}.json`]: {
        session_id: gone,
        cw_workspace_id: 'ws-a',
        cwd: '/repo',
        started_at: '2026-03-01T10:00:00Z',
        transcript_path: join(files, 'gone.jsonl'),
      },
      [`${ID_NONE}.json`]: { session_id: ID_NONE, cw_workspace_id: 'ws-a', cwd: '/repo', started_at: '2026-03-01T10:00:00Z' },
      'junk.json': 'not json',
    });
    const found = workspaceTranscripts(
      dir,
      new Map([
        ['ws-a', '/repo'],
        ['ws-b', null],
        ['ws-c', '/repo'],
      ]),
    );
    expect(found.get('ws-a')).toEqual([join(files, `${ID_NEW}.jsonl`), join(files, `${ID_OLD}.jsonl`)]);
    expect(found.get('ws-b')).toEqual([join(files, `${ID_OTHER}.jsonl`)]);
    expect(found.has('ws-c')).toBe(false);
    expect(workspaceTranscripts('/no/such/dir', new Map([['ws-a', null]])).size).toBe(0);

    expect(sessionTranscript(dir, ID_OLD)).toBe(join(files, `${ID_OLD}.jsonl`));
    expect(sessionTranscript(dir, gone)).toBeNull();
    expect(sessionTranscript(dir, '66666666-6666-6666-6666-666666666666')).toBeNull();
    expect(sessionTranscript(dir, '../escape')).toBeNull();
  });
});

describe('a transcript filed under another project folder than the one recorded', () => {
  /** A claude projects folder with one project folder per directory, as claude keeps them. */
  function projects() {
    const root = mkdtempSync(join(tmpdir(), 'cw-projects-'));
    const folder = (name: string, files: Record<string, string> = {}) => {
      mkdirSync(join(root, name));
      for (const [file, body] of Object.entries(files)) writeFileSync(join(root, name, file), body);
      return join(root, name);
    };
    return { root, folder };
  }

  it('finds the conversation where claude moved it, so an ended session still resumes', () => {
    const { root, folder } = projects();
    folder('-acme-app');
    folder('-acme-app--worktrees-feat-PROJ-123-thing', { [`${ID_OLD}.jsonl`]: '{"type":"user"}\n' });
    // The hook recorded the folder of the directory the session started in, which holds nothing.
    const recorded = join(root, '-acme-app', `${ID_OLD}.jsonl`);
    const dir = stateDir({
      'a.json': {
        session_id: ID_OLD,
        cw_workspace_id: 'ws-1',
        status: 'ended',
        started_at: '2026-01-01T00:00:00Z',
        cwd: '/acme/app',
        transcript_path: recorded,
      },
    });
    const found = join(root, '-acme-app--worktrees-feat-PROJ-123-thing', `${ID_OLD}.jsonl`);
    expect(readSessionStatus(dir, new Map([['ws-1', '/acme/app']])).get('ws-1')).toMatchObject({ claudeSessionId: ID_OLD, transcriptPath: found });
    expect(listWorkspaceSessions(dir, 'ws-1', '/acme/app').map((x) => x.id)).toEqual([ID_OLD]);
  });

  it('still skips an ended session whose transcript is nowhere, and remembers the miss for a minute', () => {
    const { root, folder } = projects();
    const recorded = join(root, '-acme-app', `${ID_GONE}.jsonl`);
    folder('-acme-app');
    const session = { session_id: ID_GONE, transcript_path: recorded };
    expect(locateTranscript(session, 1_000)).toBeNull();
    // It appears, but the miss is still fresh: no second look through the folders.
    writeFileSync(join(folder('-acme-other'), `${ID_GONE}.jsonl`), '');
    expect(locateTranscript(session, 30_000)).toBeNull();
    expect(locateTranscript(session, 70_000)).toBe(join(root, '-acme-other', `${ID_GONE}.jsonl`));
  });

  it('keeps the recorded path when it exists, ignores a session id that is not safe in a path, and has no path for no record', () => {
    const { root, folder } = projects();
    const own = join(folder('-acme-app', { [`${ID_NEW}.jsonl`]: '' }), `${ID_NEW}.jsonl`);
    expect(locateTranscript({ session_id: ID_NEW, transcript_path: own })).toBe(own);
    expect(locateTranscript({ session_id: '../x', transcript_path: join(root, '-acme-app', 'gone.jsonl') })).toBeNull();
    expect(locateTranscript({ session_id: ID_NEW, transcript_path: undefined })).toBeNull();
  });
});

describe('watchSessionStatus', () => {
  it('reports a steady stream of changes at least every max wait, instead of waiting for it to pause', async () => {
    const dir = stateDir({});
    const calls: number[] = [];
    const stop = watchSessionStatus(dir, () => calls.push(Date.now()), 100, 300);
    try {
      // A write every 30 ms never leaves the 100 ms pause a plain debounce waits for.
      for (let i = 0; i < 30; i++) {
        writeFileSync(join(dir, 'a.json'), String(i));
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      expect(calls.length).toBeGreaterThanOrEqual(2);
    } finally {
      stop();
    }
  });
});
