import { reducedMotion, SLIDE_MS, slideFold } from '../ui/motion';

/** How long the pointer rests on the rail before it widens, so crossing it on the way elsewhere does nothing. */
export const PEEK_OPEN_MS = 100;
/** How long after the pointer leaves it narrows again, so slipping off its edge is forgiven. */
export const PEEK_CLOSE_MS = 100;
const FRAME_MS = 16;

/**
 * Widens the collapsed rail while the pointer is on it, as Chrome does its collapsed vertical tabs: `body` gets the class
 * `peek` beside `collapsed`, and the styles add each icon's name to its right, over the terminal, which keeps its size.
 * It slides shut with `peek-closing` added, still wide underneath, so a pointer that comes back meanwhile turns it round
 * where it is.
 *
 * Returns how the list itself is collapsed and opened for good, which is the same slide: collapsing puts the wide rail
 * where the list was and shuts it, and expanding widens the rail and puts the list in its place. The terminal takes its new
 * width once, at the start of one and the end of the other, rather than at every step between.
 */
export function installRailPeek(list: HTMLElement): (apply: () => void, collapsed: boolean) => void {
  const { classList } = document.body;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** When the rail has finished widening. */
  let wideAt = 0;
  /** The list is on its way open for good, whatever the pointer does. */
  let opening = false;

  const stop = (): void => {
    clearTimeout(timer);
    timer = undefined;
  };
  /** A menu opened from the list, or text being typed in it, keeps it wide though the pointer is elsewhere. */
  const inUse = (): boolean => {
    const focused = document.activeElement;
    return document.querySelector('.ctx-menu') !== null || (list.contains(focused) && focused!.matches('input, textarea, select'));
  };
  const end = (): void => classList.remove('peek', 'peek-closing');
  /**
   * Runs `then` once the rail has slid, `ms` from now or later: redrawing the terminal at its new width can hold up the
   * frames the slide is drawn in, and ending it early would have the terminal resized at every step of the rest.
   */
  const afterSlide = (then: () => void, ms: number): void => {
    timer = setTimeout(() => (list.getAnimations?.().length ? afterSlide(then, FRAME_MS) : then()), ms);
  };
  const widen = (): void => {
    if (classList.contains('peek') && !classList.contains('peek-closing')) return;
    classList.remove('peek-closing');
    classList.add('peek');
    wideAt = performance.now() + (reducedMotion() ? 0 : SLIDE_MS);
  };
  const slideShut = (): void => {
    classList.add('peek-closing');
    afterSlide(end, SLIDE_MS);
  };
  const closeSoon = (): void => {
    stop();
    timer = setTimeout(() => (inUse() ? closeSoon() : slideShut()), PEEK_CLOSE_MS);
  };

  list.addEventListener('pointerenter', (event) => {
    if (opening) return;
    stop();
    if (classList.contains('peek')) widen();
    if (event.pointerType === 'touch') return;
    timer = setTimeout(() => classList.contains('collapsed') && widen(), PEEK_OPEN_MS);
  });
  list.addEventListener('pointerleave', () => {
    // Already on its way: its edge passing under the pointer is not the pointer leaving.
    if (opening || classList.contains('peek-closing')) return;
    if (classList.contains('peek')) closeSoon();
    else stop();
  });

  // New workspace sits at the rail's foot but under the list's rows: far enough apart, with the sections between, that it
  // fades in where it goes rather than crossing them, so it is a different thing to slide in each.
  const place = (collapsed: boolean): void => {
    const add = list.querySelector<HTMLElement>('#new');
    if (add) add.dataset.flip = collapsed ? 'new:rail' : 'new';
  };

  return (apply, collapsed) => {
    stop();
    opening = false;
    if (reducedMotion()) {
      end();
      apply();
      return;
    }
    if (collapsed) {
      slideFold(() => {
        apply();
        place(true);
        classList.add('peek');
      });
      // The wide rail has to have been laid out for its width to have somewhere to slide from.
      void list.offsetWidth;
      slideShut();
      return;
    }
    widen();
    opening = true;
    const open = (): void => {
      opening = false;
      place(true);
      slideFold(() => {
        end();
        apply();
        place(false);
      });
    };
    // Under the pointer it is wide already, so it opens at once.
    const left = wideAt - performance.now();
    if (left > 0) afterSlide(open, left);
    else open();
  };
}
