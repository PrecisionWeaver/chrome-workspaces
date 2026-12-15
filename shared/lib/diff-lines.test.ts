import { describe, expect, it } from 'vitest';
import { type DiffRow, diffGaps, parseDiff } from './diff-lines';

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

describe('diffGaps', () => {
  const hunk = (text: string) => row('hunk', text);

  it('finds the lines a diff leaves out before, between and after its hunks, in the new file', () => {
    const rows = [
      hunk('@@ -10,3 +10,3 @@'),
      row('ctx', 'a', 10),
      row('add', 'b', 11),
      row('ctx', 'c', 12),
      hunk('@@ -40,2 +40,2 @@'),
      row('ctx', 'd', 40),
      row('ctx', 'e', 41),
    ];
    expect(diffGaps(rows, 50)).toEqual([
      { from: 1, to: 9, before: 0 },
      { from: 13, to: 39, before: 4 },
      { from: 42, to: 50, before: 7 },
    ]);
  });

  it('counts a hunk that only removes lines as sitting after its start line, and skips empty gaps', () => {
    const rows = [hunk('@@ -1,2 +1,2 @@'), row('ctx', 'a', 1), row('ctx', 'b', 2), hunk('@@ -5,1 +4,0 @@'), row('del', 'gone', 5)];
    expect(diffGaps(rows, 6)).toEqual([
      { from: 3, to: 4, before: 3 },
      { from: 5, to: 6, before: 5 },
    ]);
  });

  it('has nothing to show for a whole new file, or without hunks', () => {
    expect(diffGaps([hunk('@@ -0,0 +1,2 @@'), row('add', 'a', 1), row('add', 'b', 2)], 2)).toEqual([]);
    expect(diffGaps([row('meta', 'Binary files differ')], 10)).toEqual([]);
  });
});
