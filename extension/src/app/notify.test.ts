import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SoundChoice } from '../../../shared/workspaces/notification-sounds';
import { installChrome } from '../../testing/chrome-mock';
import { showNotification } from './notify';

let fake: ReturnType<typeof installChrome>;
beforeEach(() => {
  fake = installChrome();
});
afterEach(() => vi.unstubAllGlobals());

const show = (sound: SoundChoice, connected = true, muted = false) => {
  const send = vi.fn(() => connected);
  showNotification('ws-a', { title: 'acme/app finished', message: 'Claude is idle again.', sound, muted }, send);
  return send;
};
const silent = () => (fake.mock.notifications.create.mock.calls[0]![1] as { silent: boolean }).silent;

describe('showNotification', () => {
  it('leaves the default sound to macOS', () => {
    expect(show('default')).not.toHaveBeenCalled();
    expect(fake.mock.notifications.create).toHaveBeenCalledWith('ws-a', expect.objectContaining({ title: 'acme/app finished', silent: false }));
  });

  it('is silent, and asks for no sound, with none', () => {
    expect(show('none')).not.toHaveBeenCalled();
    expect(silent()).toBe(true);
  });

  it('has the helper play a chosen sound beside a silent notification', () => {
    expect(show(['Glass'])).toHaveBeenCalledWith({ type: 'playSound', sound: 'Glass' });
    expect(silent()).toBe(true);
  });

  it('falls back to the default sound when the helper is not there to play one', () => {
    show(['Glass'], false);
    expect(silent()).toBe(false);
  });

  it('is shown in silence while muted, whatever its sound', () => {
    for (const sound of ['default', ['Glass']] satisfies SoundChoice[]) {
      fake.mock.notifications.create.mockClear();
      expect(show(sound, true, true)).not.toHaveBeenCalled();
      expect(silent()).toBe(true);
    }
  });

  it('plays one of several at random, never the same twice running', () => {
    const played = Array.from({ length: 30 }, () => (show(['Glass', 'Ping', 'Bamboo']).mock.calls as unknown as [{ sound: string }][])[0]![0].sound);
    expect(new Set(played)).toEqual(new Set(['Glass', 'Ping', 'Bamboo']));
    expect(played.some((sound, i) => sound === played[i - 1])).toBe(false);
  });
});
