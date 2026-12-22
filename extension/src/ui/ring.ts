export const SVG = 'http://www.w3.org/2000/svg';

/** A ring's radius about the centre of a 36-unit square: its circumference is 100, so a dash length is a percentage. */
export const RING_R = 50 / Math.PI;

/**
 * The square a ring is drawn in, a unit wider than 36 on every side: the radius alone leaves under 2 units for the
 * stroke outside it, and the donut's thicker stroke and the pace tick reach past that.
 */
export const RING_BOX = '-1 -1 38 38';

export function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  return node;
}

/** An arc of the ring from `start` for `length`, both in percent of the way round from the top. */
export const arc = (className: string, start: number, length: number): SVGCircleElement =>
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
export function around(percent: number, r: number): [number, number] {
  const angle = (percent / 100) * 2 * Math.PI;
  return [18 + r * Math.sin(angle), 18 - r * Math.cos(angle)];
}

/** The whole ring, for an arc to be drawn over. */
export const track = (className: string): SVGCircleElement => svg('circle', { class: className, cx: 18, cy: 18, r: RING_R });

/** A thin ring filled to `percent` (stopped at full), to go round the figure it draws, which is what a screen reader reads. Its square fits the stroke closely. */
export function miniRing(percent: number): SVGSVGElement {
  const ring = svg('svg', { class: 'mini-ring', viewBox: '1 1 34 34', 'aria-hidden': 'true' });
  ring.append(track('mini-ring-track'), arc('mini-ring-fill', 0, Math.max(0, Math.min(100, percent))));
  return ring;
}
