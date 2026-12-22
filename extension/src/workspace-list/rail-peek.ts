/** How long the pointer rests on the rail before it widens, so crossing it on the way elsewhere does nothing. */
export const PEEK_OPEN_MS = 200;
/** How long after the pointer leaves it narrows again, so slipping off its edge is forgiven. */
export const PEEK_CLOSE_MS = 250;

/**
 * Widens the collapsed rail while the pointer is on it, as Chrome does its collapsed vertical tabs: `body` gets the class
 * `peek` beside `collapsed`, and the styles add each icon's name to its right, over the terminal, which keeps its size.
 * `toggle` still opens the list for good.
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
  const closeSoon = (): void => {
    stop();
    timer = setTimeout(() => (inUse() ? closeSoon() : classList.remove('peek')), PEEK_CLOSE_MS);
  };

  list.addEventListener('pointerenter', (event) => {
    stop();
    if (event.pointerType === 'touch') return;
    timer = setTimeout(() => classList.toggle('peek', classList.contains('collapsed')), PEEK_OPEN_MS);
  });
  list.addEventListener('pointerleave', () => (classList.contains('peek') ? closeSoon() : stop()));
  // Opened for good, or just collapsed: either way it is not widened until the pointer comes back.
  toggle.addEventListener('click', () => {
    stop();
    classList.remove('peek');
  });
}
