import { describe, expect, it } from 'vitest';
import { KEYS } from './screen';

describe('KEYS', () => {
  it('names the keys a prompt is answered with', () => {
    expect(KEYS).toMatchObject({ enter: '\r', esc: '\x1b', up: '\x1b[A', 'shift-tab': '\x1b[Z', 1: '1', 9: '9', y: 'y' });
    expect(KEYS.a).toBeUndefined();
  });
});
