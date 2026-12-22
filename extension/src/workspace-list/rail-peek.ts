/** How long the pointer rests on the rail before it widens, so crossing it on the way elsewhere does nothing. */
export const PEEK_OPEN_MS = 200;
/** How long after the pointer leaves the list closes again, so slipping off its edge is forgiven. */
export const PEEK_CLOSE_MS = 250;

/**
 * Shows the whole list, over the terminal rather than beside it, while the pointer is on the collapsed rail; the terminal
 * keeps its size. The list is still collapsed: `body` trades the class `collapsed` for `peek` until the pointer leaves,
 * so every style and view sees an open list, and `toggle` opens it for good. The rail's own buttons do not widen it,
 * since they would move from under the pointer.
 */
export function installRailPeek(list: HTMLElement, toggle: HTMLElement): void {
  const { classList } = document.body;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let opening = false;

  const stop = (): void => {
    clearTimeout(timer);
    timer = undefined;
    opening = false;
  };
  const close = (): void => {
    stop();
    if (!classList.contains('peek')) return;
    classList.remove('peek');
    classList.add('collapsed');
  };
  /** A menu opened from the list, or text being typed in it, keeps it open though the pointer is elsewhere. */
  const inUse = (): boolean => {
    const focused = document.activeElement;
    return document.querySelector('.ctx-menu') !== null || (list.contains(focused) && focused!.matches('input, textarea, select'));
  };
  const closeSoon = (): void => {
    stop();
    timer = setTimeout(() => (inUse() ? closeSoon() : close()), PEEK_CLOSE_MS);
  };

  list.addEventListener('pointerover', (event) => {
    if (event.pointerType === 'touch') return;
    if (classList.contains('peek')) return stop();
    if (!classList.contains('collapsed') || (event.target as Element).closest('#list-actions, #list-usage, #new')) return stop();
    if (opening) return;
    opening = true;
    timer = setTimeout(() => {
      stop();
      // It may have been opened for good meanwhile.
      if (!classList.contains('collapsed')) return;
      classList.replace('collapsed', 'peek');
    }, PEEK_OPEN_MS);
  });
  list.addEventListener('pointerleave', () => (classList.contains('peek') ? closeSoon() : stop()));
  // Ahead of the toggle's own listener, which reads `collapsed` to know which way to go.
  list.addEventListener('click', (event) => toggle.contains(event.target as Node) && close(), { capture: true });
}
