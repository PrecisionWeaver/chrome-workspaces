import type { Terminal } from '@xterm/xterm';
import { footRows } from './foot-height';

/** Claude's input box as the screen shows it: `absent` behind a dialog or with no claude, `empty` (its dim hint is not text), or holding `text`. */
export type InputBox = 'absent' | 'empty' | 'text';

const RULE = /^─{8}/;
/** Claude draws its screen in steps, so it is read once it has been still for this long. */
const SETTLE_MS = 150;

/** Null when the terminal is scrolled back, since what is on screen is then not the foot. */
export function readInputBox(term: Pick<Terminal, 'rows' | 'buffer'>): InputBox | null {
  const { active } = term.buffer;
  if (active.viewportY !== active.baseY) return null;
  const lines = Array.from({ length: term.rows }, (_, y) => active.getLine(active.viewportY + y));
  const rows = lines.map((line) => line?.translateToString(true) ?? '');
  const under = footRows(rows);
  if (under === null) return 'absent';
  const bottom = rows.length - 1 - under;
  let top = bottom - 1;
  while (top >= 0 && !RULE.test(rows[top])) top--;
  // A draft taller than the screen has pushed the upper rule off it.
  if (top < 0) return 'text';
  const first = rows[top + 1];
  // `!` is claude's shell mode: a reply sent there would run as a command.
  if (first.startsWith('!')) return 'text';
  if (!/^[❯>](\s|$)/.test(first)) return 'absent';
  for (let y = top + 1; y < bottom; y++) {
    const line = lines[y];
    for (let x = y === top + 1 ? 1 : 0; line && x < line.length; x++) {
      const cell = line.getCell(x);
      if (cell?.getChars().trim() && !cell.isDim()) return 'text';
    }
  }
  return 'empty';
}

/** Calls `onChange` with the state of claude's input box whenever it changes; scrolled back, the last one stands. */
export function followInputBox(term: Terminal, onChange: (box: InputBox) => void): void {
  let last: InputBox | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  term.onRender(() => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const box = readInputBox(term);
      if (box === null || box === last) return;
      last = box;
      onChange(box);
    }, SETTLE_MS);
  });
}
