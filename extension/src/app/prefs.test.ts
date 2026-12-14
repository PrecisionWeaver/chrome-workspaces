import { describe, expect, it } from 'vitest';
import { normalizePrefs } from './prefs';

describe('normalizePrefs', () => {
  it('fills defaults for nothing, and for anything that is not an object', () => {
    const defaults = {
      notify: false,
      notifyGates: false,
      theme: 'system',
      density: 'comfortable',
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
      theme: 'light',
      density: 'compact',
      setupDismissed: true,
      usageRange: '30d',
      dismissedWarnings: [],
    });
    expect(normalizePrefs({ notify: 'yes', theme: 'neon', density: 'tiny', usageRange: '90d', usageTrendWindow: 5 })).toEqual({
      notify: false,
      notifyGates: false,
      theme: 'system',
      density: 'comfortable',
      setupDismissed: false,
      usageRange: '14d',
      dismissedWarnings: [],
    });
    expect(normalizePrefs({ theme: 'dark' })).toEqual({
      notify: false,
      notifyGates: false,
      theme: 'dark',
      density: 'comfortable',
      setupDismissed: false,
      usageRange: '14d',
      dismissedWarnings: [],
    });
  });

  it('keeps only the strings in the dismissed warnings', () => {
    expect(normalizePrefs({ dismissedWarnings: ['memory:ws-a:', 7, null] }).dismissedWarnings).toEqual(['memory:ws-a:']);
    expect(normalizePrefs({ dismissedWarnings: 'memory:ws-a:' }).dismissedWarnings).toEqual([]);
  });
});
