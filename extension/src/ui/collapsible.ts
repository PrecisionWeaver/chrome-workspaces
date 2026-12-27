import { slideFold } from './motion';

/**
 * Makes `toggle` collapse and expand `section` (the `collapsed` class), remembers the choice under `storageKey` in
 * `chrome.storage.local`, and keeps the button's `aria-expanded` and its "Collapse …" / "Expand …" label true. The
 * noun for the label is what follows "Collapse " in the button's own `aria-label`. `onChange` runs after a change and
 * once the saved state has been applied. A click anywhere on `header` that is not on one of its own controls works the
 * toggle too, so the title folds the section as the caret does. `animate` is handed the change to make, to show it
 * happening; the saved state is applied without it. Returns what the toggle does, for opening the section from elsewhere.
 */
export function collapsible(options: {
  section: HTMLElement;
  toggle: HTMLElement;
  storageKey: string;
  header?: HTMLElement;
  onChange?: (collapsed: boolean) => void;
  animate?: (apply: () => void, collapsed: boolean) => void;
}): (collapsed: boolean) => void {
  const { section, toggle, storageKey, header, onChange, animate = slideFold } = options;
  const noun = (toggle.getAttribute('aria-label') ?? '').replace(/^(Collapse|Expand) /, '');
  // Kept apart from the class, which an animation may put off until it ends.
  let isCollapsed = section.classList.contains('collapsed');
  const apply = (): void => {
    section.classList.toggle('collapsed', isCollapsed);
    toggle.setAttribute('aria-expanded', String(!isCollapsed));
    const label = `${isCollapsed ? 'Expand' : 'Collapse'} ${noun}`;
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
  };
  const change = (collapsed: boolean): void => {
    isCollapsed = collapsed;
    animate(apply, collapsed);
    void chrome.storage.local.set({ [storageKey]: collapsed });
    onChange?.(collapsed);
  };
  apply();
  toggle.addEventListener('click', () => change(!isCollapsed));
  header?.addEventListener('click', (event) => {
    if (!(event.target as Element).closest('button, input, a, select, textarea')) toggle.click();
  });
  void chrome.storage.local.get(storageKey).then((saved) => {
    isCollapsed = saved[storageKey] === true;
    apply();
    onChange?.(isCollapsed);
  });
  return change;
}

/** Opens and folds a `<details>` as every other accordion does, in place of the browser's own jump. `key` tells it from the others in view. */
export function foldDetails(details: HTMLDetailsElement, key: string): void {
  details.dataset.flip = key;
  const [summary, ...body] = details.children as Iterable<Element> as Iterable<HTMLElement>;
  for (const [i, node] of body.entries()) node.dataset.flip = `${key}:${i}`;
  summary?.addEventListener('click', (event) => {
    event.preventDefault();
    slideFold(() => (details.open = !details.open));
  });
}
