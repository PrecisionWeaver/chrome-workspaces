import { describe, expect, it } from 'vitest';
import { diffExcerpt, fileExcerpt, spannedLines } from './code-excerpt';
import type { DiffRow } from './diff-lines';

const row = (kind: DiffRow['kind'], text: string, number: number | null = null): DiffRow => ({ kind, text, number });

describe('fileExcerpt', () => {
  it('heads the lines with the path and their range, and ends with a newline', () => {
    expect(
      fileExcerpt('src/app.ts', [
        { number: 12, text: 'const a = 1;' },
        { number: 13, text: '' },
        { number: 14, text: '  return a;' },
      ]),
    ).toBe('src/app.ts:12-14\nconst a = 1;\n\n  return a;\n');
  });

  it('names a single line by its number alone', () => {
    expect(fileExcerpt('README.md', [{ number: 3, text: '# acme/app' }])).toBe('README.md:3\n# acme/app\n');
  });

  it('has nothing to say about no lines', () => {
    expect(fileExcerpt('src/app.ts', [])).toBeNull();
  });
});

describe('diffExcerpt', () => {
  it('numbers a change by the new file and keeps each line’s marker', () => {
    const rows = [row('ctx', 'const a = 1;', 10), row('del', 'const b = 2;', 11), row('add', 'const b = 20;', 11), row('add', 'const c = 30;', 12)];
    expect(diffExcerpt('src/app.ts', rows)).toBe('src/app.ts:10-12\n const a = 1;\n-const b = 2;\n+const b = 20;\n+const c = 30;\n');
  });

  it('numbers removed lines alone by the old file, and says they were removed', () => {
    expect(diffExcerpt('src/app.ts', [row('del', 'const b = 2;', 11), row('del', 'const c = 3;', 12)])).toBe(
      'src/app.ts (removed):11-12\n-const b = 2;\n-const c = 3;\n',
    );
    expect(diffExcerpt('src/app.ts', [row('del', 'const b = 2;', 11)])).toBe('src/app.ts (removed):11\n-const b = 2;\n');
  });

  it('names one new-side line by its number, even beside removed ones', () => {
    expect(diffExcerpt('src/app.ts', [row('del', 'old', 7), row('add', 'new', 7)])).toBe('src/app.ts:7\n-old\n+new\n');
  });

  it('leaves out hunk headers and meta rows, and has nothing to say without code lines', () => {
    expect(diffExcerpt('src/app.ts', [row('hunk', '@@ -1,2 +1,2 @@'), row('ctx', 'x', 1), row('meta', '\\ No newline at end of file')])).toBe(
      'src/app.ts:1\n x\n',
    );
    expect(diffExcerpt('src/app.ts', [row('hunk', '@@ -1,2 +1,2 @@')])).toBeNull();
    expect(diffExcerpt('src/app.ts', [])).toBeNull();
  });
});

describe('spannedLines', () => {
  it('finds the lines, counted from 0, that a selection touches from the text before it and the text it holds', () => {
    expect(spannedLines('', 'abc')).toEqual({ first: 0, last: 0 });
    expect(spannedLines('line 1\nli', 'ne 2\nline 3\nl')).toEqual({ first: 1, last: 3 });
  });

  it('does not count the line a selection ends at the very start of', () => {
    // A triple click takes the line and its newline.
    expect(spannedLines('line 1\n', 'line 2\n')).toEqual({ first: 1, last: 1 });
    expect(spannedLines('line 1\n', '\n')).toEqual({ first: 1, last: 1 });
  });

  it('is nothing for an empty selection', () => {
    expect(spannedLines('line 1\n', '')).toBeNull();
  });
});
