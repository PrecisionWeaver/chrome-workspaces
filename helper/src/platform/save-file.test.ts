import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveFile, saveUserFile } from './save-file';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cw-save-file-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const mode = (path: string) => statSync(path).mode & 0o777;

describe('saveFile', () => {
  it('makes the folder and keeps the file private, whatever it was before', () => {
    const file = join(dir, 'new', 'a.json');
    saveFile(file, 'one');
    expect([mode(join(dir, 'new')), mode(file)]).toEqual([0o700, 0o600]);
    chmodSync(file, 0o644);
    saveFile(file, 'two');
    expect(readFileSync(file, 'utf8')).toBe('two');
    expect(mode(file)).toBe(0o600);
    expect(readdirSync(join(dir, 'new'))).toEqual(['a.json']);
  });

  it('leaves nothing behind when it cannot save', () => {
    // A folder with something in it cannot be renamed over.
    const file = join(dir, 'a.json');
    mkdirSync(join(file, 'inside'), { recursive: true });
    expect(() => saveFile(file, 'one')).toThrow();
    expect(readdirSync(dir)).toEqual(['a.json']);
  });
});

describe('saveUserFile', () => {
  it("keeps the file's permissions, and starts a new one private", () => {
    const file = join(dir, 'config.json');
    saveUserFile(file, 'one');
    expect(mode(file)).toBe(0o600);
    chmodSync(file, 0o664);
    saveUserFile(file, 'two');
    expect(readFileSync(file, 'utf8')).toBe('two');
    expect(mode(file)).toBe(0o664);
  });

  it('writes a linked file where it is kept, leaving the link', () => {
    const kept = join(dir, 'dotfiles.json');
    const link = join(dir, 'config.json');
    writeFileSync(kept, 'one');
    symlinkSync(kept, link);
    saveUserFile(link, 'two');
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(kept, 'utf8')).toBe('two');
    expect(existsSync(`${kept}.${process.pid}.tmp`)).toBe(false);
  });
});
