import type { Terminal } from '@xterm/xterm';

/** The most rows under claude's input box that are taken for its foot: a status line of a few lines and the mode under it. */
const MAX_FOOT_ROWS = 6;
/** Claude draws its screen in steps, so it is read once it has been still for this long. */
const SETTLE_MS = 150;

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
 * Keeps `--foot-h` on the page at the height of the terminal's foot, from the middle of the rule under claude's input box
 * to the bottom of the panel, so the figures at the foot of the list are as tall and their top line meets the rule.
 * While there is no such rule to be seen the last height stays.
 */
export function followFootHeight(term: Terminal): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const measure = (): void => {
    const screen = term.element?.querySelector('.xterm-screen')?.getBoundingClientRect();
    // Hidden behind a view, it has no size.
    if (!screen?.height) return;
    const { active } = term.buffer;
    // Scrolled back, what is on screen is not the foot.
    if (active.viewportY !== active.baseY) return;
    const rows = Array.from({ length: term.rows }, (_, i) => active.getLine(active.viewportY + i)?.translateToString(true) ?? '');
    const under = footRows(rows);
    if (under === null) return;
    const top = screen.bottom - (under + 0.5) * (screen.height / term.rows);
    document.body.style.setProperty('--foot-h', `${Math.round(window.innerHeight - top)}px`);
  };
  term.onRender(() => {
    clearTimeout(timer);
    timer = setTimeout(measure, SETTLE_MS);
  });
}
