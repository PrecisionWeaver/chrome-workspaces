import type { SystemSnapshot, TokenTotals } from '../../../shared/protocol/system';

export const formatBytes = (bytes: number): string =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)} KB`
      : bytes < 1024 ** 3
        ? `${(bytes / 1024 ** 2).toFixed(1)} MB`
        : `${(bytes / 1024 ** 3).toFixed(2)} GB`;

export const formatKb = (kb: number): string => formatBytes(kb * 1024);

/** A token count as 1.2K, 3.4M or 1.1B. */
export function formatTokens(count: number): string {
  if (count < 1000) return String(count);
  const [value, unit] = count < 1e6 ? [count / 1e3, 'K'] : count < 1e9 ? [count / 1e6, 'M'] : [count / 1e9, 'B'];
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)}${unit}`;
}

/** Tokens that were new work: everything but reads of the prompt cache, which are repeats of earlier input. */
export const newTokens = (t: TokenTotals): number => t.input + t.output + t.cacheWrite;

/** Memory and CPU of the helper plus every workspace's processes. CPU is undefined from an older helper that does not report its own. */
export function resourceTotal(s: SystemSnapshot): { workspaceKb: number; workspaceCpu: number; kb: number; cpu: number | undefined } {
  const procs = s.sessions.flatMap((x) => x.processes);
  const workspaceKb = procs.reduce((sum, p) => sum + p.rssKb, 0);
  const workspaceCpu = procs.reduce((sum, p) => sum + p.cpu, 0);
  return { workspaceKb, workspaceCpu, kb: s.helper.rssKb + workspaceKb, cpu: s.helper.cpu === undefined ? undefined : s.helper.cpu + workspaceCpu };
}

/** An older helper does not report its own CPU, so this takes undefined rather than failing the whole render. */
export const formatCpu = (cpu: number | undefined): string => (cpu === undefined ? '–' : `${cpu.toFixed(1)}%`);

/** Memory and CPU at a glance, for the foot of the list: 1.1 GB or 340 MB, and whole percents. */
export function formatUsageShort(kb: number, cpu: number | undefined): [string, string] {
  const memory = kb >= 1024 ** 2 ? `${(kb / 1024 ** 2).toFixed(1)} GB` : `${Math.round(kb / 1024)} MB`;
  return [memory, cpu === undefined ? '–' : `${Math.round(cpu)}%`];
}

const coresOf = (s: SystemSnapshot): number => s.machine?.cores || navigator.hardwareConcurrency || 1;

/** A CPU total, which `ps` counts against one core, as a percentage of all of the Mac's, so it stops at 100. */
export const cpuShare = <T extends number | undefined>(s: SystemSnapshot, cpu: T): T => (cpu === undefined ? cpu : Math.min(100, cpu / coresOf(s))) as T;

/** Percent of the whole Mac's CPU in use by everything on it; undefined until the helper has measured its cores. */
export function macLoad(s: SystemSnapshot): number | undefined {
  const loads = s.machine?.coreLoad;
  return loads?.length ? loads.reduce((sum, load) => sum + load, 0) / loads.length : undefined;
}

/** The whole Mac's CPU in whole percents, written the same everywhere it is shown, so the foot of the list and Settings agree. */
export const formatLoad = (load: number): string => `${Math.round(load)}%`;

/** What the total is made of, how much of the Mac it is, and why it reads a little high, as a tooltip. */
export function resourceTitle(s: SystemSnapshot): string {
  const { workspaceKb, kb, cpu } = resourceTotal(s);
  const lines = [`Helper ${formatKb(s.helper.rssKb)} + workspaces ${formatKb(workspaceKb)}`];
  if (s.machine) {
    const percent = (kb / s.machine.memoryKb) * 100;
    lines.push(`Memory is ${percent < 1 ? 'under 1' : Math.round(percent)}% of this Mac's ${Math.round(s.machine.memoryKb / 1024 ** 2)} GB`);
  }
  if (cpu !== undefined) {
    lines.push(
      `CPU is ${formatCpu(cpuShare(s, cpu))} of this Mac's ${coresOf(s)} cores, or ${formatCpu(cpu)} of one core, as each workspace and process is counted`,
    );
  }
  return [...lines, 'Memory shared between processes is counted once per process, so this is slightly high.'].join('\n');
}

/** A moment as the time of day, to the minute, or to the second where events come close together. */
export const clock = (at: string | number, seconds = false): string =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) });

export function formatDuration(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : m ? `${m}m ${seconds % 60}s` : `${seconds}s`;
}

/** A path with the home folder as `~`, as a shell prompt writes it. */
export const homePath = (path: string): string => path.replace(/^\/Users\/(?!Shared(?:\/|$))[^/]+/, '~');
