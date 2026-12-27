/** How long everything that opens, folds or moves takes, and how it eases; `--slide-ms` and `--slide-ease` in base.css are the same for the styles. */
export const SLIDE_MS = 200;
const EASE = 'cubic-bezier(0.2, 0, 0, 1)';

// When the last slide ends; a redraw before then carries it on, so a poll landing mid-slide does not cut it short.
let slidingUntil = 0;
// A redraw inside a slide's own redraw is part of it, not a slide to carry on.
let redrawing = false;
// The move each element is on, stopped before measuring where it now belongs.
const moves = new WeakMap<Element, Animation>();

/** Whether the person has asked their system for less motion. */
export function reducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Whether a slide `slide` started is still under way. */
export function sliding(): boolean {
  return performance.now() < slidingUntil;
}

/** Whether an element is drawn: one in a folded section or a closed `<details>` is not there to slide from. */
const shown = (node: HTMLElement): boolean => typeof node.checkVisibility !== 'function' || node.checkVisibility();

/** Whether a place is above or below the panel, where nobody sees a move. */
const offScreen = ({ top, bottom }: DOMRect): boolean => bottom < 0 || top > innerHeight;

const measure = (root: HTMLElement): [HTMLElement, DOMRect][] =>
  [...root.querySelectorAll<HTMLElement>('[data-flip]')].filter(shown).map((node) => [node, node.getBoundingClientRect()]);

/**
 * Redraws `root` with `redraw`, then slides each element with a `data-flip` key from where the element with that key
 * was to where it is now, so a card that moved is seen moving though the redraw built it anew. `fresh` fades in a key
 * that was not there before; a redraw that carries a slide on leaves it off, so only the change asked for fades in.
 * One that grew is uncovered as it does, so what it now holds is not drawn over what is still sliding out of its way.
 * With less motion asked for it only redraws.
 */
export function slide(root: HTMLElement, redraw: () => void, { fresh = true }: { fresh?: boolean } = {}): void {
  if (redrawing || reducedMotion()) {
    redraw();
    return;
  }
  // Measured as seen, a slide under way included, so one carried on starts from where it had got to.
  const before = new Map(measure(root).map(([node, rect]) => [node.dataset.flip as string, rect]));
  redrawing = true;
  try {
    redraw();
  } finally {
    redrawing = false;
  }
  slidingUntil = performance.now() + SLIDE_MS;
  for (const node of root.querySelectorAll('[data-flip]')) moves.get(node)?.cancel();
  const timing = { duration: SLIDE_MS, easing: EASE };
  const added = new Set<Element>();
  const moved = new Map<Element, { dx: number; dy: number }>();
  // All measured before any is animated, since moving an element moves what is in it.
  for (const [node, now] of measure(root)) {
    const parent = node.parentElement?.closest('[data-flip]');
    const was = before.get(node.dataset.flip as string);
    if (!was) {
      added.add(node);
      // What is inside something new comes in with it.
      if (fresh && before.size > 0 && !(parent && added.has(parent)) && !offScreen(now))
        node.animate?.([{ opacity: 0, transform: 'translateY(-4px)' }, {}], timing);
      continue;
    }
    const total = { dx: was.left - now.left, dy: was.top - now.top };
    moved.set(node, total);
    if (offScreen(was) && offScreen(now)) continue;
    // Less what the element it is in already carries it.
    const carried = (parent && moved.get(parent)) || { dx: 0, dy: 0 };
    const dx = total.dx - carried.dx;
    const dy = total.dy - carried.dy;
    if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) {
      const move = node.animate?.([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], timing);
      if (move) moves.set(node, move);
    }
    const grown = now.height - was.height;
    if (grown >= 1) node.animate?.([{ clipPath: `inset(-8px -8px ${grown}px)` }, { clipPath: 'inset(-8px -8px 0)' }], timing);
  }
}

/** Opens or folds something, whatever it is: what it holds fades in and everything after it slides to make room, as the archived workspaces do. */
export const slideFold = (redraw: () => void): void => slide(document.body, redraw);

/** A redraw nobody asked to see move, such as an answer to a poll: one landing mid-slide carries it on instead of cutting it short. */
export function carry(redraw: () => void): void {
  if (sliding()) slide(document.body, redraw, { fresh: false });
  else redraw();
}

/** Fades a page that has just been drawn in, for a switch between a view's pages. */
export function enter(node: HTMLElement): void {
  if (reducedMotion() || typeof node.animate !== 'function') return;
  node.animate([{ opacity: 0, transform: 'translateY(4px)' }, {}], { duration: 150, easing: EASE });
}
