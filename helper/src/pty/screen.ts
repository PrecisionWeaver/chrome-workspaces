import headless from '@xterm/headless';
import { DEFAULT_SCREEN_LINES, MAX_SCREEN_LINES } from '../../../shared/sessions/screen';

/**
 * The last lines a terminal shows, as plain text, for a reader that cannot see it. The output is played into a
 * terminal of the same size, since a full-screen program redraws in place: with its colours and cursor moves only
 * stripped, a line drawn in pieces comes out with letters missing.
 */
export async function screenText(raw: string, size: { cols: number; rows: number }, lines = DEFAULT_SCREEN_LINES): Promise<string> {
  const terminal = new headless.Terminal({ cols: size.cols, rows: size.rows, scrollback: MAX_SCREEN_LINES, allowProposedApi: true });
  try {
    await new Promise<void>((done) => terminal.write(raw, done));
    const buffer = terminal.buffer.active;
    const text: string[] = [];
    for (let row = 0; row < buffer.length; row++) {
      const line = buffer.getLine(row)?.translateToString(true) ?? '';
      // One blank line is kept between blocks; a run of them says nothing more.
      if (line.trim() !== '' || (text.length > 0 && text.at(-1) !== '')) text.push(line.trim() === '' ? '' : line);
    }
    while (text.at(-1) === '') text.pop();
    return text.slice(-Math.max(1, Math.min(lines, MAX_SCREEN_LINES))).join('\n');
  } finally {
    terminal.dispose();
  }
}
