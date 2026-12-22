import { type CpuInfo, cpus } from 'node:os';

/** Readings closer together than this say little, and several panels may ask at once, so the last answer stands. */
const MIN_INTERVAL_MS = 1000;

/** How busy each of the Mac's cores was between one reading and the next, whatever was running on it. */
export class CoreLoad {
  private last: { at: number; cores: CpuInfo[] };
  private loads: number[] | null = null;

  /** The counters run from boot, so the first is only what the next is measured from. */
  constructor(
    private readonly read: () => CpuInfo[] = cpus,
    now = Date.now(),
  ) {
    this.last = { at: now, cores: read() };
  }

  /** Percent of each core in use since the last reading; null until there is something to measure from. */
  percents(now = Date.now()): number[] | null {
    if (now - this.last.at < MIN_INTERVAL_MS) return this.loads;
    const cores = this.read();
    this.loads = cores.map((core, i) => {
      const before = this.last.cores[i]?.times;
      if (!before) return 0;
      const idle = core.times.idle - before.idle;
      const total = Object.values(core.times).reduce((sum, t) => sum + t, 0) - Object.values(before).reduce((sum, t) => sum + t, 0);
      return total > 0 ? Math.round(Math.min(1, Math.max(0, 1 - idle / total)) * 100) : 0;
    });
    this.last = { at: now, cores };
    return this.loads;
  }
}
