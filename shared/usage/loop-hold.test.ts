import { describe, expect, it } from 'vitest';
import type { PlanLimit, PlanUsage } from '../protocol/system';
import { loopHold } from './loop-hold';

const limit = (id: string, percent: number): PlanLimit => ({ id, label: id, percent, resetsAt: '2026-03-10T17:00:00.000Z' });
const usage = (...limits: PlanLimit[]): PlanUsage => ({ limits, updatedAt: limits.length ? '2026-03-10T12:00:00.000Z' : null });

describe('loopHold', () => {
  it('holds when the weekly window is at or above the limit', () => {
    expect(loopHold(usage(limit('five_hour', 20), limit('seven_day', 86.4)), 80)).toBe(
      'Automatic runs are held: weekly usage is at 86%, at or above your 80% limit.',
    );
    expect(loopHold(usage(limit('seven_day', 80)), 80)).toBe('Automatic runs are held: weekly usage is at 80%, at or above your 80% limit.');
  });

  it('holds when the session window is, and names the fuller window when both are', () => {
    expect(loopHold(usage(limit('five_hour', 91), limit('seven_day', 10)), 80)).toBe(
      'Automatic runs are held: session usage is at 91%, at or above your 80% limit.',
    );
    expect(loopHold(usage(limit('five_hour', 85), limit('seven_day', 95)), 80)).toContain('weekly usage is at 95%');
  });

  it('does not hold below the limit, with no figures, or for a spend limit', () => {
    expect(loopHold(usage(limit('five_hour', 79.9), limit('seven_day', 50)), 80)).toBeNull();
    expect(loopHold(usage(), 80)).toBeNull();
    expect(loopHold(usage(limit('spend_limit', 99)), 80)).toBeNull();
  });

  it('never holds at a limit of 100', () => {
    expect(loopHold(usage(limit('five_hour', 100), limit('seven_day', 100)), 100)).toBeNull();
  });
});
