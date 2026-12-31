import { describe, expect, it } from 'vitest';
import { NOTICE_KINDS, normalizePrefs } from './prefs';

const OFF = { on: false, sound: 'default' };
const QUIET = Object.fromEntries(NOTICE_KINDS.map((kind) => [kind, OFF]));

describe('normalizePrefs', () => {
  it('fills defaults for nothing, and for anything that is not an object', () => {
    const defaults = {
      notices: QUIET,
      notificationsOn: true,
      theme: 'system',
      density: 'comfortable',
      figure: 'cpu',
      setupDismissed: false,
      usageRange: '14d',
      quickReplies: true,
      pins: ['yes', 'keep going'],
      dismissedWarnings: [],
    };
    for (const stored of [undefined, null, 'dark', 7, []]) expect(normalizePrefs(stored)).toEqual(defaults);
  });

  it('keeps the pins it can use, an empty list included', () => {
    const pins = (stored: unknown) => normalizePrefs({ pins: stored }).pins;
    expect(pins([])).toEqual([]);
    expect(pins([' post it ', '', 7, 'two\nlines', 'x'.repeat(201)])).toEqual(['post it']);
    expect(pins(['a', 'b', 'c', 'd', 'e', 'f', 'g'])).toHaveLength(6);
    expect(pins('yes')).toEqual(['yes', 'keep going']);
    expect(normalizePrefs({ quickReplies: false }).quickReplies).toBe(false);
  });
  it('keeps valid values and replaces invalid ones with their defaults, field by field', () => {
    expect(normalizePrefs({ theme: 'light', density: 'compact', setupDismissed: true, usageRange: '30d', usageTrend: false, usageTrendWindow: 14 })).toEqual({
      notices: QUIET,
      notificationsOn: true,
      theme: 'light',
      density: 'compact',
      figure: 'cpu',
      setupDismissed: true,
      usageRange: '30d',
      quickReplies: true,
      pins: ['yes', 'keep going'],
      dismissedWarnings: [],
    });
    expect(normalizePrefs({ notices: 'all', theme: 'neon', density: 'tiny', usageRange: '90d', usageTrendWindow: 5 })).toEqual({
      notices: QUIET,
      notificationsOn: true,
      theme: 'system',
      density: 'comfortable',
      figure: 'cpu',
      setupDismissed: false,
      usageRange: '14d',
      quickReplies: true,
      pins: ['yes', 'keep going'],
      dismissedWarnings: [],
    });
    expect(normalizePrefs({ theme: 'dark' })).toEqual({
      notices: QUIET,
      notificationsOn: true,
      theme: 'dark',
      density: 'comfortable',
      figure: 'cpu',
      setupDismissed: false,
      usageRange: '14d',
      quickReplies: true,
      pins: ['yes', 'keep going'],
      dismissedWarnings: [],
    });
  });

  it('has notifications on unless they were turned off', () => {
    expect(normalizePrefs({ notificationsOn: false }).notificationsOn).toBe(false);
    expect(normalizePrefs({ notificationsOn: 'no' }).notificationsOn).toBe(true);
  });

  it('keeps each kind of notification’s switch and sounds, and fills in what is missing or invalid', () => {
    const { notices } = normalizePrefs({
      notices: { question: { on: true, sound: ['Glass', 'Kazoo', 'custom:My chime.mp3'] }, finished: { on: 'yes', sound: 'none' }, review: 7 },
    });
    expect(notices).toEqual({ ...QUIET, question: { on: true, sound: ['Glass', 'custom:My chime.mp3'] }, finished: { on: false, sound: 'none' } });
  });

  it('carries over the two switches and two sounds from before there were kinds', () => {
    const waiting = { on: true, sound: ['Glass'] };
    expect(normalizePrefs({ notify: true, soundWaiting: 'Glass', soundFinished: 'none' }).notices).toEqual({
      ...QUIET,
      question: waiting,
      permission: waiting,
      error: waiting,
      gate: waiting,
      reminder: waiting,
      finished: { on: true, sound: 'none' },
    });
    expect(normalizePrefs({ notifyGates: true }).notices).toEqual({ ...QUIET, gate: { on: true, sound: 'default' } });
    // Once there are kinds, the old switches say nothing.
    expect(normalizePrefs({ notify: true, notices: {} }).notices).toEqual(QUIET);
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
