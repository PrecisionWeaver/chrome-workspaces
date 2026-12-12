import { describe, expect, it } from 'vitest';
import { type DiffRow, parseDiff } from './diff-lines';

const row = (kind: DiffRow['kind'], text: string, number: number | null = null): DiffRow => ({ kind, text, number });

describe('parseDiff', () => {
  it('drops the file header, numbers context and added lines in the new file and removed lines in the old', () => {
    const diff = [
      'diff --git a/src/app.ts b/src/app.ts',
      'index 1a2b3c4..5d6e7f8 100644',
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -10,4 +10,5 @@ function main() {',
      ' const a = 1;',
      '-const b = 2;',
      '-const c = 3;',
      '+const b = 20;',
      '+const c = 30;',
      '+const d = 40;',
      ' return a;',
      '',
    ].join('\n');
    expect(parseDiff(diff)).toEqual([
      row('hunk', '@@ -10,4 +10,5 @@ function main() {'),
      row('ctx', 'const a = 1;', 10),
      row('del', 'const b = 2;', 11),
      row('del', 'const c = 3;', 12),
      row('add', 'const b = 20;', 11),
      row('add', 'const c = 30;', 12),
      row('add', 'const d = 40;', 13),
      row('ctx', 'return a;', 14),
    ]);
  });

  it('restarts the count at every hunk', () => {
    const diff = ['@@ -1,2 +1,2 @@', ' a', '-b', '+B', '@@ -40,2 +40,3 @@', ' x', '+y', ' z'].join('\n');
    expect(parseDiff(diff).map((r) => [r.kind, r.number])).toEqual([
      ['hunk', null],
      ['ctx', 1],
      ['del', 2],
      ['add', 2],
      ['hunk', null],
      ['ctx', 40],
      ['add', 41],
      ['ctx', 42],
    ]);
  });

  it('keeps a new file’s mode line as meta and numbers its lines from one', () => {
    const diff = [
      'diff --git a/notes.md b/notes.md',
      'new file mode 100644',
      'index 0000000..e69de29',
      '--- /dev/null',
      '+++ b/notes.md',
      '@@ -0,0 +1,2 @@',
      '+# Notes',
      '+',
      '',
    ].join('\n');
    expect(parseDiff(diff)).toEqual([row('meta', 'new file mode 100644'), row('hunk', '@@ -0,0 +1,2 @@'), row('add', '# Notes', 1), row('add', '', 2)]);
  });

  it('keeps a rename with no hunks, a missing newline note and a binary notice as meta rows', () => {
    const rename = ['diff --git a/old.ts b/new.ts', 'similarity index 100%', 'rename from old.ts', 'rename to new.ts'].join('\n');
    expect(parseDiff(rename)).toEqual([row('meta', 'similarity index 100%'), row('meta', 'rename from old.ts'), row('meta', 'rename to new.ts')]);
    const noNewline = ['@@ -1 +1 @@', '-a', '\\ No newline at end of file', '+a', '\\ No newline at end of file'].join('\n');
    expect(parseDiff(noNewline)).toEqual([
      row('hunk', '@@ -1 +1 @@'),
      row('del', 'a', 1),
      row('meta', '\\ No newline at end of file'),
      row('add', 'a', 1),
      row('meta', '\\ No newline at end of file'),
    ]);
    expect(parseDiff('Binary files a/x.png and b/x.png differ\n')).toEqual([row('meta', 'Binary files a/x.png and b/x.png differ')]);
  });

  it('tells a removed line that starts with dashes from the header, inside a hunk', () => {
    expect(parseDiff(['@@ -1 +1 @@', '--- not a header', '+++ nor this'].join('\n'))).toEqual([
      row('hunk', '@@ -1 +1 @@'),
      row('del', '-- not a header', 1),
      row('add', '++ nor this', 1),
    ]);
  });

  it('shows lines outside any hunk without a number rather than losing them', () => {
    expect(parseDiff('+added')).toEqual([row('add', 'added')]);
  });

  it('gives nothing for an empty diff', () => {
    expect(parseDiff('')).toEqual([]);
    expect(parseDiff('\n')).toEqual([]);
  });
});
