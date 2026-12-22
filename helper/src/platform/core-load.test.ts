import type { CpuInfo } from 'node:os';
import { describe, expect, it } from 'vitest';
import { CoreLoad } from './core-load';

const core = (user: number, idle: number): CpuInfo => ({ model: 'M', speed: 1, times: { user, nice: 0, sys: 0, idle, irq: 0 } });

/** Answers each reading in turn, repeating the last. */
const readings =
  (...all: CpuInfo[][]) =>
  () =>
    all.length > 1 ? all.shift()! : all[0]!;

describe('CoreLoad', () => {
  it('measures each core from one reading to the next, not from boot', () => {
    const load = new CoreLoad(readings([core(900, 100), core(0, 1000)], [core(925, 175), core(100, 1000)], [core(925, 275), core(150, 1050)]), 0);
    expect(load.percents(5000)).toEqual([25, 100]);
    expect(load.percents(10_000)).toEqual([0, 50]);
  });

  it('has nothing to say at once, and repeats its answer when asked again too soon', () => {
    const load = new CoreLoad(readings([core(0, 0)], [core(50, 50)], [core(150, 50)]), 0);
    expect(load.percents(500)).toBeNull();
    expect(load.percents(1000)).toEqual([50]);
    expect(load.percents(1500)).toEqual([50]);
    expect(load.percents(2000)).toEqual([100]);
  });

  it('reads a core that did not move, or was not there before, as idle', () => {
    const load = new CoreLoad(readings([core(10, 10)], [core(10, 10), core(5, 5)]), 0);
    expect(load.percents(5000)).toEqual([0, 0]);
  });

  it('reads the real cores', () => {
    const load = new CoreLoad(undefined, 0);
    for (const percent of load.percents(5000)!) expect(percent).toBeGreaterThanOrEqual(0);
  });
});
