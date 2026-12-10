import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readLoopsFile } from './loops-file';

describe('readLoopsFile', () => {
  it('reads a JSON list of loops and keeps only well-formed ones', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'cw-loops-')), 'loops.json');
    writeFileSync(file, JSON.stringify([{ name: 'Review PR', steps: ['/code-review PR-URL', { prompt: 'post it', gate: true }] }, { nope: true }]));
    expect(readLoopsFile(file)).toEqual([
      {
        name: 'Review PR',
        steps: [
          { prompt: '/code-review PR-URL', gate: false },
          { prompt: 'post it', gate: true },
        ],
      },
    ]);
  });

  it('is empty for no file, and says what is wrong with one it cannot read', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cw-loops-'));
    expect(readLoopsFile(join(dir, 'missing.json'))).toEqual([]);
    writeFileSync(join(dir, 'bad.json'), '{"not": "a list"}');
    expect(() => readLoopsFile(join(dir, 'bad.json'))).toThrow('a list');
    writeFileSync(join(dir, 'broken.json'), '[');
    expect(() => readLoopsFile(join(dir, 'broken.json'))).toThrow('broken.json');
  });
});
