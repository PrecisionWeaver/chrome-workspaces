import { describe, expect, it } from 'vitest';
import { describeSchedule, nextAfter, parseSchedule } from './schedule';

// Built from local parts, as the schedule reads local time, so the tests hold in any time zone.
const local = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min);

describe('parseSchedule', () => {
  it('reads an interval in minutes, hours or days', () => {
    expect(parseSchedule({ every: '30m' })).toEqual({ every: 30 });
    expect(parseSchedule({ every: '2h' })).toEqual({ every: 120 });
    expect(parseSchedule({ every: '1d' })).toEqual({ every: 1440 });
  });

  it('reads times of day, on every day, weekdays, or named days', () => {
    expect(parseSchedule({ at: '9:05' })).toEqual({ at: ['09:05'], days: [0, 1, 2, 3, 4, 5, 6] });
    expect(parseSchedule({ at: ['14:30', '09:00', '09:00'], days: 'weekdays' })).toEqual({ at: ['09:00', '14:30'], days: [1, 2, 3, 4, 5] });
    expect(parseSchedule({ at: '09:00', days: ['Thursday', 'mon'] })).toEqual({ at: ['09:00'], days: [1, 4] });
  });

  it('is undefined when there is none, and null when it cannot be read', () => {
    expect(parseSchedule(undefined)).toBeUndefined();
    for (const bad of [
      'every 2h',
      { every: '2' },
      { every: '4m' },
      { every: '8d' },
      { every: '2h', at: '09:00' },
      { every: '2h', days: 'weekdays' },
      { at: '25:00' },
      { at: '9am' },
      { at: [] },
      { at: '09:00', days: ['someday'] },
      { at: '09:00', days: [] },
      {},
    ])
      expect(parseSchedule(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe('describeSchedule', () => {
  it('says a schedule in a few words', () => {
    expect(describeSchedule({ every: 30 })).toBe('every 30 minutes');
    expect(describeSchedule({ every: 60 })).toBe('every hour');
    expect(describeSchedule({ every: 120 })).toBe('every 2 hours');
    expect(describeSchedule({ every: 2880 })).toBe('every 2 days');
    expect(describeSchedule({ at: ['09:00'], days: [0, 1, 2, 3, 4, 5, 6] })).toBe('at 09:00');
    expect(describeSchedule({ at: ['09:00', '14:30'], days: [1, 2, 3, 4, 5] })).toBe('at 09:00 and 14:30 on weekdays');
    expect(describeSchedule({ at: ['09:00'], days: [1, 3, 5] })).toBe('at 09:00 on Mon, Wed and Fri');
  });
});

describe('nextAfter', () => {
  it('adds the interval', () => {
    expect(nextAfter({ every: 90 }, local(2026, 12, 10, 9, 0))).toEqual(local(2026, 12, 10, 10, 30));
  });

  it('finds the next time of day, later today or on a later day', () => {
    const daily = { at: ['09:00', '14:30'], days: [0, 1, 2, 3, 4, 5, 6] };
    expect(nextAfter(daily, local(2026, 12, 10, 8, 0))).toEqual(local(2026, 12, 10, 9, 0));
    expect(nextAfter(daily, local(2026, 12, 10, 9, 0))).toEqual(local(2026, 12, 10, 14, 30));
    expect(nextAfter(daily, local(2026, 12, 10, 15, 0))).toEqual(local(2026, 12, 11, 9, 0));
  });

  it('skips the days the schedule leaves out', () => {
    // 2026-12-11 is a Friday.
    const weekdays = { at: ['09:00'], days: [1, 2, 3, 4, 5] };
    expect(nextAfter(weekdays, local(2026, 12, 11, 10, 0))).toEqual(local(2026, 12, 14, 9, 0));
    expect(nextAfter({ at: ['09:00'], days: [4] }, local(2026, 12, 10, 9, 0))).toEqual(local(2026, 12, 17, 9, 0));
  });
});
