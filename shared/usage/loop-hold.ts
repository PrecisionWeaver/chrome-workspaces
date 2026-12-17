import type { PlanUsage } from '../protocol/system';

/** The `loopUsageLimit` that never holds a run. */
export const NO_LOOP_HOLD = 100;

/** The windows that hold automatic runs, by what the sentence calls them; a spend limit is left to the plan. */
const HELD_BY: Record<string, string> = { five_hour: 'session', seven_day: 'weekly' };

/**
 * Why scheduled and triggered loop runs should not start now: the plan's session or weekly window is at or above
 * `limit` percent. Null when they may, and always at a limit of 100. Expired windows are already left out of `usage`.
 */
export function loopHold(usage: PlanUsage, limit: number): string | null {
  if (limit >= NO_LOOP_HOLD) return null;
  const over = usage.limits.filter((window) => HELD_BY[window.id] && window.percent >= limit).sort((a, b) => b.percent - a.percent)[0];
  if (!over) return null;
  return `Automatic runs are held: ${HELD_BY[over.id]} usage is at ${Math.floor(over.percent)}%, at or above your ${limit}% limit.`;
}
