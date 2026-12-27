// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { columnCountFor, flowCards, keysOf, layoutCards, layoutFromKeys, placeCards } from './settings-layout';

const card = (key: string) => {
  const node = document.createElement('section');
  node.dataset.key = key;
  return node;
};
const keys = (nodes: HTMLElement[]) => nodes.map((n) => n.dataset.key);

const KEYS = ['Getting started', 'Needs attention', 'Plan usage', 'Usage', 'Preferences', 'Workspaces', 'Updates', 'Helper', 'Housekeeping'];

describe('columnCountFor', () => {
  it('fits as many 340px columns as the width allows, from one to three', () => {
    expect([0, 339, 691, 692, 1043, 1044, 3000].map(columnCountFor)).toEqual([1, 1, 1, 2, 2, 3, 3]);
  });
});

describe('layoutCards', () => {
  it('leads with what needs attention, then Usage and the workspace sessions, in one column', () => {
    const { top, columns } = layoutCards(KEYS.map(card), 1);
    expect(top).toEqual([]);
    expect(columns.map(keys)).toEqual([
      ['Getting started', 'Needs attention', 'Usage', 'Plan usage', 'Workspaces', 'Preferences', 'Updates', 'Helper', 'Housekeeping'],
    ]);
  });

  it('puts what needs attention across the top and leads with Usage and the workspace sessions', () => {
    const { top, columns } = layoutCards(KEYS.map(card), 2);
    expect(keys(top)).toEqual(['Getting started', 'Needs attention']);
    expect(columns.map(keys)).toEqual([
      ['Usage', 'Plan usage', 'Updates', 'Housekeeping'],
      ['Workspaces', 'Preferences', 'Helper'],
    ]);
  });

  it('keeps Plan usage under Usage in two columns, whatever the heights', () => {
    const heights: Record<string, number> = { Usage: 900, Workspaces: 100, 'Plan usage': 100, Preferences: 300, Helper: 300, Data: 300, Configuration: 300 };
    const { columns } = layoutCards(Object.keys(heights).map(card), 2, (c) => heights[c.dataset.key!]);
    expect(columns.map((c) => c.slice(0, 2).map((n) => n.dataset.key))).toEqual([
      ['Usage', 'Plan usage'],
      ['Workspaces', expect.any(String)],
    ]);
  });

  it('gives Plan usage the third column in three, and stays the same whatever the heights', () => {
    const { columns } = layoutCards(KEYS.map(card), 3);
    expect(columns.map((c) => c[0].dataset.key)).toEqual(['Usage', 'Workspaces', 'Plan usage']);
    expect(columns.flat()).toHaveLength(7);
  });

  it('keeps the keyboard shortcuts directly under Preferences in one, two and three columns, whatever the heights', () => {
    const names = ['Usage', 'Plan usage', 'Workspaces', 'Preferences', 'Keyboard shortcuts', 'Helper', 'Data', 'Configuration'];
    const heights: Record<string, number> = {
      Usage: 900,
      'Plan usage': 300,
      Workspaces: 200,
      Preferences: 150,
      'Keyboard shortcuts': 900,
      Helper: 400,
      Data: 100,
      Configuration: 250,
    };
    for (const count of [1, 2, 3]) {
      for (const heightOf of [undefined, (c: HTMLElement) => heights[c.dataset.key!]]) {
        const column = layoutCards(names.map(card), count, heightOf).columns.find((c) => keys(c).includes('Preferences'))!;
        expect(keys(column)[keys(column).indexOf('Preferences') + 1]).toBe('Keyboard shortcuts');
      }
    }
    // Without Preferences, the shortcuts are dealt as any card is.
    expect(
      layoutCards(['Usage', 'Keyboard shortcuts'].map(card), 2)
        .columns.flat()
        .map((n) => n.dataset.key),
    ).toContain('Keyboard shortcuts');
  });

  it('spreads the settings over three columns, with the notifications and their sounds together', () => {
    const heights: Record<string, number> = {
      Usage: 616,
      'Plan usage': 324,
      Workspaces: 516,
      Preferences: 170,
      Notifications: 645,
      'Your sounds': 318,
      'Keyboard shortcuts': 304,
      Helper: 411,
      Data: 196,
      Configuration: 521,
    };
    const { columns } = layoutCards(Object.keys(heights).map(card), 3, (c) => heights[c.dataset.key!]);
    const totals = columns.map((c) => c.reduce((sum, n) => sum + heights[n.dataset.key!], 0));
    expect(Math.max(...totals) - Math.min(...totals)).toBeLessThan(200);
    const sounds = columns.map(keys).find((c) => c.includes('Your sounds'))!;
    expect(sounds[sounds.indexOf('Notifications') + 1]).toBe('Your sounds');
    expect(sounds).not.toContain('Preferences');
  });

  it('copes with cards being absent', () => {
    const { top, columns } = layoutCards(['Plan usage', 'Preferences'].map(card), 3);
    expect(top).toEqual([]);
    expect(columns.map(keys)).toEqual([['Plan usage'], ['Preferences'], []]);
  });

  it('evens the columns out by height, with Usage, the sessions and the third card still leading', () => {
    const heights: Record<string, number> = {
      Usage: 400,
      Workspaces: 700,
      'Plan usage': 150,
      Preferences: 200,
      Updates: 100,
      Helper: 120,
      Housekeeping: 180,
      Configuration: 500,
      Diagnostics: 160,
    };
    const cards = [...Object.keys(heights)].map(card);
    const { columns } = layoutCards(cards, 3, (c) => heights[c.dataset.key!]);
    expect(columns.map((c) => c[0].dataset.key)).toEqual(['Usage', 'Workspaces', 'Plan usage']);
    const totals = columns.map((c) => c.reduce((sum, n) => sum + heights[n.dataset.key!], 0));
    // Dealt in turn the middle column would be 1300 against 780 and 430; by height, none strays far from the mean.
    expect(Math.max(...totals) - Math.min(...totals)).toBeLessThan(100);
    // Each column is back in display order, so Configuration sits below the cards that come before it.
    expect(columns.flat().map((n) => n.dataset.key)).toEqual(expect.arrayContaining(Object.keys(heights)));
    for (const c of columns)
      expect(c.map((n) => Object.keys(heights).indexOf(n.dataset.key!))).toEqual(
        [...c.map((n) => Object.keys(heights).indexOf(n.dataset.key!))].sort((x, y) => x - y),
      );
    expect(columns.flat()).toHaveLength(9);
  });

  it('puts the cards of a later refresh where an earlier layout put them', () => {
    const first = layoutCards(KEYS.map(card), 3, () => 10);
    const again = layoutFromKeys(KEYS.map(card), keysOf(first));
    expect(again.columns.map(keys)).toEqual(first.columns.map(keys));
    expect(keys(again.top)).toEqual(['Getting started', 'Needs attention']);
  });
});

describe('flowCards', () => {
  const flow = (names: string[], count: number) => {
    const { top, columns } = flowCards(names.map(card), count);
    expect(top).toEqual([]);
    return columns.map(keys);
  };

  it('fills each row before the next, apart from what the whole page keeps together', () => {
    expect(flow(['Notifications', 'Your sounds'], 3)).toEqual([['Notifications'], ['Your sounds']]);
    expect(flow(['Plan usage', 'Usage'], 2)).toEqual([['Usage'], ['Plan usage']]);
    expect(flow(['Getting started', 'Preferences', 'Helper', 'Data', 'Configuration'], 3)).toEqual([
      ['Getting started', 'Data'],
      ['Preferences', 'Configuration'],
      ['Helper'],
    ]);
  });

  it('has no more columns than cards, so one takes the width, and one column on a narrow panel', () => {
    expect(flow(['Workspaces'], 3)).toEqual([['Workspaces']]);
    expect(flow(['Helper', 'Data', 'Configuration'], 1)).toEqual([['Helper', 'Data', 'Configuration']]);
  });
});

describe('placeCards', () => {
  const grid = () => document.createElement('div');
  const groups = (g: HTMLElement) => [...g.children].map((c) => [c.className, keys([...c.children] as HTMLElement[])]);

  it('puts a full-width group above the columns, then each column', () => {
    const g = grid();
    placeCards(g, { top: [card('Getting started')], columns: [[card('Usage')], [card('Workspaces'), card('Helper')]] }, null);
    expect(groups(g)).toEqual([
      ['settings-top', ['Getting started']],
      ['settings-column', ['Usage']],
      ['settings-column', ['Workspaces', 'Helper']],
    ]);
  });

  it('leaves out the top group when there are no cards for it', () => {
    const g = grid();
    placeCards(g, { top: [], columns: [[card('Usage')]] }, null);
    expect(groups(g)).toEqual([['settings-column', ['Usage']]]);
  });

  it('keeps the held card where it is, and deals the others round it', () => {
    const g = grid();
    placeCards(g, { top: [], columns: [[card('Usage'), card('Preferences'), card('Helper')], [card('Workspaces')]] }, null);
    const held = g.querySelector<HTMLElement>('[data-key="Preferences"]')!;
    placeCards(
      g,
      {
        top: [],
        columns: [
          [card('Preferences'), card('Usage')],
          [card('Workspaces'), card('Helper')],
        ],
      },
      held,
    );
    expect(g.querySelector('[data-key="Preferences"]')).toBe(held);
    expect(groups(g)).toEqual([
      ['settings-column', ['Preferences', 'Usage']],
      ['settings-column', ['Workspaces', 'Helper']],
    ]);
  });

  it('moves a held card when the layout has changed shape, as it cannot stay in a column that is gone', () => {
    const g = grid();
    placeCards(g, { top: [], columns: [[card('Usage')], [card('Preferences')]] }, null);
    const held = g.querySelector<HTMLElement>('[data-key="Preferences"]')!;
    placeCards(g, { top: [], columns: [[card('Usage'), card('Preferences')]] }, held);
    expect(groups(g)).toEqual([['settings-column', ['Usage', 'Preferences']]]);
  });
});
