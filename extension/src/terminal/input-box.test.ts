import headless from '@xterm/headless';
import type { Terminal } from '@xterm/xterm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RESTORED_NOTE } from '../../../shared/sessions/screen';
import { followInputBox, footRows, readInputBox } from './input-box';

const RULE = '─'.repeat(40);
const HINT = '❯ \x1b[2mTry "write a test"\x1b[0m';
const FOOT = '  auto mode on';

/** A screen of 8 rows holding `rows`, drawn as claude draws it. */
async function screen(...rows: string[]): Promise<Terminal> {
  const term = new headless.Terminal({ cols: 40, rows: 8, allowProposedApi: true });
  await new Promise<void>((done) => term.write(rows.join('\r\n'), done));
  return term as unknown as Terminal;
}
const boxed = (...inside: string[]) => screen(...Array<string>(8 - inside.length - 3).fill('output'), RULE, ...inside, RULE, FOOT);

const CLAUDE = ['some output', RULE, '> ', RULE, '  app | main', '  42% used', '  auto mode on'];

describe('footRows', () => {
  it('counts the rows under the input box, not under the rule over it', () => {
    expect(footRows(CLAUDE)).toBe(3);
    expect(footRows([RULE, '> ', RULE, '  ? for shortcuts'])).toBe(1);
  });

  it('finds none when the box is far from the bottom, or is not there', () => {
    expect(footRows([RULE, ...Array<string>(12).fill('')])).toBeNull();
    expect(footRows(['$ ls', '└──────────┘', '$'])).toBeNull();
    expect(footRows([])).toBeNull();
  });
});

describe('readInputBox', () => {
  it('takes claude’s dim hint, or nothing at all, as empty', async () => {
    expect(readInputBox(await boxed(HINT))).toBe('');
    expect(readInputBox(await boxed('❯ '))).toBe('');
  });

  it('reads typed text over the lines it wraps to, without its spaces', async () => {
    expect(readInputBox(await boxed('❯ yes but'))).toBe('yesbut');
    expect(readInputBox(await boxed('❯ ', '  second line'))).toBe('secondline');
    expect(readInputBox(await boxed('❯ /review \x1b[2m[number]\x1b[0m'))).toBe('/review');
  });

  it('does not take shell mode for an empty box, so nothing sent there is run', async () => {
    expect(readInputBox(await boxed('! '))).toBe('!');
  });

  it('does not take a draft that has pushed the top of the box away for a short one', async () => {
    expect(readInputBox(await screen(...Array<string>(6).fill('  more'), RULE, FOOT))).toMatch(/^…more/);
  });

  it('finds no box behind a dialog, or in a shell', async () => {
    expect(readInputBox(await screen('Do you want to proceed?', '❯ 1. Yes', '  2. No', '', '', '', '', ''))).toBeNull();
    expect(readInputBox(await boxed(' Pick one'))).toBeNull();
    expect(readInputBox(await screen('$ ls'))).toBeNull();
  });

  it('does not take the screen from before a helper restart for claude’s', async () => {
    expect(readInputBox(await screen('output', RULE, HINT, RULE, FOOT, `${RESTORED_NOTE}; …`, '$ claude', ''))).toBeNull();
  });

  it('reads the foot while scrolled back', async () => {
    const term = await screen(...Array<string>(20).fill('output'), RULE, '❯ yes', RULE, FOOT);
    term.scrollLines(-5);
    expect(readInputBox(term)).toBe('yes');
  });
});

describe('followInputBox', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('says when the box comes and goes, once the screen is still', async () => {
    vi.useRealTimers();
    const box = await boxed(HINT);
    const typed = await boxed('❯ yes');
    const dialog = await boxed(' Pick one');
    vi.useFakeTimers();
    let render = () => {};
    const term = { rows: 8, buffer: box.buffer, onRender: (listener: () => void) => void (render = listener) };
    const onChange = vi.fn();
    followInputBox(term as unknown as Terminal, onChange);
    render();
    vi.advanceTimersByTime(100);
    expect(onChange).not.toHaveBeenCalled();
    for (const { buffer } of [box, typed, dialog]) {
      term.buffer = buffer;
      render();
      vi.advanceTimersByTime(150);
    }
    expect(onChange.mock.calls).toEqual([[true], [false]]);
  });
});
