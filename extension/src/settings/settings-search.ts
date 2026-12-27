/** The filters under the search, and the cards each leaves. What asks for attention is in none: it shows while there is no filter. */
export const FILTERS = {
  Usage: ['Usage', 'Plan usage'],
  Workspaces: ['Workspaces'],
  Preferences: ['Preferences', 'Keyboard shortcuts'],
  Notifications: ['Notifications', 'Your sounds'],
  System: ['Helper', 'Data', 'Configuration'],
} as const satisfies Record<string, readonly string[]>;
export type SettingsFilter = keyof typeof FILTERS;

/** The cards in `filter`, or all of them without one. */
export function filterCards(cards: readonly HTMLElement[], filter: SettingsFilter | null): HTMLElement[] {
  if (!filter) return [...cards];
  const keys: readonly string[] = FILTERS[filter];
  return cards.filter((card) => keys.includes(card.dataset.key ?? ''));
}

/** What a card is made of, one line of it each; the rest (a chart, a note, the buttons at its foot) goes with the card. */
const ROWS = '.kv, .pref, .notice, .session, .own-sounds > li';

/** What a node says, with a menu saying only what is picked: every sound menu lists every sound. */
function textOf(node: Node): string {
  if (node instanceof HTMLSelectElement) return node.selectedOptions[0]?.textContent ?? '';
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  return [...node.childNodes].map(textOf).join(' ');
}

/**
 * The cards that say every word of `query`, each cut down to the rows that do. A card's title counts for each of its
 * rows, so its name brings the whole card and `sounds chime` one sound; a card that matches only outside its rows stays whole.
 */
export function searchCards(cards: readonly HTMLElement[], query: string): HTMLElement[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...cards];
  return cards.filter((card) => {
    const title = card.dataset.key ?? '';
    const matches = (node: HTMLElement): boolean => {
      const text = `${title} ${textOf(node)}`.toLowerCase();
      return words.every((word) => text.includes(word));
    };
    const rows = [...card.querySelectorAll<HTMLElement>(ROWS)].filter((row) => !row.hidden && !row.parentElement?.closest(ROWS));
    const found = new Set(rows.filter(matches));
    for (const row of rows) row.hidden = found.size > 0 && !found.has(row);
    return found.size > 0 || matches(card);
  });
}
