import type { DiffRow } from './diff-lines';

/** A line of a file, by its number in the file. */
export interface CodeLine {
  number: number;
  text: string;
}

const MARK = { ctx: ' ', add: '+', del: '-' } as const;

function excerpt(head: string, first: number, last: number, lines: readonly string[]): string {
  return `${head}:${first === last ? first : `${first}-${last}`}\n${lines.map((line) => `${line}\n`).join('')}`;
}

/**
 * Lines of a file as they are pasted into claude's prompt: `path:start-end` (or `path:line`), then the lines, ending
 * with a newline so the question goes on a line of its own. Null for no lines.
 */
export function fileExcerpt(path: string, lines: readonly CodeLine[]): string | null {
  const first = lines[0];
  const last = lines.at(-1);
  if (!first || !last) return null;
  return excerpt(
    path,
    first.number,
    last.number,
    lines.map((line) => line.text),
  );
}

/**
 * Rows of a diff as they are pasted into claude's prompt, each with its `+`, `-` or space so claude sees what changed.
 * They are numbered by the new file; rows that are all removed lines have no place there, so they are numbered by the
 * old one and the path says `(removed)`. Hunk headers and meta rows are left out; null when nothing is left.
 */
export function diffExcerpt(path: string, rows: readonly DiffRow[]): string | null {
  const code = rows.filter((row): row is DiffRow & { kind: keyof typeof MARK; number: number } => row.kind in MARK && row.number !== null);
  if (code.length === 0) return null;
  const newSide = code.filter((row) => row.kind !== 'del');
  const numbered = newSide.length ? newSide : code;
  const head = newSide.length ? path : `${path} (removed)`;
  return excerpt(
    head,
    numbered[0].number,
    numbered[numbered.length - 1].number,
    code.map((row) => `${MARK[row.kind]}${row.text}`),
  );
}

/**
 * The lines, counted from 0, that a selection touches, from the text before it and the text it holds. A selection that
 * ends just after a newline (a triple click) does not reach the line after it. Null for an empty selection.
 */
export function spannedLines(before: string, selected: string): { first: number; last: number } | null {
  if (selected === '') return null;
  const count = (text: string) => text.split('\n').length - 1;
  const first = count(before);
  return { first, last: first + count(selected.endsWith('\n') ? selected.slice(0, -1) : selected) };
}
