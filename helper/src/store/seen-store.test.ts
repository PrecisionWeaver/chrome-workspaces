import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SeenStore } from './seen-store';

const file = () => join(mkdtempSync(join(tmpdir(), 'cw-seen-')), 'seen.json');

describe('SeenStore', () => {
  it('gives back only the ids not seen before under a key, once each, and remembers them across a restart', () => {
    const path = file();
    const store = new SeenStore(path);
    expect(store.mark('teams', ['a', 'b', 'a'])).toEqual(['a', 'b']);
    expect(store.mark('teams', ['b', 'c'])).toEqual(['c']);
    expect(store.mark('other', ['a'])).toEqual(['a']);
    expect(new SeenStore(path).mark('teams', ['a', 'b', 'c', 'd'])).toEqual(['d']);
  });

  it('knows a key once it has been marked, even with nothing in it, and across a restart', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'cw-seen-')), 'seen.json');
    const store = new SeenStore(file);
    expect(store.has('on.new-pr.abc')).toBe(false);
    // A first look that finds nothing still starts the key, so what comes later counts as new.
    expect(store.mark('on.new-pr.abc', [])).toEqual([]);
    expect(store.has('on.new-pr.abc')).toBe(true);
    expect(new SeenStore(file).has('on.new-pr.abc')).toBe(true);
  });

  it('forgets one key, kept across a restart, so its posts count as new again', () => {
    const path = file();
    const store = new SeenStore(path);
    store.mark('teams', ['a']);
    store.mark('other', ['a']);
    expect(store.forget('teams')).toBe(true);
    expect(store.forget('teams')).toBe(false);
    const again = new SeenStore(path);
    expect(again.mark('teams', ['a'])).toEqual(['a']);
    expect(again.mark('other', ['a'])).toEqual([]);
  });

  it('starts empty from a file it cannot read, and says so', () => {
    const path = file();
    writeFileSync(path, '{ nope');
    const logs: string[] = [];
    expect(new SeenStore(path, (line) => logs.push(line)).mark('teams', ['a'])).toEqual(['a']);
    expect(logs[0]).toContain('could not read');
  });
});
