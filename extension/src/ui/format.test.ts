// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import {
  cpuShare,
  formatBytes,
  formatCpu,
  formatDuration,
  formatTokens,
  formatUsageShort,
  homePath,
  macLoad,
  newTokens,
  resourceTitle,
  resourceTotal,
} from './format';
import { makeSession, makeSnapshot } from '../../testing/fixtures';

describe('homePath', () => {
  it('writes the home folder as ~, and leaves every other path as it is', () => {
    expect(['/Users/me', '/Users/me/code', '/Users/Shared/code', '/Users/Shared', '/opt/Users/me'].map(homePath)).toEqual([
      '~',
      '~/code',
      '/Users/Shared/code',
      '/Users/Shared',
      '/opt/Users/me',
    ]);
  });
});

describe('settings formatters', () => {
  it('abbreviates token counts', () => {
    expect([0, 999, 1000, 1234, 99_500, 123_456, 4_560_000, 1_250_000_000].map(formatTokens)).toEqual([
      '0',
      '999',
      '1.0K',
      '1.2K',
      '99.5K',
      '123K',
      '4.6M',
      '1.3B',
    ]);
  });

  it('counts input, output and cache writes as new tokens, and leaves out cache reads', () => {
    expect(newTokens({ input: 10, output: 20, cacheWrite: 30, cacheRead: 9999 })).toBe(60);
  });

  it('formats sizes and durations', () => {
    expect([0, 1023, 2048, 5 * 1024 * 1024].map(formatBytes)).toEqual(['0 B', '1023 B', '2.0 KB', '5.0 MB']);
    expect([45, 125, 3700, 90_000].map(formatDuration)).toEqual(['45s', '2m 5s', '1h 1m', '1d 1h']);
  });

  it('totals the helper and every workspace process, leaving CPU unknown from an older helper', () => {
    const snapshot = makeSnapshot({ sessions: [makeSession(), makeSession({ processes: [] })] });
    expect(resourceTotal(snapshot)).toEqual({ workspaceKb: 2048, workspaceCpu: 0.1, kb: 53_248, cpu: 1.6 });
    const older = makeSnapshot({ helper: { ...snapshot.helper, cpu: undefined } });
    expect(formatCpu(resourceTotal(older).cpu)).toBe('–');
  });

  it('shortens usage for the list header', () => {
    expect(formatUsageShort(1.1 * 1024 ** 2, 4.6)).toEqual(['1.1 GB', '5%']);
    expect(formatUsageShort(348_160, 0.2)).toEqual(['340 MB', '0%']);
    expect(formatUsageShort(1024, undefined)).toEqual(['1 MB', '–']);
  });
});

describe('the Mac a total is a share of', () => {
  const mac = { cores: 10, memoryKb: 48 * 1024 ** 2 };

  it('reads a CPU total against every core, up to all of them', () => {
    const snapshot = makeSnapshot({ machine: mac });
    expect(cpuShare(snapshot, 250)).toBe(25);
    expect(cpuShare(snapshot, 1200)).toBe(100);
    expect(cpuShare(snapshot, undefined)).toBeUndefined();
  });

  it('averages its cores, once they have been measured', () => {
    expect(macLoad(makeSnapshot({ machine: { ...mac, coreLoad: [10, 30, 80] } }))).toBe(40);
    expect(macLoad(makeSnapshot({ machine: mac }))).toBeUndefined();
  });

  it('says how much of its memory and cores are used', () => {
    const snapshot = makeSnapshot({ machine: mac });
    expect(resourceTitle(snapshot)).toContain("Memory is under 1% of this Mac's 48 GB");
    const busy = { ...snapshot, helper: { ...snapshot.helper, rssKb: 12 * 1024 ** 2, cpu: 249.9 } };
    expect(resourceTitle(busy)).toContain("Memory is 25% of this Mac's 48 GB");
    expect(resourceTitle(busy)).toContain("CPU is 25.0% of this Mac's 10 cores, or 250.0% of one core");
  });

  it('takes the cores from Chrome and leaves the memory out when an older helper reports neither', () => {
    vi.stubGlobal('navigator', { hardwareConcurrency: 4 });
    const older = makeSnapshot({ machine: undefined });
    expect(cpuShare(older, 100)).toBe(25);
    expect(resourceTitle(older)).not.toContain('Memory is');
    vi.unstubAllGlobals();
  });
});
