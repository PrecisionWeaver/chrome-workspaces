import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ControlToClient } from '../../../shared/protocol/protocol';
import { connectControl, opened, startHarness, type Harness } from '../../testing/harness';
import { waitFor } from '../../testing/wait-for';
import { MAX_PASTE_LENGTH } from '../pty/paste';

let h: Harness;

/**
 * Resolves once the helper has dealt with everything sent before it. Messages on a socket are handled in order and
 * answered in order, so the reply to a request sent last shows that what came earlier was handled, and sent nothing,
 * which a fixed sleep can only guess at.
 */
async function roundTrip(ws: ReturnType<typeof connectControl>['ws'], messages: ControlToClient[]): Promise<void> {
  const answered = () => messages.filter((m) => m.type === 'systemLog').length;
  const before = answered();
  ws.send(JSON.stringify({ type: 'systemLog' }));
  await waitFor(() => answered() > before);
}

beforeEach(async () => {
  h = await startHarness();
});

afterEach(async () => {
  await h.close();
});

function lastState(messages: ControlToClient[]) {
  const states = messages.filter((m) => m.type === 'state');
  return states[states.length - 1];
}

// Workspace, git, admin and pull request requests have their own tests beside their handlers.
describe('control channel', () => {
  it('sends the current state on connect', async () => {
    const a = h.store.create({ name: 'a', cwd: h.defaultCwd });
    h.statuses[a.id] = 'needs_input';
    const { ws, messages } = connectControl(h);
    await waitFor(() => messages.length > 0);
    expect(messages[0]).toEqual({
      type: 'state',
      workspaces: [expect.objectContaining({ id: a.id })],
      statuses: { [a.id]: 'needs_input' },
      waiting: {},
      reviews: { items: [], error: null, fetchedAt: null, refreshing: false },
      codeModeDefault: false,
    });
    ws.close();
  });

  it('joins a workspace with no window to the window asked for and asks for its tab group there, leaving a paired one alone', async () => {
    const a = h.store.create({ name: 'a', cwd: h.defaultCwd });
    const b = h.store.create({ name: 'b', cwd: h.defaultCwd });
    h.store.pairWindow(b.id, 3);
    const { ws, messages } = connectControl(h);
    await opened(ws);

    ws.send(JSON.stringify({ type: 'join', id: a.id, windowId: 7 }));
    await waitFor(() => messages.some((m) => m.type === 'group'));
    expect(messages.filter((m) => m.type === 'group')).toEqual([{ type: 'group', id: a.id }]);
    expect(h.store.get(a.id)).toMatchObject({ windowId: 7, groupId: null });

    ws.send(JSON.stringify({ type: 'join', id: b.id, windowId: 7 }));
    // A request with a reply, so the join before it has been handled by the time the reply lands.
    ws.send(JSON.stringify({ type: 'listSessions', id: b.id }));
    await waitFor(() => messages.some((m) => m.type === 'sessions'));
    expect(h.store.get(b.id)?.windowId).toBe(3);
    expect(messages.filter((m) => m.type === 'group')).toHaveLength(1);
    ws.close();
  });

  it('pairs windows and records tabs, broadcasting the new state', async () => {
    const a = h.store.create({ name: 'a', cwd: h.defaultCwd });
    const { ws, messages } = connectControl(h);
    await opened(ws);

    ws.send(JSON.stringify({ type: 'pair', id: a.id, windowId: 7 }));
    ws.send(JSON.stringify({ type: 'tabs', windowId: 7, urls: ['https://x/1'] }));
    await waitFor(() => {
      const state = lastState(messages);
      return state?.type === 'state' && state.workspaces[0]?.lastTabUrls[0] === 'https://x/1';
    });
    expect(h.store.get(a.id)).toMatchObject({ windowId: 7, lastTabUrls: ['https://x/1'] });

    ws.send(JSON.stringify({ type: 'unpair', windowId: 7 }));
    await waitFor(() => h.store.get(a.id)?.windowId === null);
    ws.close();
  });

  it('records the tab group the extension reports, and keeps the window when the group goes', async () => {
    const b = h.store.create({ name: 'b', cwd: h.defaultCwd });
    const { ws } = connectControl(h);
    await opened(ws);
    ws.send(JSON.stringify({ type: 'pair', id: b.id, windowId: 9, groupId: 44 }));
    await waitFor(() => h.store.get(b.id)?.groupId === 44);
    ws.send(JSON.stringify({ type: 'unpairGroup', groupId: 44 }));
    await waitFor(() => h.store.get(b.id)?.groupId === null);
    expect(h.store.get(b.id)?.windowId).toBe(9);
    ws.close();
  });

  it('removes a workspace and ends its terminal session', async () => {
    const a = h.store.create({ name: 'a', cwd: h.defaultCwd });
    const session = h.sessions.create({ id: a.id, command: '/bin/cat', args: [], cwd: h.defaultCwd });
    const shell = h.sessions.create({ id: `shell-${a.id}`, command: '/bin/cat', args: [], cwd: h.defaultCwd });
    const { ws } = connectControl(h);
    await opened(ws);
    ws.send(JSON.stringify({ type: 'remove', id: a.id }));
    await waitFor(() => h.store.list().length === 0);
    await waitFor(() => session.exited);
    expect(h.sessions.get(a.id)).toBeUndefined();
    ws.close();
    await waitFor(() => shell.exited);
    expect(h.sessions.get(`shell-${a.id}`)).toBeUndefined();
  });

  // Root can write into a read-only folder, so there is no failed save to survive.
  it.skipIf(process.getuid?.() === 0)('survives a request the store could not save', async () => {
    const a = h.store.create({ name: 'a', cwd: h.defaultCwd });
    const { ws, messages } = connectControl(h);
    await opened(ws);
    chmodSync(h.dataDir, 0o555);
    try {
      ws.send(JSON.stringify({ type: 'rename', id: a.id, name: 'lost' }));
      await roundTrip(ws, messages);
    } finally {
      chmodSync(h.dataDir, 0o755);
    }
    ws.send(JSON.stringify({ type: 'rename', id: a.id, name: 'kept' }));
    await waitFor(() => h.store.get(a.id)?.name === 'kept');
    ws.close();
  });

  it('plays the sound a notification asks for', async () => {
    const { ws } = connectControl(h);
    await opened(ws);
    ws.send(JSON.stringify({ type: 'playSound', sound: 'Glass' }));
    await waitFor(() => h.playedSounds.length > 0);
    expect(h.playedSounds).toEqual(['Glass']);
    ws.close();
  });

  it('ignores malformed messages without dropping the connection', async () => {
    const a = h.store.create({ name: 'a', cwd: h.defaultCwd });
    const { ws } = connectControl(h);
    await opened(ws);
    ws.send('not json');
    ws.send(JSON.stringify({ type: 'pair', id: a.id, windowId: 'seven' }));
    ws.send(JSON.stringify({ type: 'pair', id: 'ws-unknown0', windowId: 1 }));
    ws.send(JSON.stringify({ type: 'pair', id: a.id, windowId: 3 }));
    await waitFor(() => h.store.get(a.id)?.windowId === 3);
    ws.close();
  });

  it('pastes sent text into a running terminal without submitting it, and says so when there is none', async () => {
    const running = h.store.create({ name: 'running', cwd: h.defaultCwd });
    const idle = h.store.create({ name: 'idle', cwd: h.defaultCwd });
    // `cat` echoes what it is given, so the paste shows up in the session's output.
    const session = h.sessions.create({ id: running.id, command: '/bin/cat', args: [], cwd: h.defaultCwd });
    let output = '';
    session.attach(
      (data) => (output += data),
      () => {},
    );

    const { ws, messages } = connectControl(h);
    await opened(ws);
    ws.send(JSON.stringify({ type: 'sendText', id: running.id, text: 'https://example.com/a\u001b[201~ rm -rf ~' }));
    ws.send(JSON.stringify({ type: 'sendText', id: idle.id, text: 'hello' }));
    ws.send(JSON.stringify({ type: 'sendText', id: running.id, text: '' }));
    await waitFor(() => messages.filter((m) => m.type === 'sent').length === 2);

    const sent = messages.filter((m) => m.type === 'sent');
    expect(sent.find((m) => m.id === running.id)).toMatchObject({ ok: true });
    expect(sent.find((m) => m.id === idle.id)).toMatchObject({ ok: false, message: expect.stringContaining('no running terminal') });
    await waitFor(() => output.includes('example.com'));
    // The escape the page tried to smuggle in was stripped, and nothing submitted the line.
    expect(output).toContain('https://example.com/a[201~ rm -rf ~');
    expect(output).not.toContain('\x1b[201~ rm');
    ws.close();
  });

  it('says so when text sent to a workspace is cut to the paste limit', async () => {
    const workspace = h.store.create({ name: 'long', cwd: h.defaultCwd });
    h.sessions.create({ id: workspace.id, command: '/bin/cat', args: [], cwd: h.defaultCwd });
    const { ws, messages } = connectControl(h);
    await opened(ws);
    ws.send(JSON.stringify({ type: 'sendText', id: workspace.id, text: 'x'.repeat(MAX_PASTE_LENGTH + 1) }));
    await waitFor(() => messages.some((m) => m.type === 'sent'));
    expect(messages.find((m) => m.type === 'sent')).toMatchObject({
      ok: true,
      message: 'Pasted the first 20,000 characters into its terminal, not submitted.',
    });
    ws.close();
  });

  it('presses Enter on what was pasted, but not while claude is at a prompt', async () => {
    const workspace = h.store.create({ name: 'reply', cwd: h.defaultCwd });
    const idle = h.store.create({ name: 'closed', cwd: h.defaultCwd });
    const session = h.sessions.create({ id: workspace.id, command: '/bin/cat', args: [], cwd: h.defaultCwd });
    const { ws, messages } = connectControl(h);
    await opened(ws);
    const answers = () => messages.filter((m) => m.type === 'sent');
    const press = (id: string) => ws.send(JSON.stringify({ type: 'pressEnter', id }));
    // cat repeats a line only once Enter is pressed.
    const shown = () => session.snapshot().split('keep going').length - 1;
    ws.send(JSON.stringify({ type: 'sendText', id: workspace.id, text: 'keep going' }));
    await waitFor(() => shown() === 1);
    h.statuses[workspace.id] = 'needs_input';
    h.waiting[workspace.id] = { type: 'permission_prompt', message: '' };
    press(workspace.id);
    press(idle.id);
    await waitFor(() => answers().length === 3);
    expect(answers()[1]).toMatchObject({ ok: false, message: expect.stringContaining('waiting on a prompt') });
    expect(answers()[2]).toMatchObject({ ok: false, message: expect.stringContaining('no running terminal') });
    expect(shown()).toBe(1);

    h.statuses[workspace.id] = 'idle';
    delete h.waiting[workspace.id];
    press(workspace.id);
    await waitFor(() => shown() === 2);
    ws.close();
  });

  it('suggests replies for a workspace, from its pull request and what is usually said', async () => {
    const workspace = h.store.create({ name: 'replies', cwd: h.defaultCwd });
    h.statuses[workspace.id] = 'idle';
    h.resumeIds[workspace.id] = 'session-1';
    h.activityFiles[workspace.id] = join(mkdtempSync(join(tmpdir(), 'cw-replies-')), 'events.jsonl');
    writeFileSync(
      h.activityFiles[workspace.id]!,
      [
        { at: '2026-01-01T09:00:00Z', event: 'UserPromptSubmit', promptId: 'p1', summary: 'have a look' },
        { at: '2026-01-01T09:01:00Z', event: 'Stop', promptId: 'p1' },
      ]
        .map((event) => `${JSON.stringify(event)}\n`)
        .join(''),
    );
    h.usualReplies['session-1'] = ['post it'];
    h.branchPrJson = JSON.stringify({
      number: 7,
      url: 'https://github.com/acme/app/pull/7',
      state: 'MERGED',
      mergedAt: '2026-01-01T10:00:00Z',
      author: { login: 'octocat' },
    });
    const { ws, messages } = connectControl(h);
    await opened(ws);
    ws.send(JSON.stringify({ type: 'listReplies', id: workspace.id }));
    await waitFor(() => messages.some((m) => m.type === 'replies'));
    expect(messages.find((m) => m.type === 'replies')).toEqual({
      type: 'replies',
      id: workspace.id,
      mode: 'ready',
      suggestions: ['I merged it', 'post it'],
    });
    ws.close();
  });

  it("lists a workspace's earlier conversations, and resumes one by ending the session with a reset", async () => {
    const workspace = h.store.create({ name: 'w', cwd: h.defaultCwd });
    const past = { id: '169128c8-8b10-48e0-993f-a743c8fad9ef', startedAt: '2026-01-01T10:00:00Z', status: null, firstPrompt: 'fix it', codeMode: null };
    h.pastSessions[workspace.id] = [past];
    const { ws, messages } = connectControl(h);
    await opened(ws);
    ws.send(JSON.stringify({ type: 'listSessions', id: workspace.id }));
    await waitFor(() => messages.some((m) => m.type === 'sessions'));
    expect(messages.find((m) => m.type === 'sessions')).toEqual({ type: 'sessions', id: workspace.id, sessions: [past] });

    ws.send(JSON.stringify({ type: 'resumeSession', id: workspace.id, sessionId: 'not-a-session' }));
    ws.send(JSON.stringify({ type: 'resumeSession', id: workspace.id, sessionId: past.id }));
    await waitFor(() => messages.some((m) => m.type === 'sessionReset'));
    expect(h.resumed).toEqual([[workspace.id, past.id]]);
    expect(messages.find((m) => m.type === 'sessionReset')).toEqual({ type: 'sessionReset', id: workspace.id });
    ws.close();
  });

  it('puts a workspace back in the mode an earlier conversation started in when resuming it', async () => {
    const workspace = h.store.create({ name: 'w', cwd: h.defaultCwd, codeMode: true });
    const past = { id: '169128c8-8b10-48e0-993f-a743c8fad9ef', startedAt: '2026-01-01T10:00:00Z', status: null, firstPrompt: 'fix it', codeMode: false };
    h.pastSessions[workspace.id] = [past];
    const { ws, messages } = connectControl(h);
    await opened(ws);
    ws.send(JSON.stringify({ type: 'resumeSession', id: workspace.id, sessionId: past.id }));
    await waitFor(() => messages.some((m) => m.type === 'sessionReset'));
    expect(h.store.get(workspace.id)?.codeMode).toBe(false);
    ws.close();
  });

  it('switches a workspace between Code Mode on and off with a new conversation that is pointed at the last one', async () => {
    const SESSION = '169128c8-8b10-48e0-993f-a743c8fad9ef';
    const workspace = h.store.create({ name: 'w', cwd: h.defaultCwd });
    const untouched = h.store.create({ name: 'new', cwd: h.defaultCwd, prompt: 'first message', codeMode: true });
    h.resumeIds[workspace.id] = SESSION;
    h.transcripts[workspace.id] = '/Users/me/.claude/projects/app/t.jsonl';
    // The workspace picked no mode, so it is in the one claude's settings give it: on.
    h.codeModeDefault = true;
    const { ws, messages } = connectControl(h);
    await opened(ws);
    ws.send(JSON.stringify({ type: 'switchCodeMode', id: 'ws-missing', codeMode: false }));
    // Already on, by its own pick or by the default: nothing to switch.
    ws.send(JSON.stringify({ type: 'switchCodeMode', id: untouched.id, codeMode: true }));
    ws.send(JSON.stringify({ type: 'switchCodeMode', id: workspace.id, codeMode: true }));
    ws.send(JSON.stringify({ type: 'switchCodeMode', id: workspace.id, codeMode: false }));
    await waitFor(() => messages.some((m) => m.type === 'sessionReset'));
    expect(h.startedFresh).toEqual([workspace.id]);
    expect(messages.filter((m) => m.type === 'sessionReset')).toEqual([{ type: 'sessionReset', id: workspace.id }]);
    const switched = h.store.get(workspace.id);
    expect(switched?.codeMode).toBe(false);
    expect(switched?.prompt).toContain(`Claude session ${SESSION}`);
    expect(switched?.prompt).toContain('/Users/me/.claude/projects/app/t.jsonl');

    // No conversation to continue: the first message it was waiting to send stays.
    ws.send(JSON.stringify({ type: 'switchCodeMode', id: untouched.id, codeMode: false }));
    await waitFor(() => h.startedFresh.length === 2);
    expect(h.store.get(untouched.id)).toMatchObject({ codeMode: false, prompt: 'first message' });
    ws.close();
  });

  it("sends a workspace's recent activity from its transcript, and says so when there is none", async () => {
    const withTranscript = h.store.create({ name: 'busy', cwd: h.defaultCwd });
    const without = h.store.create({ name: 'new', cwd: h.defaultCwd });
    const file = join(mkdtempSync(join(tmpdir(), 'cw-ctl-tl-')), 't.jsonl');
    writeFileSync(
      file,
      `${[
        JSON.stringify({ type: 'user', timestamp: '2026-10-08T10:00:00Z', message: { role: 'user', content: 'fix the bug' } }),
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-10-08T10:00:03Z',
          message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Edit', input: { file_path: '/repo/a.ts' } }] },
        }),
      ].join('\n')}\n`,
    );
    h.transcripts[withTranscript.id] = file;

    const { ws, messages } = connectControl(h);
    await opened(ws);
    ws.send(JSON.stringify({ type: 'timeline', id: withTranscript.id }));
    ws.send(JSON.stringify({ type: 'timeline', id: without.id }));
    ws.send(JSON.stringify({ type: 'timeline', id: 'ws-00000000' }));
    await waitFor(() => messages.filter((m) => m.type === 'timeline').length === 3);
    const replies = messages.filter((m): m is Extract<ControlToClient, { type: 'timeline' }> => m.type === 'timeline');
    expect(replies.find((m) => m.id === withTranscript.id)).toMatchObject({
      error: null,
      events: [
        { kind: 'you', summary: 'fix the bug' },
        { kind: 'tool', tool: 'Edit', file: '/repo/a.ts' },
      ],
    });
    expect(replies.find((m) => m.id === without.id)).toMatchObject({ events: [], error: expect.stringContaining('no claude session') });
    expect(replies.find((m) => m.id === 'ws-00000000')).toMatchObject({ events: [], error: expect.any(String) });
    ws.close();
  });

  it("follows a workspace's activity: a reply at once, another on every push, and none once it stops following", async () => {
    const busy = h.store.create({ name: 'busy', cwd: h.defaultCwd });
    const fresh = h.store.create({ name: 'new', cwd: h.defaultCwd });
    const file = join(mkdtempSync(join(tmpdir(), 'cw-ctl-act-')), 's.events.jsonl');
    writeFileSync(file, `${JSON.stringify({ at: '2026-10-08T10:00:00Z', event: 'UserPromptSubmit', promptId: 'p1', summary: 'fix the bug' })}\n`);
    h.activityFiles[busy.id] = file;

    const { ws, messages } = connectControl(h);
    await opened(ws);
    const replies = () => messages.filter((m): m is Extract<ControlToClient, { type: 'activity' }> => m.type === 'activity');
    ws.send(JSON.stringify({ type: 'activity', id: busy.id }));
    await waitFor(() => replies().length === 1);
    expect(replies()[0]).toMatchObject({ id: busy.id, error: null, items: [{ kind: 'turn', prompt: 'fix the bug', endedAt: null }] });

    writeFileSync(file, `${JSON.stringify({ at: '2026-10-08T10:00:05Z', event: 'Stop', promptId: 'p1' })}\n`, { flag: 'a' });
    h.control.pushActivity();
    await waitFor(() => replies().length === 2);
    expect(replies()[1].items[0]).toMatchObject({ endedAt: '2026-10-08T10:00:05Z' });

    ws.send(JSON.stringify({ type: 'activity', id: fresh.id }));
    await waitFor(() => replies().length === 3);
    expect(replies()[2]).toMatchObject({ id: fresh.id, items: [], error: expect.stringContaining('no claude session') });
    ws.send(JSON.stringify({ type: 'activity', id: 'ws-00000000' }));
    await waitFor(() => replies().length === 4);
    expect(replies()[3]).toMatchObject({ items: [], error: expect.any(String) });

    ws.send(JSON.stringify({ type: 'activity', id: null }));
    await roundTrip(ws, messages);
    h.control.pushActivity();
    await roundTrip(ws, messages);
    expect(replies().length).toBe(4);
    ws.close();
  });

  it('does not send a following client the same turns again when a push changes nothing for it', async () => {
    const busy = h.store.create({ name: 'busy', cwd: h.defaultCwd });
    const file = join(mkdtempSync(join(tmpdir(), 'cw-ctl-act-')), 's.events.jsonl');
    writeFileSync(file, `${JSON.stringify({ at: '2026-10-08T10:00:00Z', event: 'UserPromptSubmit', promptId: 'p1', summary: 'fix the bug' })}\n`);
    h.activityFiles[busy.id] = file;

    const { ws, messages } = connectControl(h);
    await opened(ws);
    const replies = () => messages.filter((m) => m.type === 'activity');
    ws.send(JSON.stringify({ type: 'activity', id: busy.id }));
    await waitFor(() => replies().length === 1);
    // Another session's event touched the folder: this one's turns are as they were.
    h.control.pushActivity();
    h.control.pushActivity();
    await roundTrip(ws, messages);
    expect(replies().length).toBe(1);

    writeFileSync(file, `${JSON.stringify({ at: '2026-10-08T10:00:05Z', event: 'Stop', promptId: 'p1' })}\n`, { flag: 'a' });
    h.control.pushActivity();
    await waitFor(() => replies().length === 2);
    ws.close();
  });

  it('answers listRepos to the asking client only', async () => {
    h.repos.push({ name: 'chrome-workspaces', path: '/w/chrome-workspaces', root: 'Websites' });
    const asker = connectControl(h);
    const other = connectControl(h);
    await Promise.all([opened(asker.ws), opened(other.ws)]);
    asker.ws.send(JSON.stringify({ type: 'listRepos' }));
    await waitFor(() => asker.messages.some((m) => m.type === 'repos'));
    expect(asker.messages.find((m) => m.type === 'repos')).toEqual({ type: 'repos', repos: h.repos });
    expect(other.messages.some((m) => m.type === 'repos')).toBe(false);
    asker.ws.close();
    other.ws.close();
  });

  it('answers listTemplates with the team templates, reporting a file it cannot read', async () => {
    const template = { id: 'team:0', name: 'Review', repo: '/code/app', model: '', tabs: '', message: '', window: 'new' as const, worktree: false };
    h.teamTemplates.push(template);
    const { ws, messages } = connectControl(h);
    await opened(ws);
    ws.send(JSON.stringify({ type: 'listTemplates' }));
    await waitFor(() => messages.some((m) => m.type === 'templates'));
    expect(messages.find((m) => m.type === 'templates')).toEqual({ type: 'templates', templates: [template], error: null });
    h.templatesError = 'cannot read /team/templates.json';
    ws.send(JSON.stringify({ type: 'listTemplates' }));
    await waitFor(() => messages.filter((m) => m.type === 'templates').length === 2);
    expect(messages.filter((m) => m.type === 'templates')[1]).toEqual({ type: 'templates', templates: [], error: 'cannot read /team/templates.json' });
    ws.close();
  });

  it('answers listCommands with what claude offers where the workspace works, following it into a worktree', async () => {
    const workspace = h.store.create({ name: 'w', cwd: h.defaultCwd });
    const ship = { name: 'acme-kit:ship', kind: 'command' as const, description: 'Ship it.', argumentHint: '<PROJ-123>' };
    const tree = join(h.defaultCwd, '.worktrees', 'feat-x');
    h.slashCommands[h.defaultCwd] = [ship];
    h.slashCommands[tree] = [{ ...ship, name: 'acme-kit:quest' }];
    const { ws, messages } = connectControl(h);
    await opened(ws);
    const replies = () => messages.filter((m) => m.type === 'commands');
    ws.send(JSON.stringify({ type: 'listCommands', id: workspace.id }));
    await waitFor(() => replies().length === 1);
    expect(replies()[0]).toEqual({ type: 'commands', id: workspace.id, commands: [ship], error: null });

    h.workingDirs[workspace.id] = tree;
    ws.send(JSON.stringify({ type: 'listCommands', id: workspace.id }));
    await waitFor(() => replies().length === 2);
    expect(replies()[1]).toMatchObject({ commands: [{ name: 'acme-kit:quest' }] });

    ws.send(JSON.stringify({ type: 'listCommands', id: 'gone' }));
    await waitFor(() => replies().length === 3);
    expect(replies()[2]).toEqual({ type: 'commands', id: 'gone', commands: [], error: 'No such workspace.' });
    ws.close();
  });

  it('answers listCommandsIn for a folder, the default folder when none is given, and says when there is no such folder', async () => {
    const ship = { name: 'acme-kit:ship', kind: 'command' as const, description: 'Ship it.', argumentHint: '' };
    h.slashCommands[h.defaultCwd] = [ship];
    const { ws, messages } = connectControl(h);
    await opened(ws);
    const replies = () => messages.filter((m) => m.type === 'commandsIn');
    ws.send(JSON.stringify({ type: 'listCommandsIn', cwd: h.defaultCwd }));
    ws.send(JSON.stringify({ type: 'listCommandsIn', cwd: '' }));
    ws.send(JSON.stringify({ type: 'listCommandsIn', cwd: join(h.defaultCwd, 'nowhere') }));
    await waitFor(() => replies().length === 3);
    expect(replies()).toEqual([
      { type: 'commandsIn', cwd: h.defaultCwd, commands: [ship], error: null },
      { type: 'commandsIn', cwd: '', commands: [ship], error: null },
      { type: 'commandsIn', cwd: join(h.defaultCwd, 'nowhere'), commands: [], error: 'No such folder.' },
    ]);
    ws.close();
  });

  it('answers listPrompts to the asking client only, reporting read errors', async () => {
    h.prompts.push({ section: 'Reviews', text: '/code-review PR-URL' });
    const asker = connectControl(h);
    const other = connectControl(h);
    await Promise.all([opened(asker.ws), opened(other.ws)]);
    asker.ws.send(JSON.stringify({ type: 'listPrompts' }));
    await waitFor(() => asker.messages.some((m) => m.type === 'prompts'));
    expect(asker.messages.find((m) => m.type === 'prompts')).toEqual({
      type: 'prompts',
      prompts: [{ section: 'Reviews', text: '/code-review PR-URL' }],
      error: null,
    });

    h.promptsError = 'cannot read /x.md: ENOENT';
    asker.ws.send(JSON.stringify({ type: 'listPrompts' }));
    await waitFor(() => asker.messages.filter((m) => m.type === 'prompts').length === 2);
    expect(asker.messages.filter((m) => m.type === 'prompts')[1]).toEqual({ type: 'prompts', prompts: [], error: 'cannot read /x.md: ENOENT' });
    expect(other.messages.some((m) => m.type === 'prompts')).toBe(false);
    asker.ws.close();
    other.ws.close();
  });

  it('refreshes review requests on request', async () => {
    const { ws } = connectControl(h);
    await opened(ws);
    ws.send(JSON.stringify({ type: 'refreshReviews' }));
    await waitFor(() => h.reviewRefreshes === 1);
    ws.close();
  });
});

describe('control channel: loops', () => {
  const REVIEW = {
    name: 'Review PR',
    steps: [
      { prompt: '/code-review PR-URL', gate: false },
      { prompt: 'draft the review for PROJ-XXX', gate: false },
      { prompt: 'post it', gate: true },
    ],
  };

  it('answers listLoops with the loops file, reporting one it cannot read', async () => {
    h.loopsFile.push(REVIEW);
    const { ws, messages } = connectControl(h);
    await opened(ws);
    ws.send(JSON.stringify({ type: 'listLoops' }));
    await waitFor(() => messages.some((m) => m.type === 'loops'));
    expect(messages.find((m) => m.type === 'loops')).toEqual({ type: 'loops', loops: [REVIEW], error: null });
    ws.close();
  });

  it('sends the runs on connect, and again as a loop starts and stops', async () => {
    h.loopsFile.push(REVIEW);
    const made = h.store.create({ name: 'app#7', pr: 'https://github.com/acme/app/pull/7', cwd: h.defaultCwd });
    const { ws, messages } = connectControl(h);
    await opened(ws);
    const runs = () => messages.filter((m) => m.type === 'loopRuns');
    await waitFor(() => runs().length === 1);
    expect(runs()[0]).toEqual({ type: 'loopRuns', runs: {} });

    ws.send(JSON.stringify({ type: 'startLoop', id: made.id, name: 'Review PR' }));
    await waitFor(() => runs().length === 2);
    expect(runs()[1]).toMatchObject({ runs: { [made.id]: { loop: 'Review PR', sent: 0, state: 'ready' } } });

    ws.send(JSON.stringify({ type: 'stopLoop', id: made.id }));
    await waitFor(() => runs().length === 3);
    expect(runs()[2]).toEqual({ type: 'loopRuns', runs: {} });
    ws.close();
  });

  it('answers the Loops view with the file, saves a change, and gives every view the new list', async () => {
    h.loopsFile.push(REVIEW);
    const { ws, messages } = connectControl(h);
    const other = connectControl(h);
    await Promise.all([opened(ws), opened(other.ws)]);
    ws.send(JSON.stringify({ type: 'getLoopsEdit' }));
    await waitFor(() => messages.some((m) => m.type === 'loopsEdit'));
    expect(messages.find((m) => m.type === 'loopsEdit')).toMatchObject({ edit: { loops: [REVIEW], version: 'v1', queued: [] }, error: null });

    const entry = { name: 'Ship', steps: ['ship it'] };
    ws.send(JSON.stringify({ type: 'saveLoop', previous: null, loop: entry, version: 'v1' }));
    await waitFor(() => messages.some((m) => m.type === 'loopsResult'));
    expect(messages.find((m) => m.type === 'loopsResult')).toEqual({ type: 'loopsResult', ok: true, message: 'Saved.' });
    expect(h.loopSaves).toEqual([[null, entry]]);
    await waitFor(() => messages.filter((m) => m.type === 'loopsEdit').length === 2);
    // The other panel's palette and New workspace hear of it too.
    await waitFor(() => other.messages.some((m) => m.type === 'loops'));
    ws.close();
    other.ws.close();
  });

  it('refuses a save against a file that changed, and drops a malformed one unanswered', async () => {
    const { ws, messages } = connectControl(h);
    await opened(ws);
    ws.send(JSON.stringify({ type: 'saveLoop', previous: null, loop: ['not', 'an', 'entry'], version: 'v1' }));
    ws.send(JSON.stringify({ type: 'saveLoop', previous: null, loop: { name: 'Ship', steps: ['a'] }, version: 'old' }));
    await waitFor(() => messages.some((m) => m.type === 'loopsResult'));
    expect(messages.filter((m) => m.type === 'loopsResult')).toEqual([
      { type: 'loopsResult', ok: false, message: 'The loops file changed since this was opened.' },
    ]);
    expect(h.loopSaves).toEqual([]);
    ws.close();
  });

  it('moves a loop from the Loops view, and gives every view the new order', async () => {
    const { ws, messages } = connectControl(h);
    const other = connectControl(h);
    await Promise.all([opened(ws), opened(other.ws)]);
    ws.send(JSON.stringify({ type: 'moveLoop', name: 'Ship', before: 42, version: 'v1' }));
    ws.send(JSON.stringify({ type: 'moveLoop', name: 'Ship', before: 'Review', version: 'v1' }));
    await waitFor(() => messages.some((m) => m.type === 'loopsResult'));
    expect(messages.filter((m) => m.type === 'loopsResult')).toEqual([{ type: 'loopsResult', ok: true, message: 'Moved.' }]);
    expect(h.loopMoves).toEqual([['Ship', 'Review']]);
    await waitFor(() => messages.some((m) => m.type === 'loopsEdit'));
    await waitFor(() => other.messages.some((m) => m.type === 'loops'));
    ws.close();
    other.ws.close();
  });

  it('starts a loop from the Loops view as a trigger would, and says what became of it', async () => {
    h.loopsFile.push({ name: 'Ship', steps: [{ prompt: 'ship it', gate: false }] });
    const { ws, messages } = connectControl(h);
    await opened(ws);
    ws.send(JSON.stringify({ type: 'triggerLoop', name: 'Ship' }));
    await waitFor(() => messages.some((m) => m.type === 'loopsResult'));
    expect(messages.find((m) => m.type === 'loopsResult')).toMatchObject({
      ok: true,
      message: expect.stringMatching(/^Started "Ship" in a new workspace, Ship /),
    });
    ws.close();
  });

  it('starts a loop from the Loops view for a pull request, and drops a link that is not one unanswered', async () => {
    h.loopsFile.push({ name: 'Review', steps: [{ prompt: '/code-review PR-URL', gate: false }] });
    h.repoDirs['acme/app'] = h.defaultCwd;
    const { ws, messages } = connectControl(h);
    await opened(ws);
    ws.send(JSON.stringify({ type: 'triggerLoop', name: 'Review', pr: 'https://example.com/not-a-pr' }));
    ws.send(JSON.stringify({ type: 'triggerLoop', name: 'Review', pr: 'https://github.com/acme/app/pull/12' }));
    await waitFor(() => messages.some((m) => m.type === 'loopsResult'));
    const results = messages.filter((m) => m.type === 'loopsResult');
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ ok: true, message: expect.stringContaining('app#12') });
    ws.close();
  });

  it('says why a loop did not start', async () => {
    const made = h.store.create({ name: 'a', cwd: h.defaultCwd });
    const { ws, messages } = connectControl(h);
    await opened(ws);
    ws.send(JSON.stringify({ type: 'startLoop', id: made.id, name: 'Ship' }));
    await waitFor(() => messages.some((m) => m.type === 'sent'));
    expect(messages.find((m) => m.type === 'sent')).toEqual({ type: 'sent', id: made.id, ok: false, message: 'No loop is called "Ship".' });
    ws.close();
  });

  it('moves a run on when its turn ends, pasting a gate without sending it', async () => {
    h.loopsFile.push({ name: 'Gated', steps: [{ prompt: 'post it', gate: true }] });
    const made = h.store.create({ name: 'a', cwd: h.defaultCwd });
    const session = h.sessions.create({ id: made.id, command: '/bin/cat', args: [], cwd: h.defaultCwd });
    let seen = '';
    session.attach(
      (data) => (seen += data),
      () => {},
    );
    h.statuses[made.id] = 'idle';
    h.loops.start(made.id, 'Gated');
    h.loops.check();
    await waitFor(() => h.loops.get(made.id)?.state === 'gate');
    await waitFor(() => seen.includes('post it'));
    expect(seen).not.toContain('\r\n');
  });
});

describe('control channel: keep-alive', () => {
  it('takes a ping without complaint, and answers nothing', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { ws, messages } = connectControl(h);
    await opened(ws);
    await waitFor(() => messages.some((m) => m.type === 'state'));
    const before = messages.length;
    ws.send(JSON.stringify({ type: 'ping' }));
    // Answered after the ping, so the ping has been handled by the time it arrives.
    ws.send(JSON.stringify({ type: 'listPrompts' }));
    await waitFor(() => messages.some((m) => m.type === 'prompts'));
    expect(messages.slice(before).map((m) => m.type)).toEqual(['prompts']);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
    ws.close();
  });
});
