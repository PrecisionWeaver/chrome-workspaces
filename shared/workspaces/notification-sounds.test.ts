import { describe, expect, it } from 'vitest';
import { isNotificationSound, isSystemSound } from './notification-sounds';

describe('notification sounds', () => {
  it('tells a sound to play from the two choices that play nothing of ours', () => {
    expect(isSystemSound('Glass')).toBe(true);
    for (const value of ['default', 'none', 'glass', '../Glass', '', undefined, 7]) expect(isSystemSound(value)).toBe(false);
  });

  it('accepts every choice Settings offers and nothing else', () => {
    for (const value of ['default', 'none', 'Glass']) expect(isNotificationSound(value)).toBe(true);
    for (const value of ['Kazoo', '', null, undefined, 7]) expect(isNotificationSound(value)).toBe(false);
  });
});
