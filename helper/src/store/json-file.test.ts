import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadJson, setDamagedAside, trySaveJson } from './json-file';

let dir: string;
let file: string;
let log: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cw-json-file-'));
  file = join(dir, 'a.json');
  log = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const load = () =>
  loadJson(
    file,
    0,
    (raw) => (raw as { n: number }).n,
    (line) => log.push(line),
  );

describe('a JSON file', () => {
  it('reads back what was saved, and is empty without a word when there is none', () => {
    expect(load()).toBe(0);
    trySaveJson(file, '{"n":2}', (line) => log.push(line));
    expect(load()).toBe(2);
    expect(log).toEqual([]);
  });

  it('logs one that cannot be read or saved, and carries on', () => {
    writeFileSync(file, '{ not json');
    expect(load()).toBe(0);
    trySaveJson(join(file, 'under-a-file.json'), '1', (line) => log.push(line));
    expect(log).toEqual([expect.stringContaining(`could not read ${file}`), expect.stringContaining('could not save')]);
  });

  it('sets a damaged file aside', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    writeFileSync(file, '{ not json');
    setDamagedAside(file, 'usage', new Error('bad'));
    expect(readFileSync(`${file}.damaged`, 'utf8')).toBe('{ not json');
    expect(error).toHaveBeenCalledWith(expect.stringContaining(`usage: ${file} is damaged (bad)`));
    expect(() => setDamagedAside(file, 'usage', new Error('gone'))).not.toThrow();
  });
});
