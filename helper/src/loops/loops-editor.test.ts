import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { describeTrigger, moveLoopEntry, readLoopsState, saveLoopEntry, writeWatcherSettings } from './loops-editor';

const dir = () => mkdtempSync(join(tmpdir(), 'cw-loops-editor-'));
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as unknown[];

describe('saving a loop from the Loops view', () => {
  it('adds the first loop, making the file', () => {
    const file = join(dir(), 'nested', 'loops.json');
    const { version } = readLoopsState(file);
    expect(version).toBe('none');
    expect(saveLoopEntry(file, null, { name: 'Ship', steps: ['ship it'] }, version)).toEqual({ ok: true, message: 'Saved "Ship".' });
    expect(read(file)).toEqual([{ name: 'Ship', steps: ['ship it'] }]);
  });

  it('changes and deletes one loop, keeping every other entry as written, unreadable ones too', () => {
    const file = join(dir(), 'loops.json');
    const odd = { name: 'Broken', steps: [] };
    writeFileSync(file, JSON.stringify([{ name: 'A', steps: ['a'] }, odd, { name: 'B', steps: ['b'], extra: 'kept' }]));
    const state = readLoopsState(file);
    expect(state).toMatchObject({ loops: [{ name: 'A' }, { name: 'B' }], skipped: 1 });
    expect(saveLoopEntry(file, 'a', { name: 'A2', steps: ['a', { prompt: 'post', gate: true }] }, state.version).ok).toBe(true);
    expect(read(file)).toEqual([{ name: 'A2', steps: ['a', { prompt: 'post', gate: true }] }, odd, { name: 'B', steps: ['b'], extra: 'kept' }]);
    expect(saveLoopEntry(file, 'B', null, readLoopsState(file).version)).toEqual({ ok: true, message: 'Deleted "B".' });
    expect(read(file)).toEqual([{ name: 'A2', steps: ['a', { prompt: 'post', gate: true }] }, odd]);
  });

  it('refuses when the file changed since it was read, and writes nothing', () => {
    const file = join(dir(), 'loops.json');
    writeFileSync(file, JSON.stringify([{ name: 'A', steps: ['a'] }]));
    const { version } = readLoopsState(file);
    writeFileSync(file, JSON.stringify([{ name: 'A', steps: ['a by hand'] }]));
    expect(saveLoopEntry(file, 'A', null, version)).toMatchObject({ ok: false, message: expect.stringContaining('changed since this was opened') });
    expect(read(file)).toEqual([{ name: 'A', steps: ['a by hand'] }]);
  });

  it.each<[string, string | null, unknown, string]>([
    ['an entry the helper cannot read', null, { name: 'X', steps: [] }, 'The helper could not read that loop.'],
    ['a name another loop has', null, { name: 'a', steps: ['x'] }, 'Another loop is already called "a".'],
    ['a loop no longer there', 'Gone', null, '"Gone" is no longer in the loops file.'],
  ])('refuses %s', (_, previous, entry, message) => {
    const file = join(dir(), 'loops.json');
    writeFileSync(file, JSON.stringify([{ name: 'A', steps: ['a'] }]));
    expect(saveLoopEntry(file, previous, entry as never, readLoopsState(file).version)).toEqual({ ok: false, message });
  });

  it('leaves a file that is not a list of loops for the person to fix', () => {
    const file = join(dir(), 'loops.json');
    writeFileSync(file, '{ nope');
    expect(() => readLoopsState(file)).toThrow(/cannot read/);
    expect(saveLoopEntry(file, null, { name: 'A', steps: ['a'] }, 'x')).toMatchObject({ ok: false, message: expect.stringContaining('Fix it by hand first.') });
    expect(readFileSync(file, 'utf8')).toBe('{ nope');
  });
});

describe('moving a loop in the Loops view', () => {
  const names = (file: string) => read(file).map((entry) => (entry as { name: string }).name);

  it('puts a loop before another, or last, keeping unreadable entries where they were', () => {
    const file = join(dir(), 'loops.json');
    writeFileSync(
      file,
      JSON.stringify([
        { name: 'A', steps: ['a'] },
        { name: 'Broken', steps: [] },
        { name: 'B', steps: ['b'] },
        { name: 'C', steps: ['c'] },
      ]),
    );
    expect(moveLoopEntry(file, 'c', 'A', readLoopsState(file).version)).toEqual({ ok: true, message: 'Moved "C".' });
    expect(names(file)).toEqual(['C', 'A', 'Broken', 'B']);
    expect(moveLoopEntry(file, 'C', null, readLoopsState(file).version).ok).toBe(true);
    expect(names(file)).toEqual(['A', 'Broken', 'B', 'C']);
    expect(moveLoopEntry(file, 'A', 'C', readLoopsState(file).version).ok).toBe(true);
    expect(names(file)).toEqual(['Broken', 'B', 'A', 'C']);
  });

  it('refuses when the file changed since it was read, or a loop is gone, and writes nothing', () => {
    const file = join(dir(), 'loops.json');
    writeFileSync(
      file,
      JSON.stringify([
        { name: 'A', steps: ['a'] },
        { name: 'B', steps: ['b'] },
      ]),
    );
    const { version } = readLoopsState(file);
    expect(moveLoopEntry(file, 'B', 'A', 'old')).toMatchObject({ ok: false, message: expect.stringContaining('changed since this was opened') });
    expect(moveLoopEntry(file, 'Gone', 'A', version)).toEqual({ ok: false, message: '"Gone" is no longer in the loops file.' });
    expect(moveLoopEntry(file, 'B', 'Gone', version)).toEqual({ ok: false, message: '"Gone" is no longer in the loops file.' });
    expect(names(file)).toEqual(['A', 'B']);
  });
});

describe("writing a watcher's folder permissions", () => {
  it('adds exactly what it needs to what the settings already hold', () => {
    const folder = dir();
    mkdirSync(join(folder, '.claude'));
    writeFileSync(join(folder, '.claude', 'settings.json'), JSON.stringify({ model: 'haiku', permissions: { allow: ['Read(./x)'], deny: ['Bash(rm:*)'] } }));
    expect(writeWatcherSettings(folder, 'teams-watch', ['Deploy check'], ['Deploy check']).ok).toBe(true);
    expect(JSON.parse(readFileSync(join(folder, '.claude', 'settings.json'), 'utf8'))).toEqual({
      model: 'haiku',
      permissions: {
        allow: ['Read(./x)', 'mcp__claude_ai_Microsoft_365__chat_message_search', 'Bash(cw seen teams-watch:*)', 'Bash(cw trigger Deploy check)'],
        deny: ['Bash(rm:*)'],
      },
    });
    expect(writeWatcherSettings(folder, 'teams-watch', ['Deploy check'], ['Deploy check']).message).toContain('already allows');
  });

  it('allows a pull request loop only with a pull request link, and refuses one that does not exist', () => {
    const folder = dir();
    expect(writeWatcherSettings(folder, 'w', [], ['PR review'], ['PR review']).ok).toBe(true);
    expect(JSON.parse(readFileSync(join(folder, '.claude', 'settings.json'), 'utf8')).permissions.allow).toEqual([
      'mcp__claude_ai_Microsoft_365__chat_message_search',
      'Bash(cw seen w:*)',
      'Bash(cw trigger PR review --pr:*)',
    ]);
    expect(writeWatcherSettings(folder, 'w', [], ['PR review'], ['Nope']).message).toBe('Not a loop a watcher can start: Nope.');
  });

  it('makes the folder and its settings file when there are none', () => {
    const folder = join(dir(), 'watchers', 'teams');
    expect(writeWatcherSettings(folder, 'w', ['A'], ['A']).ok).toBe(true);
    expect(JSON.parse(readFileSync(join(folder, '.claude', 'settings.json'), 'utf8')).permissions.allow).toHaveLength(3);
  });

  it.each<[string, string, string, string[], string]>([
    ['a loop that does not exist', 'w', '', ['Nope'], 'Not a loop a watcher can start: Nope.'],
    ['a loop a rule cannot name', 'w', '', ['Odd (one)'], 'Not a loop a watcher can start: Odd (one).'],
    ['a bad key', 'no spaces', '', ['A'], 'That watcher key cannot be used.'],
  ])('refuses %s', (_, key, sub, loops, message) => {
    const folder = join(dir(), sub);
    expect(writeWatcherSettings(folder, key, loops, ['A', 'Odd (one)'])).toMatchObject({ ok: false, message: expect.stringContaining(message) });
  });

  it('refuses a folder that is a file', () => {
    const path = join(dir(), 'file');
    writeFileSync(path, '');
    expect(writeWatcherSettings(path, 'w', ['A'], ['A'])).toEqual({ ok: false, message: `${path} is a file, not a folder.` });
  });

  it('does not overwrite settings it cannot read', () => {
    const folder = dir();
    mkdirSync(join(folder, '.claude'));
    writeFileSync(join(folder, '.claude', 'settings.json'), '[1]');
    expect(writeWatcherSettings(folder, 'w', ['A'], ['A'])).toMatchObject({ ok: false, message: expect.stringContaining('Fix it by hand first.') });
    expect(readFileSync(join(folder, '.claude', 'settings.json'), 'utf8')).toBe('[1]');
  });
});

describe('what a start from the Loops view came to', () => {
  it('says so in a sentence', () => {
    expect(describeTrigger('Ship', { outcome: 'started', workspace: { id: 'ws-1', name: 'Ship 1/2 09:00' }, created: true })).toEqual({
      ok: true,
      message: 'Started "Ship" in a new workspace, Ship 1/2 09:00.',
    });
    expect(describeTrigger('Ship', { outcome: 'queued', position: 2 })).toEqual({ ok: true, message: '"Ship" waits for a free slot (2 in line).' });
    expect(describeTrigger('Ship', { outcome: 'skipped', reason: 'busy.' })).toEqual({ ok: false, message: 'Not started: busy.' });
  });
});
