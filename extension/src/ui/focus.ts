const matches = (node: HTMLElement, key: string): boolean => node.dataset.focus === key || node.dataset.id === key;

/**
 * Runs a redraw of `root` and puts keyboard focus back on the element that had it. A view that redraws on a
 * timer or on every status change would otherwise drop focus from a button between two presses, so a two-click
 * confirm could not be finished from the keyboard. Elements are found again by `data-focus` (or `data-id`).
 */
export function keepFocus(root: HTMLElement, redraw: () => void): void {
  const active = document.activeElement;
  const key = active instanceof HTMLElement && root.contains(active) ? (active.dataset.focus ?? active.dataset.id) : undefined;
  // A field being typed in keeps its caret, so a redraw mid-word does not move it.
  const caret = isTextField(active) ? [active.selectionStart, active.selectionEnd] : null;
  redraw();
  if (!key) return;
  const next = [...root.querySelectorAll<HTMLElement>('[data-focus], [data-id]')].find((node) => matches(node, key));
  next?.focus();
  if (caret && isTextField(next) && caret[0] !== null && caret[1] !== null) next.setSelectionRange(caret[0], caret[1]);
}

/** Whether `node` is a box text is typed in, where Alt with an arrow already moves the caret. */
export const isTextField = (node: unknown): node is HTMLInputElement | HTMLTextAreaElement =>
  node instanceof HTMLTextAreaElement || (node instanceof HTMLInputElement && ['text', 'search', 'url', ''].includes(node.type));
