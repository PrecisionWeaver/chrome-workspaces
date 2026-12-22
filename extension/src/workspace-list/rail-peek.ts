/** How long the pointer rests on the rail before it widens, so crossing it on the way elsewhere does nothing. */
export const PEEK_OPEN_MS = 100;
/** How long after the pointer leaves it narrows again, so slipping off its edge is forgiven. */
export const PEEK_CLOSE_MS = 100;
/** How long it takes to slide shut; the transition on `body.peek #list` takes as long. */
export const PEEK_SLIDE_MS = 180;

/**
 * Widens the collapsed rail while the pointer is on it, as Chrome does its collapsed vertical tabs: `body` gets the class
 * `peek` beside `collapsed`, and the styles add each icon's name to its right, over the terminal, which keeps its size.
 * It slides shut with `peek-closing` added, still wide underneath, so a pointer that comes back meanwhile turns it round
 * where it is. `toggle` still opens the list for good.
 */
export function installRailPeek(list: HTMLElement, toggle: HTMLElement): void {
  const { classList } = document.body;
  let timer: ReturnType<typeof setTimeout> | undefined;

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
  const slideShut = (): void => {
    classList.add('peek-closing');
    timer = setTimeout(end, PEEK_SLIDE_MS);
  };
  const closeSoon = (): void => {
    stop();
    timer = setTimeout(() => (inUse() ? closeSoon() : slideShut()), PEEK_CLOSE_MS);
  };

  list.addEventListener('pointerenter', (event) => {
    stop();
    classList.remove('peek-closing');
    if (event.pointerType === 'touch') return;
    timer = setTimeout(() => classList.toggle('peek', classList.contains('collapsed')), PEEK_OPEN_MS);
  });
  list.addEventListener('pointerleave', () => (classList.contains('peek') ? closeSoon() : stop()));
  // Opened for good, or just collapsed: either way it is not widened until the pointer comes back.
  toggle.addEventListener('click', () => {
    stop();
    end();
  });
}
