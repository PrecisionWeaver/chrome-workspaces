import { describe, expect, it } from 'vitest';
import { normalizePrefs } from './prefs';

describe('normalizePrefs', () => {
  it('fills defaults for nothing, and for anything that is not an object', () => {
    const defaults = {
      notify: false,
      notifyGates: false,
      soundWaiting: 'default',
      soundFinished: 'default',
      theme: 'system',
      density: 'comfortable',
      figure: 'cpu',
      setupDismissed: false,
      usageRange: '14d',
      dismissedWarnings: [],
    };
    for (const stored of [undefined, null, 'dark', 7, []]) expect(normalizePrefs(stored)).toEqual(defaults);
  });

  it('keeps valid values and replaces invalid ones with their defaults, field by field', () => {
    expect(
      normalizePrefs({ notify: true, theme: 'light', density: 'compact', setupDismissed: true, usageRange: '30d', usageTrend: false, usageTrendWindow: 14 }),
    ).toEqual({
      notify: true,
      notifyGates: false,
      soundWaiting: 'default',
      soundFinished: 'default',
      theme: 'light',
      density: 'compact',
      figure: 'cpu',
      setupDismissed: true,
      usageRange: '30d',
      dismissedWarnings: [],
    });
    expect(normalizePrefs({ notify: 'yes', theme: 'neon', density: 'tiny', usageRange: '90d', usageTrendWindow: 5 })).toEqual({
      notify: false,
      notifyGates: false,
      soundWaiting: 'default',
      soundFinished: 'default',
      theme: 'system',
      density: 'comfortable',
      figure: 'cpu',
      setupDismissed: false,
      usageRange: '14d',
      dismissedWarnings: [],
    });
    expect(normalizePrefs({ theme: 'dark' })).toEqual({
      notify: false,
      notifyGates: false,
      soundWaiting: 'default',
      soundFinished: 'default',
      theme: 'dark',
      density: 'comfortable',
      figure: 'cpu',
      setupDismissed: false,
      usageRange: '14d',
      dismissedWarnings: [],
    });
  });

  it('keeps a sound that can be played, and goes back to the default for any other', () => {
    expect(normalizePrefs({ soundWaiting: 'Glass', soundFinished: 'none' })).toMatchObject({ soundWaiting: 'Glass', soundFinished: 'none' });
    const chosen = { soundWaiting: 'Bamboo', soundFinished: 'custom:My chime.mp3' };
    expect(normalizePrefs(chosen)).toMatchObject(chosen);
    expect(normalizePrefs({ soundWaiting: 'Kazoo', soundFinished: 7 })).toMatchObject({ soundWaiting: 'default', soundFinished: 'default' });
  });

  it('keeps a figure it knows for the foot of the list, and goes back to the CPU for any other', () => {
    expect(normalizePrefs({ figure: 'week' }).figure).toBe('week');
    for (const figure of ['disk', 'toString', 3]) expect(normalizePrefs({ figure }).figure).toBe('cpu');
  });

  it('keeps only the strings in the dismissed warnings', () => {
    expect(normalizePrefs({ dismissedWarnings: ['memory:ws-a:', 7, null] }).dismissedWarnings).toEqual(['memory:ws-a:']);
    expect(normalizePrefs({ dismissedWarnings: 'memory:ws-a:' }).dismissedWarnings).toEqual([]);
  });
});
