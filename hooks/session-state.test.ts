import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HOOK_SCRIPT } from '../helper/src/claude/hooks-config';
import { readSessionStatus } from '../helper/src/claude/session-status';

const ID = '169128c8-8b10-48e0-993f-a743c8fad9ef';

/** Runs the hook the way claude does: a real process, the event on stdin, the terminal's environment. */
function fire(data: string, event: unknown, env: Record<string, string> = { CW_WORKSPACE_ID: 'ws-0123abcd' }) {
  const stdin = typeof event === 'string' ? event : JSON.stringify(event);
  return spawnSync(process.execPath, [HOOK_SCRIPT], {
    input: stdin,
    // The mode variables are emptied so the result does not depend on the terminal the tests run in.
    env: { ...process.env, CW_DATA_DIR: data, CW_WORKSPACE_ID: '', CW_CODE_MODE: '', CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '', CLAUDE_JOB_DIR: '', ...env },
    encoding: 'utf8',
  });
}
const sessions = (data: string) => join(data, 'sessions');
const read = (data: string, id = ID) => JSON.parse(readFileSync(join(sessions(data), `${id}.json`), 'utf8'));

describe('hooks/session-state.ts', () => {
  it('records each event as a status, tied to the workspace from the environment', () => {
    const data = mkdtempSync(join(tmpdir(), 'cw-hook-'));
    fire(data, { hook_event_name: 'SessionStart', session_id: ID, cwd: '/repo', transcript_path: '/t.jsonl' });
    expect(read(data)).toMatchObject({
      session_id: ID,
      status: 'idle',
      cw_workspace_id: 'ws-0123abcd',
      cwd: '/repo',
      transcript_path: '/t.jsonl',
      last_event: 'SessionStart',
    });
    const states = ['UserPromptSubmit', 'Notification', 'PreToolUse', 'Notification', 'PostToolUseFailure', 'PostToolUse', 'Stop', 'SessionEnd'].map((name) => {
      fire(data, { hook_event_name: name, session_id: ID });
      return read(data).status;
    });
    expect(states).toEqual(['working', 'needs_input', 'working', 'needs_input', 'working', 'working', 'idle', 'ended']);
    expect(read(data)).toMatchObject({ cwd: '/repo', started_at: expect.any(String) });
  });

  it('names the background job a session runs in, and nothing for one in a terminal', () => {
    const data = mkdtempSync(join(tmpdir(), 'cw-hook-'));
    fire(data, { hook_event_name: 'SessionStart', session_id: ID });
    expect(read(data)).not.toHaveProperty('job_id');
    fire(data, { hook_event_name: 'SessionStart', session_id: ID }, { CW_WORKSPACE_ID: 'ws-0123abcd', CLAUDE_JOB_DIR: '/Users/me/.claude/jobs/169128c8' });
    expect(read(data).job_id).toBe('169128c8');
  });

  it('is read back by the helper as the status of that workspace', () => {
    const data = mkdtempSync(join(tmpdir(), 'cw-hook-'));
    fire(data, { hook_event_name: 'Notification', session_id: ID, cwd: '/repo' });
    expect(readSessionStatus(sessions(data)).get('ws-0123abcd')).toMatchObject({ status: 'needs_input', claudeSessionId: ID, cwd: '/repo' });
  });

  it('fills in a session that never sent SessionStart, and a restart begins a fresh record', () => {
    const data = mkdtempSync(join(tmpdir(), 'cw-hook-'));
    fire(data, { hook_event_name: 'UserPromptSubmit', session_id: ID, cwd: '/repo' });
    const first = read(data).started_at;
    expect(first).toEqual(expect.any(String));
    fire(data, { hook_event_name: 'SessionStart', session_id: ID, cwd: '/other' });
    expect(read(data)).toMatchObject({ cwd: '/other', status: 'idle' });
    expect(read(data).started_at >= first).toBe(true);
  });

  it('stays idle through the idle nudge of a session that has taken no turn yet, as after /clear', () => {
    const data = mkdtempSync(join(tmpdir(), 'cw-hook-'));
    fire(data, { hook_event_name: 'SessionStart', session_id: ID, cwd: '/repo' });
    fire(data, { hook_event_name: 'Notification', session_id: ID, notification_type: 'idle_prompt', message: 'Claude is waiting for your input' });
    expect(read(data)).toMatchObject({ status: 'idle', last_event: 'SessionStart' });
    expect(read(data).waiting).toBeUndefined();
    // Once a turn has been taken the same nudge does mean claude waits on the user.
    fire(data, { hook_event_name: 'UserPromptSubmit', session_id: ID });
    fire(data, { hook_event_name: 'Stop', session_id: ID });
    fire(data, { hook_event_name: 'Notification', session_id: ID, notification_type: 'idle_prompt', message: 'Claude is waiting for your input' });
    expect(read(data)).toMatchObject({ status: 'needs_input', waiting: { type: 'idle_prompt' } });
  });

  it('keeps what a Notification waits on, drops it once claude moves on, and ignores one that is only news', () => {
    const data = mkdtempSync(join(tmpdir(), 'cw-hook-'));
    fire(data, { hook_event_name: 'UserPromptSubmit', session_id: ID });
    fire(data, {
      hook_event_name: 'Notification',
      session_id: ID,
      notification_type: 'permission_prompt',
      message: 'Claude needs your\n permission to use Bash',
    });
    expect(read(data)).toMatchObject({ status: 'needs_input', waiting: { type: 'permission_prompt', message: 'Claude needs your permission to use Bash' } });
    fire(data, { hook_event_name: 'PreToolUse', session_id: ID, tool_name: 'Bash' });
    expect(read(data).status).toBe('working');
    expect(read(data).waiting).toBeUndefined();
    // Signing in, or a subagent finishing, is reported the same way but asks nothing of the user.
    fire(data, { hook_event_name: 'Notification', session_id: ID, notification_type: 'auth_success', message: 'Signed in' });
    expect(read(data)).toMatchObject({ status: 'working', last_event: 'PreToolUse' });
    expect(read(data).waiting).toBeUndefined();
    fire(data, { hook_event_name: 'Notification', session_id: ID, message: 'Claude is waiting for your input' });
    expect(read(data)).toMatchObject({ status: 'needs_input', waiting: { type: '', message: 'Claude is waiting for your input' } });
  });

  it('keeps the error that ended a turn through the idle nudge, until the person sends something', () => {
    const data = mkdtempSync(join(tmpdir(), 'cw-hook-'));
    const nudge = { hook_event_name: 'Notification', session_id: ID, notification_type: 'idle_prompt', message: 'Claude is waiting for your input' };
    fire(data, { hook_event_name: 'UserPromptSubmit', session_id: ID });
    // A subagent's failure is its own: claude carries on.
    fire(data, { hook_event_name: 'StopFailure', session_id: ID, agent_id: 'a1', error: 'server_error' });
    expect(read(data).status).toBe('working');
    fire(data, { hook_event_name: 'StopFailure', session_id: ID, error: 'rate_limit', last_assistant_message: 'API Error: Request rejected (429)' });
    fire(data, nudge);
    expect(read(data)).toMatchObject({
      status: 'needs_input',
      last_event: 'StopFailure',
      waiting: { type: 'api_error', message: 'API Error: Request rejected (429)' },
      error: 'rate_limit',
    });
    fire(data, { hook_event_name: 'UserPromptSubmit', session_id: ID });
    expect(read(data).status).toBe('working');
    expect(read(data).waiting).toBeUndefined();
    fire(data, { hook_event_name: 'StopFailure', session_id: ID, error: 'server_error' });
    expect(read(data).waiting).toEqual({ type: 'api_error', message: 'server_error' });
    fire(data, { hook_event_name: 'UserPromptSubmit', session_id: ID });
    expect(read(data).error).toBeUndefined();
  });

  it('carries on through a compaction in the middle of a turn, which claude reports as a session start', () => {
    const data = mkdtempSync(join(tmpdir(), 'cw-hook-'));
    fire(data, { hook_event_name: 'UserPromptSubmit', session_id: ID });
    fire(data, { hook_event_name: 'SessionStart', session_id: ID, source: 'compact' });
    expect(read(data)).toMatchObject({ status: 'working', last_event: 'UserPromptSubmit' });
    expect(readFileSync(join(sessions(data), `${ID}.events.jsonl`), 'utf8')).not.toContain('SessionStart');
    fire(data, { hook_event_name: 'SessionStart', session_id: ID, source: 'resume' });
    expect(read(data).status).toBe('idle');
  });

  it('does not let a subagent’s tool calls change the status', () => {
    const data = mkdtempSync(join(tmpdir(), 'cw-hook-'));
    fire(data, { hook_event_name: 'UserPromptSubmit', session_id: ID });
    fire(data, { hook_event_name: 'Stop', session_id: ID });
    // A subagent's call can arrive after claude's Stop.
    fire(data, { hook_event_name: 'PostToolUse', session_id: ID, tool_name: 'Read', agent_id: 'a1', agent_type: 'Explore' });
    expect(read(data)).toMatchObject({ status: 'idle', last_event: 'Stop' });
  });

  it('returns to working when the subagent that raised a permission prompt carries on', () => {
    const data = mkdtempSync(join(tmpdir(), 'cw-hook-'));
    fire(data, { hook_event_name: 'UserPromptSubmit', session_id: ID });
    fire(data, { hook_event_name: 'Notification', session_id: ID, agent_id: 'a1', notification_type: 'permission_prompt', message: 'Needs Bash' });
    expect(read(data)).toMatchObject({ status: 'needs_input', waiting_agent_id: 'a1' });
    // Another subagent's call does not answer it.
    fire(data, { hook_event_name: 'PreToolUse', session_id: ID, tool_name: 'Read', agent_id: 'a2' });
    expect(read(data).status).toBe('needs_input');
    fire(data, { hook_event_name: 'PreToolUse', session_id: ID, tool_name: 'Bash', agent_id: 'a1' });
    const state = read(data);
    expect(state.status).toBe('working');
    expect(state.waiting).toBeUndefined();
    expect(state.waiting_agent_id).toBeUndefined();
  });

  it('waits for the lock another hook holds before changing the session file, and clears one a dead hook left', async () => {
    const data = mkdtempSync(join(tmpdir(), 'cw-hook-'));
    fire(data, { hook_event_name: 'UserPromptSubmit', session_id: ID });
    const lock = join(sessions(data), `${ID}.json.lock`);
    writeFileSync(lock, '');
    const child = spawn(process.execPath, [HOOK_SCRIPT], { env: { ...process.env, CW_DATA_DIR: data, CW_WORKSPACE_ID: 'ws-0123abcd' } });
    const done = new Promise<void>((resolve) => child.on('close', () => resolve()));
    child.stdin.end(JSON.stringify({ hook_event_name: 'Stop', session_id: ID }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    // Held: the hook has not written its change yet.
    expect(read(data).status).toBe('working');
    rmSync(lock);
    await done;
    expect(read(data).status).toBe('idle');
    expect(existsSync(lock)).toBe(false);

    // A lock nobody will release is old enough to be taken as a dead hook's.
    writeFileSync(lock, '');
    const old = new Date(Date.now() - 10_000);
    utimesSync(lock, old, old);
    fire(data, { hook_event_name: 'UserPromptSubmit', session_id: ID });
    expect(read(data).status).toBe('working');
    expect(existsSync(lock)).toBe(false);
  });

  it('keeps every change when hooks of parallel tool calls run at once', async () => {
    const data = mkdtempSync(join(tmpdir(), 'cw-hook-'));
    fire(data, { hook_event_name: 'UserPromptSubmit', session_id: ID });
    const run = (event: unknown) =>
      new Promise<void>((resolve) => {
        const child = spawn(process.execPath, [HOOK_SCRIPT], { env: { ...process.env, CW_DATA_DIR: data, CW_WORKSPACE_ID: 'ws-0123abcd' } });
        child.on('close', () => resolve());
        child.stdin.end(JSON.stringify(event));
      });
    const other = { hook_event_name: 'PostToolUse', session_id: ID, tool_name: 'Read' };
    await Promise.all([run({ ...other, tool_name: 'mcp__claude-in-chrome__navigate' }), ...Array.from({ length: 12 }, () => run(other))]);
    expect(read(data).browser_at).toEqual(expect.any(String));
  });

  it('notes a compaction claude made by itself, leaving the status alone, and not one the person asked for or a subagent made', () => {
    const data = mkdtempSync(join(tmpdir(), 'cw-hook-'));
    fire(data, { hook_event_name: 'PreCompact', session_id: ID, trigger: 'auto' });
    expect(existsSync(join(sessions(data), `${ID}.json`))).toBe(false);
    fire(data, { hook_event_name: 'UserPromptSubmit', session_id: ID });
    fire(data, { hook_event_name: 'PreCompact', session_id: ID, trigger: 'manual' });
    fire(data, { hook_event_name: 'PreCompact', session_id: ID, trigger: 'auto', agent_id: 'agent-1' });
    expect(read(data).compacted_at).toBeUndefined();
    fire(data, { hook_event_name: 'PreCompact', session_id: ID, trigger: 'auto' });
    expect(read(data)).toMatchObject({ compacted_at: expect.any(String), status: 'working', last_event: 'UserPromptSubmit' });
  });

  it('notes a Claude in Chrome tool call, and no other tool', () => {
    const data = mkdtempSync(join(tmpdir(), 'cw-hook-'));
    fire(data, { hook_event_name: 'PostToolUse', session_id: ID, tool_name: 'Bash' });
    expect(read(data).browser_at).toBeUndefined();
    fire(data, { hook_event_name: 'PostToolUse', session_id: ID, tool_name: 'mcp__claude-in-chrome__navigate' });
    expect(read(data).browser_at).toEqual(expect.any(String));
  });

  it('exits 0 and writes nothing for bad input, an unknown event, or an id that is not a plain one', () => {
    const data = mkdtempSync(join(tmpdir(), 'cw-hook-'));
    const runs = [
      fire(data, 'not json'),
      fire(data, ''),
      fire(data, { hook_event_name: 'Elicitation', session_id: ID }),
      fire(data, { hook_event_name: 'Stop', session_id: '../../evil' }),
      fire(data, { hook_event_name: 'Stop' }),
    ];
    expect(runs.map((run) => run.status)).toEqual([0, 0, 0, 0, 0]);
    expect(() => readdirSync(sessions(data))).toThrow();
  });

  it('leaves the workspace unset when claude was not started by the helper', () => {
    const data = mkdtempSync(join(tmpdir(), 'cw-hook-'));
    fire(data, { hook_event_name: 'Stop', session_id: ID }, {});
    expect(read(data).cw_workspace_id).toBeNull();
    expect(readSessionStatus(sessions(data)).size).toBe(0);
  });
});

describe('hooks/session-state.ts activity', () => {
  const events = (data: string, id = ID) =>
    readFileSync(join(sessions(data), `${id}.events.jsonl`), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));

  it('appends one line per event the activity view draws, with the tool call summarised and the agent named', () => {
    const data = mkdtempSync(join(tmpdir(), 'cw-hook-'));
    const base = { session_id: ID, prompt_id: 'p1', cwd: '/repo' };
    fire(data, { ...base, hook_event_name: 'UserPromptSubmit', prompt: 'fix the\n  bug' });
    fire(data, { ...base, hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'pest' }, tool_use_id: 'u1' });
    fire(data, {
      ...base,
      hook_event_name: 'PreToolUse',
      tool_name: 'Edit',
      tool_input: { file_path: '/repo/a.ts', old_string: 'x'.repeat(5000) },
      tool_use_id: 'u2',
    });
    fire(data, { ...base, hook_event_name: 'PostToolUseFailure', tool_name: 'Edit', tool_input: { file_path: '/repo/a.ts' }, tool_use_id: 'u2' });
    fire(data, {
      ...base,
      hook_event_name: 'PreToolUse',
      tool_name: 'Agent',
      tool_input: { description: 'Find it', subagent_type: 'Explore', prompt: 'long' },
      tool_use_id: 'u9',
    });
    fire(data, { ...base, hook_event_name: 'SubagentStart', agent_id: 'a1', agent_type: 'Explore' });
    fire(data, {
      ...base,
      hook_event_name: 'PreToolUse',
      agent_id: 'a1',
      agent_type: 'Explore',
      tool_name: 'Bash',
      tool_input: { command: 'ls', description: 'List files' },
      tool_use_id: 'u3',
    });
    fire(data, { ...base, hook_event_name: 'PreCompact', trigger: 'auto' });
    fire(data, { ...base, hook_event_name: 'Notification', message: 'needs input' });
    fire(data, { ...base, hook_event_name: 'Stop' });
    expect(events(data)).toEqual([
      { at: expect.any(String), event: 'UserPromptSubmit', promptId: 'p1', summary: 'fix the bug' },
      { at: expect.any(String), event: 'PreToolUse', promptId: 'p1', tool: 'Skill', summary: 'pest', toolUseId: 'u1' },
      { at: expect.any(String), event: 'PreToolUse', promptId: 'p1', tool: 'Edit', summary: '/repo/a.ts', file: '/repo/a.ts', toolUseId: 'u2' },
      { at: expect.any(String), event: 'PostToolUseFailure', promptId: 'p1', tool: 'Edit', summary: '/repo/a.ts', file: '/repo/a.ts', toolUseId: 'u2' },
      { at: expect.any(String), event: 'PreToolUse', promptId: 'p1', tool: 'Agent', summary: 'Find it', subagentType: 'Explore', toolUseId: 'u9' },
      { at: expect.any(String), event: 'SubagentStart', promptId: 'p1', agentId: 'a1', agentType: 'Explore' },
      {
        at: expect.any(String),
        event: 'PreToolUse',
        promptId: 'p1',
        agentId: 'a1',
        agentType: 'Explore',
        tool: 'Bash',
        summary: 'List files',
        toolUseId: 'u3',
      },
      { at: expect.any(String), event: 'PreCompact', promptId: 'p1', summary: 'auto' },
      { at: expect.any(String), event: 'Notification', promptId: 'p1', summary: 'needs input' },
      { at: expect.any(String), event: 'Stop', promptId: 'p1' },
    ]);
    // A long paste reaches the hook wrapped in tags; the prompt is what was pasted, so a loop's step still reads as its own.
    fire(data, {
      ...base,
      prompt_id: 'p2',
      hook_event_name: 'UserPromptSubmit',
      prompt: '\n\n<pasted_content id="7">\nreview\n PROJ-123\n</pasted_content id="7">\n',
    });
    expect(events(data).at(-1)).toMatchObject({ event: 'UserPromptSubmit', summary: 'review PROJ-123' });
    fire(data, { ...base, hook_event_name: 'Stop' });
    // An event that only sets a status leaves no line, and one that only draws activity leaves the status alone.
    expect(read(data)).toMatchObject({ status: 'idle', last_event: 'Stop' });
    fire(data, { ...base, hook_event_name: 'SubagentStop', agent_id: 'a1', agent_type: 'Explore' });
    expect(read(data)).toMatchObject({ status: 'idle', last_event: 'Stop' });
    expect(events(data).at(-1)).toMatchObject({ event: 'SubagentStop', agentId: 'a1' });
  });

  it('writes no events file for a session whose id is not a plain name', () => {
    const data = mkdtempSync(join(tmpdir(), 'cw-hook-'));
    fire(data, { hook_event_name: 'SubagentStart', session_id: '../x', agent_id: 'a1' });
    expect(() => readdirSync(sessions(data))).toThrow();
  });

  it("records the Code Mode setting the session started with, taking the helper's own word over the variable claude can rewrite", () => {
    const start = (env: Record<string, string>) => {
      const data = mkdtempSync(join(tmpdir(), 'cw-hook-'));
      fire(data, { hook_event_name: 'SessionStart', session_id: ID, cwd: '/repo' }, { CW_WORKSPACE_ID: 'ws-0123abcd', ...env });
      return read(data).code_mode;
    };
    expect(start({})).toBeNull();
    expect(start({ CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' })).toBe(true);
    expect(start({ CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '0' })).toBe(false);
    expect(start({ CW_CODE_MODE: '0', CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' })).toBe(false);
  });
});

describe('hooks/session-state.ts: waits', () => {
  it('keeps a line for each wait, with what it was for, and none for a notification that is only news', () => {
    const data = mkdtempSync(join(tmpdir(), 'cw-hook-'));
    fire(data, { hook_event_name: 'SessionStart', session_id: ID });
    fire(data, { hook_event_name: 'UserPromptSubmit', session_id: ID, prompt: 'go' });
    fire(data, {
      hook_event_name: 'Notification',
      session_id: ID,
      notification_type: 'permission_prompt',
      message: 'Claude needs your permission\nto use Bash',
    });
    fire(data, { hook_event_name: 'Notification', session_id: ID, notification_type: 'auth_success', message: 'Signed in' });
    const lines = readFileSync(join(sessions(data), `${ID}.events.jsonl`), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(lines.filter((line) => line.event === 'Notification')).toEqual([
      { at: expect.any(String), event: 'Notification', summary: 'Claude needs your permission to use Bash', waitType: 'permission_prompt' },
    ]);
  });
});
