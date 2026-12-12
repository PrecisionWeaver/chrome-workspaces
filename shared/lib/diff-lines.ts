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
