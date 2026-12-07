import type { ITheme } from '@xterm/xterm';

/*
 * The terminal's colours, one set per theme. They are the panel's own tokens in `styles/base.css` (`--bg`, `--text`,
 * `--accent`, `--good`, `--bad`, `--wait`, the group colours), written out because xterm paints on a canvas and cannot
 * read CSS variables; terminal-theme.test.ts fails when the two drift apart. Anything not set here is xterm's default,
 * which is what made the dark terminal's text and colours differ from the panel's.
 */
const DARK_TERMINAL: ITheme = {
  background: '#1e2025',
  foreground: '#dfe2e8',
  cursor: '#dfe2e8',
  cursorAccent: '#1e2025',
  selectionBackground: 'rgba(111, 163, 255, 0.3)',
  black: '#3d414a',
  red: '#f26d6d',
  green: '#4fcf8e',
  yellow: '#e5b84d',
  blue: '#6fa3ff',
  magenta: '#c58af9',
  cyan: '#78d9ec',
  white: '#dfe2e8',
  brightBlack: '#8d939d',
  brightRed: '#f78c8c',
  brightGreen: '#7be0ab',
  brightYellow: '#f2cc60',
  brightBlue: '#93b9ff',
  brightMagenta: '#d6a8fb',
  brightCyan: '#9ae5f3',
  brightWhite: '#ffffff',
};

const LIGHT_TERMINAL: ITheme = {
  background: '#ffffff',
  foreground: '#1f2328',
  cursor: '#1f2328',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(31, 111, 235, 0.25)',
  black: '#1f2328',
  red: '#b81d28',
  green: '#166a3d',
  yellow: '#7d5200',
  blue: '#1559c9',
  magenta: '#7e3ad1',
  cyan: '#00717a',
  white: '#6e7781',
  brightBlack: '#59606a',
  brightRed: '#c5221f',
  brightGreen: '#187a36',
  brightYellow: '#8a5a00',
  brightBlue: '#1a66d6',
  brightMagenta: '#c2185b',
  brightCyan: '#0a8a95',
  brightWhite: '#8c959f',
};

export const terminalTheme = (theme: 'light' | 'dark'): ITheme => (theme === 'light' ? LIGHT_TERMINAL : DARK_TERMINAL);
