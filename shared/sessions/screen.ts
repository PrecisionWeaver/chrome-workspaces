/** Keys that can be pressed in a workspace's terminal by name, and what each sends. */
export const KEYS: Readonly<Record<string, string>> = {
  enter: '\r',
  esc: '\x1b',
  tab: '\t',
  'shift-tab': '\x1b[Z',
  up: '\x1b[A',
  down: '\x1b[B',
  right: '\x1b[C',
  left: '\x1b[D',
  'ctrl-c': '\x03',
  y: 'y',
  n: 'n',
  ...Object.fromEntries(Array.from({ length: 9 }, (_, index) => [String(index + 1), String(index + 1)])),
};

export const MAX_KEYS = 20;
export const DEFAULT_SCREEN_LINES = 40;
export const MAX_SCREEN_LINES = 400;

/** How the line starts that ends a terminal's restored output, from before the helper restarted. */
export const RESTORED_NOTE = '── the helper restarted';
