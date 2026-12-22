import type { SystemSnapshot } from '../../../shared/protocol/system';
import { combineHistory, topConsumers } from '../../../shared/usage/resources';
import { el, hoverTip } from '../ui/dom';
import { cpuShare, formatCpu, formatKb, formatLoad, macLoad, resourceTitle, resourceTotal } from '../ui/format';
import { row } from './settings-parts';
import { MIN_POINTS } from '../ui/sparkline';

/** Workspaces listed under the chart, once there are more running than this; with fewer, the rows below already say it all. */
const CONSUMER_ROWS = 3;

const NS = 'http://www.w3.org/2000/svg';

const clock = (t: number): string => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** A series as polyline points across the chart, from the floor to its own peak, so memory and CPU are each read against themselves. */
function line(values: readonly number[], peak: number, className: string): SVGPolylineElement {
  const poly = document.createElementNS(NS, 'polyline');
  poly.setAttribute('class', className);
  poly.setAttribute(
    'points',
    values.map((v, i) => `${(((i + 0.5) / values.length) * 100).toFixed(2)},${(100 - (peak > 0 ? (v / peak) * 96 : 0) - 2).toFixed(2)}`).join(' '),
  );
  return poly;
}

/**
 * Every running workspace's memory and CPU together over the last couple of hours, from the samples the helper already keeps,
 * at the top of the Workspaces card: the totals, the chart, and, when more than three run, the three using the most memory.
 * Nothing while no workspace runs. The chart is drawn from the first sample, its axis saying it is still collecting until there are a few.
 */
export function resourcesChart(s: SystemSnapshot): HTMLElement[] {
  const running = s.sessions.filter((x) => x.pid !== null).length;
  if (running === 0) return [];
  const samples = combineHistory(s.sessions);
  // The same total as the Total line below: the helper's own use plus every workspace's.
  const { kb, cpu: totalCpu } = resourceTotal(s);

  // The Mac's CPU leads, as at the foot of the list, and the workspaces' part of it is named as theirs.
  const load = macLoad(s);
  const share = formatCpu(cpuShare(s, totalCpu));
  const by = `${running} running workspace${running === 1 ? '' : 's'} and the helper`;
  const headline = el('div', '', 'usage-headline');
  headline.append(
    el('span', formatKb(kb), 'usage-cost'),
    el('span', `${load === undefined ? share : formatLoad(load)} CPU`, 'usage-tokens'),
    el('span', load === undefined ? `across ${by}` : `${share} by ${by}`, 'usage-change'),
  );
  headline.title =
    load === undefined ? resourceTitle(s) : `The CPU is everything on this Mac; the memory is the workspaces' and the helper's\n${resourceTitle(s)}`;
  const top = el('div', '', 'resources-top');
  for (const c of topConsumers(s.sessions, CONSUMER_ROWS)) {
    const line = row(c.name, `${formatKb(c.rssKb)} · ${formatCpu(c.cpu)}`, c.name);
    line.classList.add('kv-end');
    top.append(line);
  }

  const memory = samples.map((p) => p.rssKb);
  const cpu = samples.map((p) => p.cpu);
  const peakMemory = Math.max(0, ...memory);
  const peakCpu = Math.max(0, ...cpu);

  const chart = el('div', '', 'resources-chart');
  const plot = document.createElementNS(NS, 'svg');
  plot.setAttribute('class', 'resources-lines');
  plot.setAttribute('viewBox', '0 0 100 100');
  plot.setAttribute('preserveAspectRatio', 'none');
  plot.setAttribute('aria-hidden', 'true');
  // CPU first, so memory is drawn over it.
  plot.append(line(cpu, peakCpu, 'cpu'), line(memory, peakMemory, 'mem'));
  chart.append(plot);
  const columns = el('div', '', 'resources-columns');
  for (const p of samples) {
    const column = el('div', '', 'resources-column');
    hoverTip(column, `${clock(p.t)}\nMemory ${formatKb(p.rssKb)}\nCPU ${formatCpu(cpuShare(s, p.cpu))}\n${p.sessions} workspace${p.sessions === 1 ? '' : 's'}`);
    columns.append(column);
  }
  chart.append(columns);

  const axis = el('div', '', 'usage-axis');
  let from = 'collecting samples…';
  if (samples.length >= MIN_POINTS) {
    const minutes = Math.max(1, Math.round((samples[samples.length - 1].t - samples[0].t) / 60_000));
    from = `${minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`} ago`;
  }
  axis.append(el('span', from), el('span', `workspaces' peak ${formatKb(peakMemory)} · ${formatCpu(cpuShare(s, peakCpu))}`), el('span', 'now'));

  const legend = el('div', '', 'resources-legend');
  const key = (className: string, text: string) => {
    const item = el('span');
    item.append(el('i', '', `resources-swatch ${className}`), text);
    return item;
  };
  legend.append(key('mem', "Workspaces' memory"), key('cpu', "Workspaces' CPU"));

  legend.title = 'The running workspaces added up, one sample a minute for up to two hours; each line is scaled to its own peak.';

  return [headline, chart, axis, legend, ...(running > CONSUMER_ROWS ? [top] : [])];
}

/** Every core of the Mac as a bar, with whatever is running counted, to read the workspaces' share against. Nothing until the helper has measured them. */
export function coresChart(s: SystemSnapshot): HTMLElement[] {
  const load = macLoad(s);
  if (load === undefined) return [];
  const loads = s.machine?.coreLoad ?? [];
  const head = el('div', '', 'cores-head');
  head.append(
    el('span', "This Mac's cores"),
    el('span', `${formatLoad(load)} in use, ${formatCpu(cpuShare(s, resourceTotal(s).cpu))} by workspaces`, 'cores-figure'),
  );
  head.title = 'Everything running on the Mac, not only the workspaces: macOS does not say which core a process is on.';
  const bars = el('div', '', 'cores');
  bars.setAttribute('role', 'img');
  bars.setAttribute('aria-label', `${loads.length} cores, ${formatLoad(load)} in use`);
  bars.append(
    ...loads.map((percent, i) => {
      const core = el('div', '', 'core');
      const fill = el('span');
      fill.style.height = `${percent}%`;
      core.append(fill);
      hoverTip(core, `Core ${i + 1}: ${percent}%`);
      return core;
    }),
  );
  return [head, bars];
}
