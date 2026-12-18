import { fuzzyRank } from '../../../shared/lib/fuzzy';
import { el } from './dom';

export interface PaletteItem {
  /** What the item is, shown as a small label and used to group results. */
  kind: string;
  label: string;
  /** Secondary text, e.g. a workspace's directory or a PR's author. */
  hint?: string;
  /** Part of the label to mark as what matched, `[start, end)`. */
  match?: [number, number];
  run(): void;
}

export interface Palette {
  readonly isOpen: boolean;
  open(): void;
  close(): void;
  /**
   * Shows results found elsewhere (the helper's search, say) under a heading after the ones the palette matched
   * itself, unfiltered. Dropped unless the palette is open and `query` is still what is typed, so a late answer for
   * an earlier search does not replace a newer one.
   */
  showGroup(title: string, query: string, items: PaletteItem[]): void;
}

const MAX_RESULTS = 60;

/** The label, with the matched part in a `mark` when there is one. */
function labelText(item: PaletteItem): HTMLElement {
  const label = el('span', '', 'palette-label');
  const [start, end] = item.match ?? [0, 0];
  if (end <= start) label.textContent = item.label;
  else label.append(item.label.slice(0, start), el('mark', item.label.slice(start, end)), item.label.slice(end));
  return label;
}

/**
 * A ⌘K box that filters everything the panel can do or open. `items` is read each time it opens; `onQuery` is told
 * each search as it is typed ('' when the palette opens or closes), for a caller that looks further and answers with `showGroup`.
 * `typed` makes items out of what is typed itself (a ticket key, say), shown first and not filtered again.
 */
export function createPalette(
  items: () => PaletteItem[],
  onClose: () => void,
  onQuery: (query: string) => void = () => {},
  typed: (query: string) => PaletteItem[] = () => [],
): Palette {
  const root = document.getElementById('palette') as HTMLElement;
  const input = document.getElementById('palette-input') as HTMLInputElement;
  const list = document.getElementById('palette-results') as HTMLUListElement;

  let all: PaletteItem[] = [];
  let group: { title: string; items: PaletteItem[] } | null = null;
  // What the rows show, in order: the palette's own matches, then the group's.
  let shown: PaletteItem[] = [];
  let rows: HTMLElement[] = [];
  let active = 0;
  let isOpen = false;

  function row(item: PaletteItem, index: number): HTMLElement {
    const li = el('li', '', `palette-row${index === active ? ' active' : ''}`);
    li.id = `palette-row-${index}`;
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', String(index === active));
    li.append(el('span', item.kind, 'palette-kind'), labelText(item));
    if (item.hint) li.append(el('span', item.hint, 'palette-hint'));
    li.addEventListener('mousemove', () => {
      if (active === index) return;
      active = index;
      highlight();
    });
    li.addEventListener('click', () => choose(index));
    return li;
  }

  function render(): void {
    const matched = [
      ...typed(input.value),
      ...fuzzyRank(input.value, all, (item) => `${item.label} ${item.kind}`)
        .slice(0, MAX_RESULTS)
        .map((r) => r.item),
    ];
    const extra = group?.items ?? [];
    shown = [...matched, ...extra];
    active = Math.min(active, Math.max(shown.length - 1, 0));
    rows = shown.map(row);
    // Redrawn whole, so the list is put back where it was scrolled to.
    const scrollTop = list.scrollTop;
    list.replaceChildren(...rows.slice(0, matched.length));
    if (extra.length > 0) {
      const heading = el('li', group?.title ?? '', 'palette-group');
      heading.setAttribute('role', 'presentation');
      list.append(heading, ...rows.slice(matched.length));
    }
    if (shown.length === 0) list.append(el('li', 'Nothing matches', 'palette-empty'));
    list.scrollTop = scrollTop;
    markActive();
  }

  /** Tells assistive technology which result is the highlighted one, since focus stays in the input. */
  function markActive(): void {
    if (shown.length === 0) input.removeAttribute('aria-activedescendant');
    else input.setAttribute('aria-activedescendant', `palette-row-${active}`);
  }

  function highlight(): void {
    rows.forEach((li, index) => {
      li.classList.toggle('active', index === active);
      li.setAttribute('aria-selected', String(index === active));
    });
    markActive();
    rows[active]?.scrollIntoView({ block: 'nearest' });
  }

  function choose(index: number): void {
    const item = shown[index];
    if (!item) return;
    close();
    item.run();
  }

  function open(): void {
    if (isOpen) return;
    isOpen = true;
    all = items();
    group = null;
    input.value = '';
    active = 0;
    root.hidden = false;
    render();
    input.focus();
    onQuery('');
  }

  function close(): void {
    if (!isOpen) return;
    isOpen = false;
    root.hidden = true;
    group = null;
    onQuery('');
    onClose();
  }

  function showGroup(title: string, query: string, found: PaletteItem[]): void {
    if (!isOpen || query.trim() !== input.value.trim()) return;
    group = { title, items: found };
    render();
  }

  input.addEventListener('input', () => {
    active = 0;
    // What was found for the last search does not answer this one.
    group = null;
    render();
    onQuery(input.value);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || (event.key === 'n' && event.ctrlKey)) active = Math.min(active + 1, shown.length - 1);
    else if (event.key === 'ArrowUp' || (event.key === 'p' && event.ctrlKey)) active = Math.max(active - 1, 0);
    else if (event.key === 'Enter') choose(active);
    else if (event.key === 'Escape') close();
    else return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key.startsWith('Arrow') || event.ctrlKey) highlight();
  });
  // Clicking the dimmed area outside the box dismisses it.
  root.addEventListener('mousedown', (event) => {
    if (event.target === root) close();
  });

  return {
    get isOpen() {
      return isOpen;
    },
    open,
    close,
    showGroup,
  };
}
