import type { SystemSnapshot } from '../../../shared/protocol/system';
import { hitLabel, planPace, resetLabel } from '../../../shared/usage/plan-usage';
import { formatUsd } from '../../../shared/usage/pricing';
import {
  movingAverage,
  previousLabel,
  shortDay,
  summarizeUsage,
  summarizeWorkspaces,
  TREND_WINDOW,
  USAGE_RANGES,
  usageChange,
} from '../../../shared/usage/usage';
import { el, hoverTip } from '../ui/dom';
import { formatTokens } from '../ui/format';
import type { Prefs } from '../app/prefs';
import { card, endActions, plain, row, stackedRow } from './settings-parts';

type UsageRangeId = Prefs['usageRange'];

/** Models listed under the usage figures before the rest are folded into a count. */
const MODEL_ROWS = 5;

/** Workspaces drawn in the split, each in its own colour, before the rest are folded into one grey slice. */
const WORKSPACE_ROWS = 5;

/** A row of buttons joined into one control, with `current` pressed. */
function segmented<T extends string | number>(
  label: string,
  options: readonly { id: T; label: string }[],
  current: T,
  onChange: (id: T) => void,
  disabled = false,
): HTMLElement {
  const picker = el('div', '', 'usage-range');
  picker.setAttribute('role', 'group');
  picker.setAttribute('aria-label', label);
  for (const { id, label: text } of options) {
    const active = id === current;
    const button = el('button', text, `usage-range-btn${active ? ' active' : ''}`);
    button.type = 'button';
    button.disabled = disabled;
    button.setAttribute('aria-pressed', String(active));
    button.addEventListener('click', () => {
      if (id !== current) onChange(id);
    });
    picker.append(button);
  }
  return picker;
}

const SVG = 'http://www.w3.org/2000/svg';

/** A ring's radius about the centre of a 36-unit square: its circumference is 100, so a dash length is a percentage. */
const RING_R = 50 / Math.PI;

/**
 * The square a ring is drawn in, a unit wider than 36 on every side: the radius alone leaves under 2 units for the
 * stroke outside it, and the donut's thicker stroke and the pace tick reach past that.
 */
const RING_BOX = '-1 -1 38 38';

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  return node;
}

/** An arc of the ring from `start` for `length`, both in percent of the way round from the top. */
const arc = (className: string, start: number, length: number): SVGCircleElement =>
  svg('circle', {
    class: className,
    cx: 18,
    cy: 18,
    r: RING_R,
    'stroke-dasharray': `${round(length)} ${round(100 - length)}`,
    'stroke-dashoffset': round(25 - start),
  });

const round = (n: number): number => Math.round(n * 100) / 100;

/** The point `percent` of the way round a circle of radius `r` from the top, clockwise. */
function around(percent: number, r: number): [number, number] {
  const angle = (percent / 100) * 2 * Math.PI;
  return [18 + r * Math.sin(angle), 18 - r * Math.cos(angle)];
}

/** claude.ai's own usage page, with the same limits as `/usage`, counted across every session and device. */
const CLAUDE_USAGE_URL = 'https://claude.ai/settings/usage';

/** The Plan usage card, ending in a button that opens claude.ai's usage page, for the figures straight from Claude. */
const planUsageCard = (...children: Node[]): HTMLElement =>
  card(
    'Plan usage',
    ...children,
    endActions(
      plain('Open in Claude', () => void chrome.tabs.create({ url: CLAUDE_USAGE_URL }), "claude.ai's usage page, with the limits counted across every session"),
    ),
  );

const dayFigures = (tokens: number, costUsd: number): string => `${formatTokens(tokens)} tokens${costUsd > 0 ? ` · ~${formatUsd(costUsd)}` : ''}`;

/** The plan's session and weekly limits, as `/usage` shows them, from what claude last told a workspace's status line. */
export function planCard(s: SystemSnapshot): HTMLElement {
  const now = Date.parse(s.takenAt);
  const { limits, updatedAt } = s.plan;
  if (!limits.length) {
    return planUsageCard(
      el(
        'p',
        'No figures yet. claude reports them to a workspace after its first reply, for Pro and Max plans, so open a workspace and send a message. Sessions started outside this app are not counted.',
        'settings-note',
      ),
    );
  }
  const meters = limits.map((limit) => {
    // claude's own /usage stops at 100%; the status line can report a little past it.
    const used = Math.min(100, Math.round(limit.percent));
    const level = used >= 90 ? ' bad' : used >= 70 ? ' warn' : '';
    const line = el('div', '', 'plan-limit');
    const ring = el('div', '', `plan-meter${level}`);
    ring.setAttribute('role', 'progressbar');
    ring.setAttribute('aria-label', limit.label);
    ring.setAttribute('aria-valuenow', String(used));
    const chart = svg('svg', { class: 'plan-ring', viewBox: RING_BOX, 'aria-hidden': 'true' });
    chart.append(svg('circle', { class: 'plan-meter-track', cx: 18, cy: 18, r: RING_R }), arc('plan-meter-fill', 0, Math.min(100, limit.percent)));
    const pace = planPace(limit, now);
    if (pace) {
      // A short stroke across the ring where an even pace would be by now.
      const [x1, y1] = around(pace.expectedPercent, RING_R - 2.8);
      const [x2, y2] = around(pace.expectedPercent, RING_R + 2.8);
      const tick = svg('line', { class: 'plan-meter-pace', x1, y1, x2, y2 });
      hoverTip(tick, `Even pace: ${Math.round(pace.expectedPercent)}% by now`);
      chart.append(tick);
    }
    const figure = el('span', '', 'plan-limit-percent');
    figure.append(el('strong', `${used}%`), document.createTextNode(' used'));
    ring.append(chart, figure);
    const reset = resetLabel(limit.resetsAt, now);
    const { spend } = limit;
    line.append(
      ring,
      el('div', limit.label, 'plan-limit-label'),
      el('div', spend ? `${formatUsd(spend.usedUsd)} / ${formatUsd(spend.limitUsd)} spent (${spend.period}) · ${reset}` : reset, 'plan-limit-reset'),
    );
    if (pace?.hitsAt) line.append(el('div', `At this pace you'll hit the limit ${hitLabel(pace.hitsAt, now)}, before it resets`, 'plan-limit-pace'));
    return line;
  });
  const rings = el('div', '', 'plan-rings');
  rings.append(...meters);
  const age = updatedAt ? Math.max(0, Math.round((now - Date.parse(updatedAt)) / 60_000)) : null;
  return planUsageCard(
    rings,
    el(
      'p',
      `${age === null ? '' : age < 1 ? 'Reported just now. ' : `Reported ${age < 60 ? `${age}m` : `${Math.floor(age / 60)}h`} ago. `}Updates as workspaces reply; sessions started outside this app are not counted.`,
      'settings-note',
    ),
  );
}

/**
 * A donut of the range's cost (or tokens when nothing is priced) by workspace, with the rest folded into one slice,
 * and beside it a legend with each one's figure. Colours go by rank, so the costliest workspace is always the first.
 */
function workspaceSplit(s: SystemSnapshot, days: number): HTMLElement | null {
  const shares = summarizeWorkspaces(s.usage.workspaces ?? [], s.usage.daily, days);
  if (shares.length < 2) return null;
  const byCost = shares.some((w) => w.costUsd > 0);
  const weight = (w: { tokens: number; costUsd: number }) => (byCost ? w.costUsd : w.tokens);
  const total = shares.reduce((sum, w) => sum + weight(w), 0);
  const shown = shares.slice(0, WORKSPACE_ROWS).map((w, i) => ({ label: w.name, slice: `s${i + 1}`, ...w }));
  const rest = shares.slice(WORKSPACE_ROWS);
  if (rest.length) {
    const tokens = rest.reduce((sum, w) => sum + w.tokens, 0);
    const costUsd = rest.reduce((sum, w) => sum + w.costUsd, 0);
    shown.push({ id: '', name: '', label: `${rest.length} more`, slice: 'rest', tokens, costUsd });
  }
  const chart = svg('svg', { class: 'usage-donut-chart', viewBox: RING_BOX, role: 'img', 'aria-label': 'Usage by workspace' });
  const list = el('div', '', 'usage-split');
  list.setAttribute('role', 'list');
  // A small gap between slices, in percent of the way round, so neighbours read as two.
  const gap = 0.8;
  let start = 0;
  for (const w of shown) {
    const share = total > 0 ? weight(w) / total : 0;
    const figure = `${byCost ? `~${formatUsd(w.costUsd)}` : formatTokens(w.tokens)} · ${Math.round(share * 100)}%`;
    const tip = `${w.label}\n${dayFigures(w.tokens, w.costUsd)} · ${Math.round(share * 100)}%`;
    // A slice with any use shows a sliver, so it is not mistaken for nothing.
    const length = weight(w) > 0 ? Math.max(1, share * 100 - gap) : 0;
    if (length > 0) {
      const slice = arc(`usage-slice ${w.slice}`, start, length);
      hoverTip(slice, tip);
      chart.append(slice);
    }
    start += share * 100;
    const line = el('div', '', 'usage-split-row');
    line.setAttribute('role', 'listitem');
    hoverTip(line, tip);
    line.append(el('span', '', `usage-swatch ${w.slice}`), el('span', w.label, 'usage-split-name'), el('span', figure, 'usage-split-figure'));
    list.append(line);
  }
  const donut = el('div', '', 'usage-donut');
  const ring = el('div', '', 'usage-donut-ring');
  ring.append(chart, el('span', byCost ? `~${formatUsd(total)}` : formatTokens(total), 'usage-donut-total'));
  donut.append(ring, list);
  return donut;
}

/** The averages as a line over the bars, one point at the middle of each, on the same scale as the bars. */
function trendLine(average: readonly number[], bars: number, peak: number): SVGSVGElement {
  const chart = document.createElementNS(SVG, 'svg');
  chart.setAttribute('class', 'usage-trend');
  chart.setAttribute('viewBox', '0 0 100 100');
  chart.setAttribute('preserveAspectRatio', 'none');
  chart.setAttribute('aria-hidden', 'true');
  const line = document.createElementNS(SVG, 'polyline');
  line.setAttribute('points', average.map((v, i) => `${(((i + 0.5) / bars) * 100).toFixed(2)},${(100 - (v / peak) * 100).toFixed(2)}`).join(' '));
  chart.append(line);
  return chart;
}

export function usageCard(s: SystemSnapshot, usageRange: UsageRangeId, onRange: (id: UsageRangeId) => void): HTMLElement {
  const range = USAGE_RANGES.find((r) => r.id === usageRange) ?? USAGE_RANGES[2];
  const summary = summarizeUsage(s.usage.daily, range.days);
  // Today is drawn by hour. An older helper sends no hours, and then one bar is no chart, so it is drawn against its week.
  const hourly = range.days === 1 && s.usage.hourly?.length === 24 ? s.usage.hourly : null;
  const nowHour = new Date(s.takenAt).getHours();
  const days = s.usage.daily.slice(-(range.days === 1 ? 7 : range.days));
  const bars = hourly
    ? hourly.map((h) => ({
        label: `${String(h.hour).padStart(2, '0')}:00`,
        tokens: h.tokens,
        costUsd: h.costUsd,
        state: h.hour === nowHour ? 'now' : h.hour > nowHour ? 'context' : '',
      }))
    : days.map((d, i) => ({
        label: d.day,
        tokens: d.tokens,
        costUsd: d.costUsd,
        state: i === days.length - 1 ? 'now' : i < days.length - range.days ? 'context' : '',
      }));
  const peak = Math.max(1, ...bars.map((b) => b.tokens));
  // The hours still to come hold no use yet, and averaging them in would drag the line down to nothing.
  const counted = hourly ? bars.slice(0, nowHour + 1) : bars;
  const average = movingAverage(
    counted.map((b) => b.tokens),
    TREND_WINDOW,
  );
  const chart = el('div', '', `usage-chart${bars.length > 14 ? ' dense' : ''}`);
  for (const [index, { label, tokens, costUsd, state }] of bars.entries()) {
    const bar = el('div', '', `usage-bar${state ? ` ${state}` : ''}`);
    const fill = el('span', '', 'usage-fill');
    // An hour or day with any use shows a sliver, so it is not mistaken for a quiet one.
    fill.style.height = `${tokens > 0 ? Math.max(4, (tokens / peak) * 100) : 0}%`;
    const trendNote = average[index] === undefined ? '' : `\n${TREND_WINDOW}-${hourly ? 'hour' : 'day'} average ${formatTokens(Math.round(average[index]))}`;
    // Against the fill, so the tip sits at the top of the bar rather than the top of the chart.
    hoverTip(bar, `${label}\n${dayFigures(tokens, costUsd)}${trendNote}`, '.usage-fill');
    bar.setAttribute('aria-label', `${label}: ${dayFigures(tokens, costUsd)}`);
    bar.append(fill);
    chart.append(bar);
  }
  if (average.length > 1) chart.append(trendLine(average, bars.length, peak));
  const axis = el('div', '', 'usage-axis');
  axis.append(
    el('span', hourly ? '00:00' : shortDay(days[0].day)),
    el('span', `peak ${formatTokens(peak > 1 ? peak : 0)}`),
    el('span', hourly ? '23:00' : 'today'),
  );

  const change = usageChange(summary, summary.previous);
  const headline = el('div', '', 'usage-headline');
  headline.append(el('span', `~${formatUsd(summary.costUsd)}`, 'usage-cost'), el('span', `${formatTokens(summary.tokens)} tokens`, 'usage-tokens'));
  if (change) headline.append(el('span', `${change} vs ${previousLabel(range.days)}`, 'usage-change'));

  const rows: HTMLElement[] = [];
  if (summary.tokens === 0 && summary.costUsd === 0) {
    rows.push(el('p', `No usage ${range.days === 1 ? 'today' : `in the last ${range.days} days`}.`, 'settings-note'));
  } else {
    if (range.days > 1) {
      rows.push(
        row('Per day', dayFigures(Math.round(summary.tokens / range.days), summary.costUsd / range.days), `Averaged over all ${range.days} days`),
        row('Active days', `${summary.activeDays} of ${range.days}`),
      );
      if (summary.busiest) rows.push(row('Busiest day', `${shortDay(summary.busiest.day)} · ${dayFigures(summary.busiest.tokens, summary.busiest.costUsd)}`));
    }
    const outputShare = summary.tokens > 0 ? ` (${Math.round((summary.output / summary.tokens) * 100)}% of new work)` : '';
    rows.push(
      row('Output', `${formatTokens(summary.output)} tokens${outputShare}`),
      row(
        'Cache reads',
        `${formatTokens(summary.cacheRead)} tokens`,
        'Input served from the prompt cache. It repeats earlier input, so it is not counted in the totals above.',
      ),
    );
    if (summary.models.length) {
      const total = summary.costUsd > 0 ? summary.costUsd : summary.tokens;
      const lines = summary.models.slice(0, MODEL_ROWS).map((m) => {
        const share = total > 0 ? Math.round(((summary.costUsd > 0 ? m.costUsd : m.tokens) / total) * 100) : 0;
        const line = el('div', '', 'usage-model');
        line.append(el('span', m.model, 'usage-split-name'), el('span', `${dayFigures(m.tokens, m.costUsd)} · ${share}%`, 'usage-split-figure'));
        return line;
      });
      const more = summary.models.length - MODEL_ROWS;
      rows.push(stackedRow('By model', ...lines, ...(more > 0 ? [el('div', `+ ${more} more`, 'usage-split-figure')] : [])));
    }
  }

  const split = summary.tokens === 0 && summary.costUsd === 0 ? null : workspaceSplit(s, range.days);
  if (split) rows.push(el('div', 'By workspace', 'usage-split-title'), split);

  // A total reads like the foot of a bill: its label on one line, the amount at the far end.
  const total = (...args: Parameters<typeof row>): HTMLElement => {
    const line = row(...args);
    line.classList.add('kv-total');
    return line;
  };

  const rates = Object.entries(s.config.pricing)
    .map(([family, r]) => `${family} $${r.input}/$${r.output}`)
    .join(', ');
  return card(
    'Usage',
    segmented('Usage range', USAGE_RANGES, usageRange, onRange),
    headline,
    chart,
    axis,
    ...rows,
    total(
      'Since sessions began',
      `~${formatUsd(s.usage.costUsd)}${s.usage.counting ? ' (still counting…)' : ''}`,
      "Across each workspace's current claude session",
    ),
    ...(s.usage.unpriced.length
      ? [
          el(
            'p',
            `No rate for ${s.usage.unpriced.join(', ')}, so ${s.usage.unpriced.length === 1 ? 'it is' : 'they are'} missing from the cost. Add ${s.usage.unpriced.length === 1 ? 'it' : 'them'} under "pricing" in the config.`,
            'settings-note warn',
          ),
        ]
      : []),
    el('p', `Estimated at ${rates} per million tokens, input/output. Change them under "pricing" in the config.`, 'settings-note'),
  );
}
