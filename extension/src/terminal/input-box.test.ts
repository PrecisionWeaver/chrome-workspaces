import headless from '@xterm/headless';
import type { Terminal } from '@xterm/xterm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followInputBox, readInputBox } from './input-box';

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

describe('readInputBox', () => {
  it('takes claude’s dim hint, or nothing at all, as empty', async () => {
    expect(readInputBox(await boxed(HINT))).toBe('empty');
    expect(readInputBox(await boxed('❯ '))).toBe('empty');
  });

  it('sees typed text, on any line of the box', async () => {
    expect(readInputBox(await boxed('❯ yes but'))).toBe('text');
    expect(readInputBox(await boxed('❯ ', '  second line'))).toBe('text');
  });

  it('takes shell mode as text, so nothing sent there is run', async () => {
    expect(readInputBox(await boxed('! '))).toBe('text');
  });

  it('takes a draft that has pushed the top of the box away as text', async () => {
    expect(readInputBox(await screen(...Array<string>(6).fill('  more'), RULE, FOOT))).toBe('text');
  });

  it('finds no box behind a dialog, or in a shell', async () => {
    expect(readInputBox(await screen('Do you want to proceed?', '❯ 1. Yes', '  2. No', '', '', '', '', ''))).toBe('absent');
    expect(readInputBox(await boxed(' Pick one'))).toBe('absent');
    expect(readInputBox(await screen('$ ls'))).toBe('absent');
  });

  it('does not say while scrolled back', async () => {
    const term = await screen(...Array<string>(20).fill('output'), RULE, HINT, RULE, FOOT);
    expect(readInputBox(term)).toBe('empty');
    term.scrollLines(-5);
    expect(readInputBox(term)).toBeNull();
  });
});

describe('followInputBox', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('reports a change once the screen is still, and only a change', async () => {
    vi.useRealTimers();
    const empty = await boxed(HINT);
    const typed = await boxed('❯ yes');
    vi.useFakeTimers();
    let render = () => {};
    const term = { rows: 8, buffer: empty.buffer, onRender: (listener: () => void) => void (render = listener) };
    const onChange = vi.fn();
    followInputBox(term as unknown as Terminal, onChange);
    const settle = () => {
      render();
      vi.advanceTimersByTime(150);
    };
    render();
    vi.advanceTimersByTime(100);
    expect(onChange).not.toHaveBeenCalled();
    settle();
    settle();
    term.buffer = typed.buffer;
    settle();
    expect(onChange.mock.calls).toEqual([['empty'], ['text']]);
  });
});
