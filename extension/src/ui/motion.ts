const SLIDE_MS = 200;
const EASE = 'cubic-bezier(0.2, 0, 0, 1)';

// When the last slide ends; a redraw before then carries it on, so a poll landing mid-slide does not cut it short.
let slidingUntil = 0;

/** Whether the person has asked their system for less motion. */
export function reducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Whether a slide `slide` started is still under way. */
export function sliding(): boolean {
  return performance.now() < slidingUntil;
}

/**
 * Redraws `root` with `redraw`, then slides each element with a `data-flip` key from where the element with that key
 * was to where it is now, so a card that moved is seen moving though the redraw built it anew. `fresh` fades in a key
 * that was not there before; a redraw that carries a slide on leaves it off, so only the change asked for fades in.
 * With less motion asked for it only redraws.
 */
export function slide(root: HTMLElement, redraw: () => void, { fresh = true }: { fresh?: boolean } = {}): void {
  if (reducedMotion()) {
    redraw();
    return;
  }
  // Measured as seen, a slide under way included, so one carried on starts from where it had got to.
  const before = new Map<string, DOMRect>();
  for (const node of root.querySelectorAll<HTMLElement>('[data-flip]')) before.set(node.dataset.flip as string, node.getBoundingClientRect());
  redraw();
  slidingUntil = performance.now() + SLIDE_MS;
  for (const node of root.querySelectorAll<HTMLElement>('[data-flip]')) {
    if (typeof node.animate !== 'function') continue;
    const was = before.get(node.dataset.flip as string);
    if (!was) {
      if (fresh && before.size > 0) node.animate([{ opacity: 0, transform: 'translateY(-4px)' }, {}], { duration: SLIDE_MS, easing: EASE });
      continue;
    }
    const now = node.getBoundingClientRect();
    const dx = was.left - now.left;
    const dy = was.top - now.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
    node.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: SLIDE_MS, easing: EASE });
  }
}

/** Fades a page that has just been drawn in, for a switch between a view's pages. */
export function enter(node: HTMLElement): void {
  if (reducedMotion() || typeof node.animate !== 'function') return;
  node.animate([{ opacity: 0, transform: 'translateY(4px)' }, {}], { duration: 150, easing: EASE });
}
