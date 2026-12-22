const NS = 'http://www.w3.org/2000/svg';
const WIDTH = 60;
const HEIGHT = 16;

/** Fewer points make a dot, not a trend. */
export const MIN_POINTS = 3;

/** A series as polyline points, scaled between its own lowest and highest so a leak shows whatever the base. */
function points(values: readonly number[]): string {
  const low = Math.min(...values);
  const span = Math.max(...values) - low;
  return values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * WIDTH;
      // A flat series sits mid-height rather than on the floor.
      const y = span === 0 ? HEIGHT / 2 : HEIGHT - 1 - ((v - low) / span) * (HEIGHT - 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

/**
 * Memory and CPU, oldest first, as two lines in one small chart. The units differ, so each line is scaled to its own
 * range: the chart shows how each moved, not how they compare. Null while there are too few samples to show a trend.
 */
export function resourceChart(memory: readonly number[], cpu: readonly number[], className = ''): SVGSVGElement | null {
  if (memory.length < MIN_POINTS || cpu.length < MIN_POINTS || memory.length !== cpu.length) return null;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${WIDTH} ${HEIGHT}`);
  svg.setAttribute('width', String(WIDTH));
  svg.setAttribute('height', String(HEIGHT));
  svg.setAttribute('class', `resource-chart ${className}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  // CPU first, so the memory line (the one with the amber warning) is drawn over it.
  for (const [name, values] of [
    ['cpu', cpu],
    ['mem', memory],
  ] as const) {
    const line = document.createElementNS(NS, 'polyline');
    line.setAttribute('class', name);
    line.setAttribute('points', points(values));
    line.setAttribute('fill', 'none');
    line.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.append(line);
  }
  return svg;
}

const TREND_WIDTH = 36;
const TREND_HEIGHT = 10;
/** The least a trend's height stands for, as a share of its peak, so a total that only jitters is drawn near flat. */
const TREND_MIN_SPAN = 0.1;

/** One series, oldest first, as a line over a soft fill, small enough to sit under its figure. Null while there are too few samples to show a trend. */
export function trend(values: readonly number[]): SVGSVGElement | null {
  if (values.length < MIN_POINTS) return null;
  const low = Math.min(...values);
  const high = Math.max(...values);
  const span = Math.max(high - low, high * TREND_MIN_SPAN) || 1;
  // Centred on what it covers, so a flat series sits mid-height.
  const floor = (low + high - span) / 2;
  const line = values
    .map((v, i) => `${((i / (values.length - 1)) * TREND_WIDTH).toFixed(1)},${(TREND_HEIGHT - 1 - ((v - floor) / span) * (TREND_HEIGHT - 2)).toFixed(1)}`)
    .join(' ');
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${TREND_WIDTH} ${TREND_HEIGHT}`);
  svg.setAttribute('class', 'trend');
  svg.setAttribute('aria-hidden', 'true');
  for (const [tag, name, points] of [
    ['polygon', 'trend-area', `0,${TREND_HEIGHT} ${line} ${TREND_WIDTH},${TREND_HEIGHT}`],
    ['polyline', 'trend-line', line],
  ] as const) {
    const shape = document.createElementNS(NS, tag);
    shape.setAttribute('class', name);
    shape.setAttribute('points', points);
    svg.append(shape);
  }
  return svg;
}

/** A faint flat line where a trend will be, so its place does not look broken while the first samples are collected. */
export function trendPending(): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${TREND_WIDTH} ${TREND_HEIGHT}`);
  svg.setAttribute('class', 'trend pending');
  svg.setAttribute('aria-hidden', 'true');
  const line = document.createElementNS(NS, 'polyline');
  line.setAttribute('class', 'trend-line');
  line.setAttribute('points', `0,${TREND_HEIGHT - 1} ${TREND_WIDTH},${TREND_HEIGHT - 1}`);
  svg.append(line);
  return svg;
}

/** The least percent the top of the cores' lines stands for, so an idle Mac's flickers stay near the floor. */
const CORES_MIN_TOP = 50;

/**
 * How busy the cores have been: a full line for their average, and a faint one for the busiest of them, which shows one
 * working flat out that the average hides. A line to each is a scribble at this size. `readings` are oldest first, each
 * a percent for every core. Null while there are too few to show a trend.
 */
export function coreLines(readings: readonly (readonly number[])[]): SVGSVGElement | null {
  if (readings.length < MIN_POINTS) return null;
  const top = Math.max(CORES_MIN_TOP, ...readings.flat());
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${TREND_WIDTH} ${TREND_HEIGHT}`);
  svg.setAttribute('class', 'trend');
  svg.setAttribute('aria-hidden', 'true');
  const line = (className: string, values: readonly number[]) => {
    const node = document.createElementNS(NS, 'polyline');
    node.setAttribute('class', className);
    node.setAttribute(
      'points',
      values
        .map((v, i) => `${((i / (values.length - 1)) * TREND_WIDTH).toFixed(1)},${(TREND_HEIGHT - 1 - (v / top) * (TREND_HEIGHT - 2)).toFixed(1)}`)
        .join(' '),
    );
    return node;
  };
  const busiest = readings.map((reading) => Math.max(...reading));
  const average = readings.map((reading) => reading.reduce((sum, v) => sum + v, 0) / reading.length);
  svg.append(line('busiest-line', busiest), line('trend-line', average));
  return svg;
}
