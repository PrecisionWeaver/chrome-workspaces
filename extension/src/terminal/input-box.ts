import type { Terminal } from '@xterm/xterm';
import { RESTORED_NOTE } from '../../../shared/sessions/screen';

const RULE = /^─{8}/;
/** Claude draws its screen in steps, so it is read once it has been still for this long. */
const SETTLE_MS = 150;
/** The most rows under claude's input box that are taken for its foot: a status line of a few lines and the mode under it. */
const MAX_FOOT_ROWS = 6;

/**
 * How many rows sit under the rule that closes claude's input box, in the rows on screen from top to bottom. Null when
 * there is none near the bottom: a dialog or a menu is open, or something other than claude is running.
 */
export function footRows(rows: readonly string[]): number | null {
  for (let under = 1; under <= MAX_FOOT_ROWS; under++) {
    const row = rows[rows.length - 1 - under];
    if (row !== undefined && /^─{8}/.test(row)) return under;
  }
  return null;
}

/**
 * What is typed in claude's input box, without its spaces, since a long line wraps: empty when there is only claude's
 * hint, which it draws dim. Null when there is no box: behind a dialog or a menu, in a shell, or on a screen left from
 * before the helper restarted. Read from the foot of the terminal, wherever it is scrolled to.
 */
export function readInputBox(term: Pick<Terminal, 'rows' | 'buffer'>): string | null {
  const { active } = term.buffer;
  const lines = Array.from({ length: term.rows }, (_, y) => active.getLine(active.baseY + y));
  const rows = lines.map((line) => line?.translateToString(true) ?? '');
  const under = footRows(rows);
  if (under === null) return null;
  const bottom = rows.length - 1 - under;
  if (rows.slice(bottom).some((row) => row.startsWith(RESTORED_NOTE))) return null;
  let top = bottom - 1;
  while (top >= 0 && !RULE.test(rows[top])) top--;
  // With no upper rule, a draft taller than the screen has pushed it off; what can be seen of it is still a draft.
  // `!` in place of the prompt is claude's shell mode, and is kept, so the box does not read as empty.
  const prompt = top < 0 || /^[❯>](\s|$)/.test(rows[top + 1]);
  if (!prompt && !rows[top + 1].startsWith('!')) return null;
  let text = top < 0 ? '…' : '';
  for (let y = top + 1; y < bottom; y++) {
    const line = lines[y];
    for (let x = prompt && top >= 0 && y === top + 1 ? 1 : 0; line && x < line.length; x++) {
      const cell = line.getCell(x);
      if (cell && !cell.isDim()) text += cell.getChars().trim();
    }
  }
  return text;
}

/** Says whether claude's input box is on screen, whenever that changes. */
export function followInputBox(term: Terminal, onChange: (present: boolean) => void): void {
  let last: boolean | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  term.onRender(() => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const present = readInputBox(term) !== null;
      if (present === last) return;
      last = present;
      onChange(present);
    }, SETTLE_MS);
  });
}
