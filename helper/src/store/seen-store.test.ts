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

  it('starts empty from a file it cannot read, and says so', () => {
    const path = file();
    writeFileSync(path, '{ nope');
    const logs: string[] = [];
    expect(new SeenStore(path, (line) => logs.push(line)).mark('teams', ['a'])).toEqual(['a']);
    expect(logs[0]).toContain('could not read');
  });
});
