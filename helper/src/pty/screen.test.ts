import { describe, expect, it } from 'vitest';
import { screenText } from './screen';

const SIZE = { cols: 40, rows: 6 };

describe('screenText', () => {
  it('drops colours and titles, and keeps the words', async () => {
    const raw = '\x1b]0;claude\x07\x1b[1;32mDo you want to proceed?\x1b[0m\r\n❯ 1. Yes\r\n  2. No\x1b[?25l';
    expect(await screenText(raw, SIZE)).toBe('Do you want to proceed?\n❯ 1. Yes\n  2. No');
  });

  it('shows a line as it stands after being redrawn in place, piece by piece', async () => {
    // Drawn, then two cells changed by moving the cursor to them, as a full-screen program does.
    const raw = 'Nev r an wer a prompt\r\x1b[3Ce\x1b[9Gs\x1b[2;1HDo\x1b[5Gyou\x1b[9Gwant';
    expect(await screenText(raw, SIZE)).toBe('Never answer a prompt\nDo  you want');
  });

  it('keeps what scrolled off, closes up runs of blank lines, and gives only the last lines asked for', async () => {
    const raw = Array.from({ length: 10 }, (_, index) => `line ${index}`).join('\r\n\r\n\r\n');
    const all = await screenText(raw, SIZE, 400);
    expect(all.split('\n').slice(0, 3)).toEqual(['line 0', '', 'line 1']);
    expect(all.endsWith('line 9')).toBe(true);
    expect(await screenText(raw, SIZE, 1)).toBe('line 9');
    expect(await screenText('', SIZE)).toBe('');
  });
});
