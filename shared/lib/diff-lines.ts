export type DiffRowKind = 'ctx' | 'add' | 'del' | 'hunk' | 'meta';

export interface DiffRow {
  kind: DiffRowKind;
  /** The line without its `+`, `-` or space marker; a hunk or meta row keeps its whole text. */
  text: string;
  /** The line's number in the new file, or in the old file for a removed line; null for hunk and meta rows. */
  number: number | null;
}

// The file header: the bar already names the file, so these say nothing.
const DROPPED = /^(diff --git |index |--- |\+\+\+ )/;
const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/**
 * Turns a unified diff into rows for the diff view, numbered as Claude Code numbers them: each hunk header starts the
 * count, context and added lines carry the new file's number and removed lines the old file's. Lines before the first
 * hunk that are not the file header (`new file mode`, `rename from`, `Binary files`) stay as meta rows.
 */
export function parseDiff(text: string): DiffRow[] {
  const lines = text.split('\n');
  // The newline git ends its output with is not an empty line.
  if (lines.at(-1) === '') lines.pop();
  const rows: DiffRow[] = [];
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  for (const line of lines) {
    const hunk = HUNK.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      inHunk = true;
      rows.push({ kind: 'hunk', text: line, number: null });
      continue;
    }
    if (line.startsWith('diff --git ')) inHunk = false;
    if (!inHunk && (DROPPED.test(line) || line === '')) continue;
    if (line.startsWith('\\')) {
      rows.push({ kind: 'meta', text: line, number: null });
    } else if (line.startsWith('+')) {
      rows.push({ kind: 'add', text: line.slice(1), number: inHunk ? newLine++ : null });
    } else if (line.startsWith('-')) {
      rows.push({ kind: 'del', text: line.slice(1), number: inHunk ? oldLine++ : null });
    } else if (inHunk && (line.startsWith(' ') || line === '')) {
      oldLine++;
      rows.push({ kind: 'ctx', text: line.slice(1), number: newLine++ });
    } else {
      rows.push({ kind: 'meta', text: line, number: null });
    }
  }
  return rows;
}

/** A run of the new file's lines that a diff leaves out, `from` to `to` inclusive, shown before row `before` (the end, past the last row). */
export interface DiffGap {
  from: number;
  to: number;
  before: number;
}

const NEW_RANGE = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

/**
 * The lines of the new file, `total` long, that a diff's hunks leave out: before the first, between each two and after
 * the last. A hunk that only removes lines (`+N,0`) sits after line N, so N is left out before it.
 */
export function diffGaps(rows: readonly DiffRow[], total: number): DiffGap[] {
  const gaps: DiffGap[] = [];
  let shown = 0;
  let seen = false;
  rows.forEach((row, index) => {
    const range = row.kind === 'hunk' ? NEW_RANGE.exec(row.text) : null;
    if (!range) return;
    seen = true;
    const start = Number(range[1]);
    const count = range[2] === undefined ? 1 : Number(range[2]);
    const first = count === 0 ? start + 1 : start;
    if (first - 1 > shown) gaps.push({ from: shown + 1, to: first - 1, before: index });
    shown = first + count - 1;
  });
  if (seen && total > shown) gaps.push({ from: shown + 1, to: total, before: rows.length });
  return gaps;
}
