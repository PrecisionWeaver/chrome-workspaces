import { describe, expect, it } from 'vitest';
import { findWorkspace, parseCommand, usage } from './cw-args';

const ws = (id: string, name: string, ticket: string | null = null) => ({ id, name, ticket });

describe('parseCommand', () => {
  it('reads each command with its options', () => {
    expect(parseCommand(['list'])).toEqual({ command: 'list' });
    expect(parseCommand(['new', 'PROJ-1'])).toEqual({ command: 'new', body: { name: 'PROJ-1' } });
    expect(parseCommand(['new', 'PROJ-1', '--cwd', '/Users/me/app', '--worktree', 'PROJ-1', '--prompt', 'go', '--url', 'https://a.example/x'])).toEqual({
      command: 'new',
      body: { name: 'PROJ-1', cwd: '/Users/me/app', worktree: 'PROJ-1', prompt: 'go', url: 'https://a.example/x' },
    });
    expect(parseCommand(['new', '--pr', 'https://github.com/acme/app/pull/3'])).toEqual({ command: 'new', body: { pr: 'https://github.com/acme/app/pull/3' } });
    expect(parseCommand(['focus', 'PROJ-1'])).toEqual({ command: 'focus', ref: 'PROJ-1' });
    expect(parseCommand(['send', 'PROJ-1', 'look', 'at', 'this'])).toEqual({ command: 'send', ref: 'PROJ-1', text: 'look at this', submit: false });
    expect(parseCommand(['send', 'PROJ-1', '--submit', 'run', 'it'])).toEqual({ command: 'send', ref: 'PROJ-1', text: 'run it', submit: true });
    expect(parseCommand(['send', 'PROJ-1', '--submit'])).toEqual({ error: 'send needs text after the workspace.' });
    expect(parseCommand(['conductor'])).toEqual({ command: 'conductor' });
    expect(parseCommand(['rm', 'ws-0123abcd'])).toEqual({ command: 'rm', ref: 'ws-0123abcd' });
  });

  it('reads the loop commands', () => {
    expect(parseCommand(['loops'])).toEqual({ command: 'loops' });
    expect(parseCommand(['loop', 'PROJ-1', 'Review', 'PR'])).toEqual({ command: 'loop', ref: 'PROJ-1', action: 'start', name: 'Review PR' });
    expect(parseCommand(['loop', 'PROJ-1', '--stop'])).toEqual({ command: 'loop', ref: 'PROJ-1', action: 'stop' });
    expect(parseCommand(['loop', 'PROJ-1', '--resume'])).toEqual({ command: 'loop', ref: 'PROJ-1', action: 'resume' });
    expect(parseCommand(['loop', 'PROJ-1', '--approve'])).toEqual({ command: 'loop', ref: 'PROJ-1', action: 'approve' });
    expect(parseCommand(['new', 'PROJ-1', '--loop', 'Review PR'])).toEqual({ command: 'new', body: { name: 'PROJ-1', loop: 'Review PR' } });
    expect(parseCommand(['loop'])).toEqual({ error: 'loop needs a workspace: its id, name or ticket.' });
    expect(parseCommand(['trigger', 'Morning', 'triage'])).toEqual({ command: 'trigger', name: 'Morning triage', pr: null });
    expect(parseCommand(['trigger', 'PR', 'review', '--pr', 'https://github.com/a/b/pull/1'])).toEqual({
      command: 'trigger',
      name: 'PR review',
      pr: 'https://github.com/a/b/pull/1',
    });
    expect(parseCommand(['trigger', 'PR', 'review', '--pr'])).toEqual({ error: '--pr needs one pull request link, and nothing after it.' });
    expect(parseCommand(['trigger', 'PR', 'review', '--pr', 'https://github.com/a/b/pull/1', '--prompt', 'x'])).toEqual({
      error: '--pr needs one pull request link, and nothing after it.',
    });
    expect(parseCommand(['trigger', '--pr', 'https://github.com/a/b/pull/1'])).toEqual({ error: 'trigger needs the name of a loop.' });
    expect(parseCommand(['trigger'])).toEqual({ error: 'trigger needs the name of a loop.' });
    // A trigger typed in a workspace's terminal nests what it makes, unless it is to stand on its own.
    expect(parseCommand(['trigger', '--standalone', 'PR', 'review', '--pr', 'https://github.com/a/b/pull/1'])).toEqual({
      command: 'trigger',
      name: 'PR review',
      pr: 'https://github.com/a/b/pull/1',
      standalone: true,
    });
    expect(parseCommand(['trigger', 'Morning', 'triage', '--standalone'])).toEqual({ command: 'trigger', name: 'Morning triage', pr: null, standalone: true });
    expect(parseCommand(['seen', 'teams', 'a', 'b'])).toEqual({ command: 'seen', key: 'teams', ids: ['a', 'b'] });
    expect(parseCommand(['seen', 'teams'])).toEqual({ error: 'seen needs a key and at least one id.' });
    expect(parseCommand(['loop', 'PROJ-1'])).toEqual({ error: 'loop needs the name of a loop after the workspace, or --stop, --resume or --approve.' });
    expect(parseCommand(['loop', 'PROJ-1', '--pause'])).toEqual({
      error: 'loop needs the name of a loop after the workspace, or --stop, --resume or --approve.',
    });
  });

  it('reads screen and key', () => {
    expect(parseCommand(['screen', 'PROJ-1'])).toEqual({ command: 'screen', ref: 'PROJ-1', lines: null });
    expect(parseCommand(['screen', 'PROJ-1', '--lines', '80'])).toEqual({ command: 'screen', ref: 'PROJ-1', lines: 80 });
    expect(parseCommand(['screen', 'PROJ-1', '--lines', 'many'])).toEqual({ error: 'screen takes only --lines and a whole number.' });
    expect(parseCommand(['screen'])).toEqual({ error: 'screen needs a workspace: its id, name or ticket.' });
    expect(parseCommand(['key', 'PROJ-1', 'down', 'enter'])).toEqual({ command: 'key', ref: 'PROJ-1', keys: ['down', 'enter'] });
    expect(parseCommand(['key'])).toEqual({ error: 'key needs a workspace: its id, name or ticket.' });
    expect(parseCommand(['key', 'PROJ-1'])).toMatchObject({
      error: expect.stringContaining('key needs a key to press. Keys: 1, 2, 3, 4, 5, 6, 7, 8, 9, enter, esc'),
    });
    expect(parseCommand(['key', 'PROJ-1', 'rm -rf'])).toMatchObject({ error: expect.stringContaining('Unknown key "rm -rf".') });
  });

  it('reads status, wait, archived and restore', () => {
    expect(parseCommand(['status', 'PROJ-1'])).toEqual({ command: 'status', ref: 'PROJ-1' });
    expect(parseCommand(['archived'])).toEqual({ command: 'archived' });
    expect(parseCommand(['restore', 'PROJ-1'])).toEqual({ command: 'restore', ref: 'PROJ-1' });
    expect(parseCommand(['wait', 'PROJ-1'])).toEqual({ command: 'wait', ref: 'PROJ-1', timeoutSeconds: 600 });
    expect(parseCommand(['wait', 'PROJ-1', '--timeout', '30'])).toEqual({ command: 'wait', ref: 'PROJ-1', timeoutSeconds: 30 });
  });

  it('says what is wrong with a wait it cannot read', () => {
    expect(parseCommand(['wait'])).toEqual({ error: 'wait needs a workspace: its id, name or ticket.' });
    expect(parseCommand(['wait', '--timeout', '30'])).toEqual({ error: 'wait needs a workspace: its id, name or ticket.' });
    expect(parseCommand(['wait', 'PROJ-1', '--forever'])).toEqual({ error: 'Unknown option "--forever".' });
    expect(parseCommand(['wait', 'PROJ-1', 'PROJ-2'])).toEqual({ error: 'Unexpected argument "PROJ-2".' });
    expect(parseCommand(['wait', 'PROJ-1', '--timeout'])).toEqual({ error: '--timeout needs a number of seconds.' });
    expect(parseCommand(['wait', 'PROJ-1', '--timeout', 'soon'])).toEqual({ error: '--timeout needs a number of seconds.' });
    expect(parseCommand(['wait', 'PROJ-1', '--timeout', '-1'])).toEqual({ error: '--timeout needs a number of seconds.' });
    expect(parseCommand(['wait', 'PROJ-1', '--timeout', '30', 'more'])).toEqual({ error: 'Unexpected argument "more".' });
    expect(parseCommand(['restore'])).toEqual({ error: 'restore needs a workspace: its id, name or ticket.' });
  });

  it('reads a request for help as help, not as an unknown command', () => {
    expect(parseCommand(['help'])).toEqual({ command: 'help' });
    expect(parseCommand(['--help'])).toEqual({ command: 'help' });
    expect(parseCommand(['-h'])).toEqual({ command: 'help' });
  });

  it('says what is wrong with a command it cannot read', () => {
    expect(parseCommand([])).toEqual({ error: usage });
    expect(parseCommand(['dance'])).toEqual({ error: `Unknown command "dance".\n${usage}` });
    expect(parseCommand(['new'])).toEqual({ error: 'new needs a name, or --pr.' });
    expect(parseCommand(['new', 'x', '--cwd'])).toEqual({ error: '--cwd needs a value.' });
    expect(parseCommand(['new', 'x', '--bogus', 'y'])).toEqual({ error: 'Unknown option "--bogus".' });
    expect(parseCommand(['focus'])).toEqual({ error: 'focus needs a workspace: its id, name or ticket.' });
    expect(parseCommand(['send', 'PROJ-1'])).toEqual({ error: 'send needs text after the workspace.' });
  });
});

describe('findWorkspace', () => {
  const list = [ws('ws-0123abcd', 'Email table', 'PROJ-1'), ws('ws-0123abce', 'proj-2', 'PROJ-2'), ws('ws-0123abcf', 'Other')];
  it('matches an id, then a ticket, then a name, ignoring case', () => {
    expect(findWorkspace(list, 'ws-0123abcf')?.name).toBe('Other');
    expect(findWorkspace(list, 'proj-1')?.name).toBe('Email table');
    expect(findWorkspace(list, 'email table')?.name).toBe('Email table');
    expect(findWorkspace(list, 'PROJ-2')?.id).toBe('ws-0123abce');
    expect(findWorkspace(list, 'nope')).toBeUndefined();
  });
});
