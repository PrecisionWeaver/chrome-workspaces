// @vitest-environment happy-dom
import type { Terminal } from '@xterm/xterm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followFootHeight, footRows } from './foot-height';

const RULE = '─'.repeat(40);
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

describe('followFootHeight', () => {
  let render: () => void;
  let screenHeight: number;
  let lines: string[];
  let active: { viewportY: number; baseY: number; getLine(y: number): { translateToString(): string } | undefined };
  const height = () => document.body.style.getPropertyValue('--foot-h');
  const settle = () => {
    render();
    vi.advanceTimersByTime(150);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.removeAttribute('style');
    window.innerHeight = 110;
    screenHeight = 98;
    lines = CLAUDE;
    const element = document.createElement('div');
    const screen = document.createElement('div');
    screen.className = 'xterm-screen';
    // Seven rows of 14px, 4px from the top, with 8px left over under them.
    screen.getBoundingClientRect = () => ({ height: screenHeight, bottom: 4 + screenHeight }) as DOMRect;
    element.append(screen);
    active = { viewportY: 0, baseY: 0, getLine: (y) => (lines[y] === undefined ? undefined : { translateToString: () => lines[y]! }) };
    followFootHeight({ element, rows: 7, buffer: { active }, onRender: (listener: () => void) => void (render = listener) } as unknown as Terminal);
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.removeAttribute('style');
  });

  it('measures from the middle of the rule to the bottom of the panel, once drawing settles', () => {
    render();
    vi.advanceTimersByTime(100);
    render();
    vi.advanceTimersByTime(100);
    expect(height()).toBe('');
    vi.advanceTimersByTime(50);
    expect(height()).toBe('57px');
  });

  it('keeps the last height while the foot cannot be seen', () => {
    settle();
    lines = ['Do you want to proceed?', '1. Yes', '2. No', '', '', '', ''];
    settle();
    expect(height()).toBe('57px');
    lines = [RULE, '> ', RULE, 'a', 'b', 'c', 'd'];
    active.baseY = 5;
    settle();
    expect(height()).toBe('57px');
    active.baseY = 0;
    screenHeight = 0;
    settle();
    expect(height()).toBe('57px');
    screenHeight = 98;
    settle();
    expect(height()).toBe('71px');
  });
});
