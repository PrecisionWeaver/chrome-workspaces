import { el } from '../ui/dom';

/** Narrowest a card column may be, and the gap between columns; as many columns fit as the body is wide enough for, up to three. */
const COLUMN_MIN = 340;
const COLUMN_GAP = 12;
const MAX_COLUMNS = 3;

export function columnCountFor(width: number): number {
  const fit = Math.floor((width + COLUMN_GAP) / (COLUMN_MIN + COLUMN_GAP));
  return Math.min(MAX_COLUMNS, Math.max(1, fit));
}

/** Cards that need doing something about span the width above the columns when there are several. */
const FULL_WIDTH = ['Getting started', 'Needs attention'];

/**
 * The cards that lead each column, by how many columns there are: Plan usage sits under Usage in one and two columns,
 * and heads the third when there are three. In one column the list is the whole page, in this order.
 */
const LEADING: Record<number, string[][]> = {
  1: [['Usage', 'Plan usage', 'Workspaces']],
  2: [['Usage', 'Plan usage'], ['Workspaces']],
  3: [['Usage'], ['Workspaces'], ['Plan usage']],
};

/** Cards kept directly under another, in whatever column it lands in. Pairs, not one long run: a run is dealt as one block, and would fill a column alone. */
const FOLLOWS: Record<string, string> = { 'Your sounds': 'Notifications', 'Keyboard shortcuts': 'Preferences' };

export interface CardLayout {
  /** Cards above the columns, across the full width. */
  top: HTMLElement[];
  columns: HTMLElement[][];
}

/**
 * Deals the cards into `count` columns. The cards that need attention go across the top (first, in one column), the leading
 * cards open the columns as `LEADING` says, and the rest are dealt to whichever column has the fewest cards or, given
 * `heightOf`, the least height, tallest first, which evens the columns out far better than taking them in order.
 * Each column is then put back in display order.
 */
export function layoutCards(cards: readonly HTMLElement[], count: number, heightOf?: (card: HTMLElement) => number): CardLayout {
  const key = (card: HTMLElement) => card.dataset.key ?? '';
  const top = cards.filter((card) => FULL_WIDTH.includes(key(card)));
  const rest = cards.filter((card) => !FULL_WIDTH.includes(key(card)));
  const lead = (LEADING[Math.min(count, 3)] ?? LEADING[3]).map((names) => names.flatMap((name) => rest.filter((card) => key(card) === name)));
  const led = new Set(lead.flat());
  // A card that follows another is dealt with it, as one block, and only when what it follows is there.
  const leaderOf = (card: HTMLElement) => rest.find((other) => key(other) === FOLLOWS[key(card)]);
  const followers = rest.filter((card) => !led.has(card) && leaderOf(card));
  const others = rest.filter((card) => !led.has(card) && !followers.includes(card));
  const after = (card: HTMLElement) => followers.filter((follower) => leaderOf(follower) === card);
  const withFollowers = (cards: HTMLElement[]) => cards.flatMap((card) => [card, ...after(card)]);
  const ordered = withFollowers([...lead.flat(), ...others]);
  // One column is the same order top to bottom, so what leads the columns still leads the page on a narrow panel.
  if (count <= 1) return { top: [], columns: [[...top, ...ordered]] };

  // A leading column that has nothing to hold is skipped, so the cards that are there open the first columns.
  const columns: HTMLElement[][] = lead.filter((column) => column.length > 0).map(withFollowers);
  while (columns.length < count) columns.push([]);
  const height = (card: HTMLElement) => [card, ...after(card)].reduce((sum, c) => sum + (heightOf?.(c) ?? 0), 0);
  const totals = columns.map((column) => column.reduce((sum, card) => sum + height(card), 0));
  const shortest = () => (heightOf ? totals.indexOf(Math.min(...totals)) : columns.findIndex((c) => c.length === Math.min(...columns.map((x) => x.length))));
  for (const card of heightOf ? [...others].sort((a, b) => height(b) - height(a)) : others) {
    const at = shortest();
    columns[at].push(card, ...after(card));
    totals[at] += height(card);
  }
  for (const column of columns) column.sort((a, b) => ordered.indexOf(a) - ordered.indexOf(b));
  return { top, columns };
}

/**
 * What a filter or a search leaves, across the rows instead: the first card in the first column, the next beside it, in
 * the order one column has them. Nothing leads or follows, which would stack a few results on one side, and there are no
 * more columns than cards, so a row of them takes the whole width.
 */
export function flowCards(cards: readonly HTMLElement[], count: number): CardLayout {
  const columns: HTMLElement[][] = Array.from({ length: Math.max(1, Math.min(count, cards.length)) }, () => []);
  for (const [i, card] of layoutCards(cards, 1).columns.flat().entries()) columns[i % columns.length]!.push(card);
  return { top: [], columns };
}

/** The layout a previous one chose, as the key of each card in each column, applied to the cards of this refresh. */
export function keysOf(layout: CardLayout): string[][] {
  return layout.columns.map((column) => column.map((card) => card.dataset.key ?? ''));
}

export function layoutFromKeys(cards: readonly HTMLElement[], keys: readonly (readonly string[])[]): CardLayout {
  const byKey = new Map(cards.map((card) => [card.dataset.key ?? '', card]));
  return {
    top: cards.filter((card) => FULL_WIDTH.includes(card.dataset.key ?? '')),
    columns: keys.map((column) => column.flatMap((key) => byKey.get(key) ?? [])),
  };
}

/** Puts the layout's groups in `grid`; the held card is not moved, so its open dropdown survives. */
export function placeCards(grid: HTMLElement, layout: CardLayout, held: HTMLElement | null): void {
  const groups = [
    ...(layout.top.length ? [{ cls: 'settings-top', cards: layout.top }] : []),
    ...layout.columns.map((c) => ({ cls: 'settings-column', cards: c })),
  ];
  const holder = held?.parentElement;
  const heldAt = held ? groups.findIndex((g) => g.cards.some((card) => card.dataset.key === held.dataset.key)) : -1;
  // The same layout as last time, so the held card can stay where it is; a different one has to move it.
  const same = holder != null && heldAt >= 0 && grid.children.length === groups.length && grid.children[heldAt] === holder;
  if (held && same) {
    groups.forEach((g, i) => {
      const node = grid.children[i] as HTMLElement;
      if (node !== holder) {
        node.replaceChildren(...g.cards);
        return;
      }
      const at = g.cards.findIndex((card) => card.dataset.key === held.dataset.key);
      for (const child of [...node.children]) if (child !== held) child.remove();
      held.before(...g.cards.slice(0, at));
      held.after(...g.cards.slice(at + 1));
    });
    return;
  }
  grid.replaceChildren(
    ...groups.map((g) => {
      const node = el('div', '', g.cls);
      node.append(...g.cards);
      return node;
    }),
  );
}
