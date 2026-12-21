import { describe, expect, it } from 'vitest';
import {
  close,
  type Edge,
  edgeAt,
  emptyLayout,
  equalize,
  focus,
  focusNeighbour,
  hasPane,
  isValidLayout,
  type Layout,
  type Leaf,
  layoutIds,
  MIN_SIZE,
  move,
  type Node,
  parseLayout,
  prune,
  resize,
  singleLayout,
  type Split,
  split,
} from './layout';

const leaf = (id: string): Leaf => ({ kind: 'leaf', id });
const row = (sizes: number[], ...children: Node[]): Split => ({ kind: 'split', direction: 'row', sizes, children });
const column = (sizes: number[], ...children: Node[]): Split => ({ kind: 'split', direction: 'column', sizes, children });

describe('layoutIds and hasPane', () => {
  it('lists the leaves left to right, top to bottom', () => {
    const layout: Layout = { root: row([0.5, 0.5], leaf('a'), column([0.5, 0.5], leaf('b'), leaf('c'))), focused: 'a' };
    expect(layoutIds(layout)).toEqual(['a', 'b', 'c']);
    expect(hasPane(layout, 'b')).toBe(true);
    expect(hasPane(layout, 'x')).toBe(false);
  });

  it('is empty for an empty layout', () => {
    expect(layoutIds(emptyLayout())).toEqual([]);
    expect(hasPane(emptyLayout(), 'a')).toBe(false);
  });
});

describe('singleLayout', () => {
  it('is one focused pane', () => {
    expect(singleLayout('a')).toEqual({ root: leaf('a'), focused: 'a' });
  });
});

describe('isValidLayout', () => {
  it('accepts an empty layout, one pane and a nested layout', () => {
    expect(isValidLayout(emptyLayout())).toBe(true);
    expect(isValidLayout(singleLayout('a'))).toBe(true);
    const nested: Layout = { root: row([0.5, 0.5], leaf('a'), column([0.25, 0.75], leaf('b'), leaf('c'))), focused: 'c' };
    expect(isValidLayout(nested)).toBe(true);
  });

  it('rejects a focus that is not a pane, or a focus with no panes', () => {
    expect(isValidLayout({ root: leaf('a'), focused: 'b' })).toBe(false);
    expect(isValidLayout({ root: leaf('a'), focused: null })).toBe(false);
    expect(isValidLayout({ root: null, focused: 'a' })).toBe(false);
  });

  it('rejects a workspace in two panes', () => {
    expect(isValidLayout({ root: row([0.5, 0.5], leaf('a'), leaf('a')), focused: 'a' })).toBe(false);
  });

  it('rejects a split with fewer than two children or sizes that do not match them', () => {
    expect(isValidLayout({ root: row([1], leaf('a')), focused: 'a' })).toBe(false);
    expect(isValidLayout({ root: row([0.5, 0.5, 0], leaf('a'), leaf('b')), focused: 'a' })).toBe(false);
  });

  it('rejects sizes that do not sum to one or are not positive', () => {
    expect(isValidLayout({ root: row([0.5, 0.4], leaf('a'), leaf('b')), focused: 'a' })).toBe(false);
    expect(isValidLayout({ root: row([1, 0], leaf('a'), leaf('b')), focused: 'a' })).toBe(false);
    expect(isValidLayout({ root: row([Number.NaN, 1], leaf('a'), leaf('b')), focused: 'a' })).toBe(false);
  });

  it('rejects a split nested inside one that runs the same way', () => {
    const nested = row([0.5, 0.5], leaf('a'), row([0.5, 0.5], leaf('b'), leaf('c')));
    expect(isValidLayout({ root: nested, focused: 'a' })).toBe(false);
  });
});

describe('focus', () => {
  const layout: Layout = { root: row([0.5, 0.5], leaf('a'), leaf('b')), focused: 'a' };

  it('focuses an open pane', () => {
    expect(focus(layout, 'b')).toEqual({ ...layout, focused: 'b' });
  });

  it('returns the same layout for the pane already focused or one that is not open', () => {
    expect(focus(layout, 'a')).toBe(layout);
    expect(focus(layout, 'x')).toBe(layout);
  });
});

describe('split', () => {
  it('starts a layout when there is none', () => {
    expect(split(emptyLayout(), 'a', 'b', 'right')).toEqual(singleLayout('b'));
  });

  it('wraps a single pane on each edge and focuses the new one', () => {
    const start = singleLayout('a');
    expect(split(start, 'a', 'b', 'right')).toEqual({ root: row([0.5, 0.5], leaf('a'), leaf('b')), focused: 'b' });
    expect(split(start, 'a', 'b', 'left')).toEqual({ root: row([0.5, 0.5], leaf('b'), leaf('a')), focused: 'b' });
    expect(split(start, 'a', 'b', 'bottom')).toEqual({ root: column([0.5, 0.5], leaf('a'), leaf('b')), focused: 'b' });
    expect(split(start, 'a', 'b', 'top')).toEqual({ root: column([0.5, 0.5], leaf('b'), leaf('a')), focused: 'b' });
  });

  it("joins the parent when it runs the same way, halving the target's share", () => {
    const start: Layout = { root: row([0.5, 0.5], leaf('a'), leaf('b')), focused: 'a' };
    expect(split(start, 'a', 'c', 'right')).toEqual({ root: row([0.25, 0.25, 0.5], leaf('a'), leaf('c'), leaf('b')), focused: 'c' });
    expect(split(start, 'a', 'c', 'left')).toEqual({ root: row([0.25, 0.25, 0.5], leaf('c'), leaf('a'), leaf('b')), focused: 'c' });
  });

  it('nests a split when the parent runs the other way', () => {
    const start: Layout = { root: row([0.5, 0.5], leaf('a'), leaf('b')), focused: 'a' };
    expect(split(start, 'b', 'c', 'bottom')).toEqual({
      root: row([0.5, 0.5], leaf('a'), column([0.5, 0.5], leaf('b'), leaf('c'))),
      focused: 'c',
    });
  });

  it('splits a pane that is already inside a nested split', () => {
    const start: Layout = { root: row([0.5, 0.5], leaf('a'), column([0.5, 0.5], leaf('b'), leaf('c'))), focused: 'a' };
    const next = split(start, 'c', 'd', 'right');
    expect(next).toEqual({
      root: row([0.5, 0.5], leaf('a'), column([0.5, 0.5], leaf('b'), row([0.5, 0.5], leaf('c'), leaf('d')))),
      focused: 'd',
    });
    expect(isValidLayout(next)).toBe(true);
  });

  it('only focuses a workspace that is already open', () => {
    const start: Layout = { root: row([0.5, 0.5], leaf('a'), leaf('b')), focused: 'a' };
    expect(split(start, 'a', 'b', 'bottom')).toEqual({ ...start, focused: 'b' });
    expect(split(start, 'a', 'a', 'bottom')).toBe(start);
  });

  it('leaves the layout alone when the target is not open', () => {
    const start = singleLayout('a');
    expect(split(start, 'x', 'c', 'right')).toBe(start);
  });
});

describe('close', () => {
  it('empties the layout when the last pane closes', () => {
    expect(close(singleLayout('a'), 'a')).toEqual(emptyLayout());
  });

  it("gives the closed pane's share to the pane before it, or after it when it was first", () => {
    const start: Layout = { root: row([0.25, 0.25, 0.5], leaf('a'), leaf('b'), leaf('c')), focused: 'c' };
    expect(close(start, 'b').root).toEqual(row([0.5, 0.5], leaf('a'), leaf('c')));
    expect(close(start, 'a').root).toEqual(row([0.5, 0.5], leaf('b'), leaf('c')));
  });

  it('moves focus to the previous pane, or the next when the first closes, and keeps it otherwise', () => {
    const start: Layout = { root: row([0.25, 0.25, 0.5], leaf('a'), leaf('b'), leaf('c')), focused: 'b' };
    expect(close(start, 'b').focused).toBe('a');
    expect(close({ ...start, focused: 'a' }, 'a').focused).toBe('b');
    expect(close(start, 'c').focused).toBe('b');
  });

  it('collapses a split left with one child into that child', () => {
    const start: Layout = { root: row([0.5, 0.5], leaf('a'), leaf('b')), focused: 'a' };
    expect(close(start, 'b')).toEqual({ root: leaf('a'), focused: 'a' });
  });

  it('folds a collapsed split into a parent that runs the same way', () => {
    const start: Layout = {
      root: row([0.5, 0.5], leaf('a'), column([0.5, 0.5], leaf('b'), row([0.5, 0.5], leaf('c'), leaf('d')))),
      focused: 'a',
    };
    const next = close(start, 'b');
    expect(next).toEqual({ root: row([0.5, 0.25, 0.25], leaf('a'), leaf('c'), leaf('d')), focused: 'a' });
    expect(isValidLayout(next)).toBe(true);
  });

  it('returns the same layout for a pane that is not open', () => {
    const start = singleLayout('a');
    expect(close(start, 'x')).toBe(start);
    expect(close(emptyLayout(), 'a')).toEqual(emptyLayout());
  });
});

describe('move', () => {
  it("rearranges a pane onto another pane's edge and focuses it", () => {
    const start: Layout = { root: row([0.5, 0.5], leaf('a'), leaf('b')), focused: 'b' };
    expect(move(start, 'a', 'b', 'bottom')).toEqual({ root: column([0.5, 0.5], leaf('b'), leaf('a')), focused: 'a' });
  });

  it('reorders within one split', () => {
    const start: Layout = { root: row([0.25, 0.25, 0.5], leaf('a'), leaf('b'), leaf('c')), focused: 'a' };
    expect(move(start, 'a', 'c', 'right')).toEqual({ root: row([0.5, 0.25, 0.25], leaf('b'), leaf('c'), leaf('a')), focused: 'a' });
  });

  it('changes nothing when either pane is not open or a pane is moved onto itself', () => {
    const start: Layout = { root: row([0.5, 0.5], leaf('a'), leaf('b')), focused: 'a' };
    expect(move(start, 'a', 'a', 'right')).toBe(start);
    expect(move(start, 'x', 'b', 'right')).toBe(start);
    expect(move(start, 'a', 'x', 'right')).toBe(start);
  });
});

describe('prune', () => {
  const start: Layout = { root: row([0.25, 0.25, 0.5], leaf('a'), leaf('b'), leaf('c')), focused: 'b' };

  it('closes the panes whose workspace is gone', () => {
    expect(prune(start, ['a', 'c'])).toEqual({ root: row([0.5, 0.5], leaf('a'), leaf('c')), focused: 'a' });
  });

  it('returns the same layout when every workspace is still live', () => {
    expect(prune(start, new Set(['a', 'b', 'c', 'd']))).toBe(start);
  });

  it('empties the layout when none are live', () => {
    expect(prune(start, [])).toEqual(emptyLayout());
  });
});

describe('resize', () => {
  const two: Layout = { root: row([0.5, 0.5], leaf('a'), leaf('b')), focused: 'a' };
  const sizesOf = (layout: Layout, ...path: number[]): number[] => {
    let node = layout.root as Node;
    for (const index of path) node = (node as Split).children[index];
    return (node as Split).sizes;
  };

  it('moves a divider, growing the pane before it and shrinking the one after', () => {
    const sizes = sizesOf(resize(two, [], 0, 0.25));
    expect(sizes[0]).toBeCloseTo(0.75);
    expect(sizes[1]).toBeCloseTo(0.25);
    const back = sizesOf(resize(two, [], 0, -0.25));
    expect(back[0]).toBeCloseTo(0.25);
    expect(back[1]).toBeCloseTo(0.75);
  });

  it('stops each neighbour at the minimum size', () => {
    const grown = sizesOf(resize(two, [], 0, 0.9));
    expect(grown[0]).toBeCloseTo(1 - MIN_SIZE);
    expect(grown[1]).toBeCloseTo(MIN_SIZE);
    const shrunk = sizesOf(resize(two, [], 0, -0.9));
    expect(shrunk[0]).toBeCloseTo(MIN_SIZE);
    expect(shrunk[1]).toBeCloseTo(1 - MIN_SIZE);
  });

  it('only changes the two panes beside the divider', () => {
    const three: Layout = { root: row([0.25, 0.25, 0.5], leaf('a'), leaf('b'), leaf('c')), focused: 'a' };
    const sizes = sizesOf(resize(three, [], 0, 0.125));
    expect(sizes[0]).toBeCloseTo(0.375);
    expect(sizes[1]).toBeCloseTo(0.125);
    expect(sizes[2]).toBeCloseTo(0.5);
  });

  it('resizes a nested split by its path and leaves the others alone', () => {
    const nested: Layout = { root: row([0.5, 0.5], leaf('a'), column([0.5, 0.5], leaf('b'), leaf('c'))), focused: 'a' };
    const next = resize(nested, [1], 0, 0.25);
    expect(sizesOf(next, 1)[0]).toBeCloseTo(0.75);
    expect(sizesOf(next)).toEqual([0.5, 0.5]);
  });

  it('does not shrink a pane that is already under the minimum', () => {
    const tight: Layout = { root: row([0.05, 0.95], leaf('a'), leaf('b')), focused: 'a' };
    expect(resize(tight, [], 0, -0.02)).toBe(tight);
  });

  it('returns the same layout for a path or divider that does not exist, or no change', () => {
    expect(resize(two, [0], 0, 0.1)).toBe(two); // path ends at a pane
    expect(resize(two, [5], 0, 0.1)).toBe(two); // no such child
    expect(resize(two, [], -1, 0.1)).toBe(two);
    expect(resize(two, [], 1, 0.1)).toBe(two); // no divider after the last child
    expect(resize(two, [], 0, 0)).toBe(two);
    expect(resize(emptyLayout(), [], 0, 0.1)).toEqual(emptyLayout());
    expect(resize(singleLayout('a'), [], 0, 0.1)).toEqual(singleLayout('a'));
  });
});

describe('equalize', () => {
  it('gives every child of the split the same share', () => {
    const two: Layout = { root: column([0.8, 0.2], leaf('a'), leaf('b')), focused: 'a' };
    expect(equalize(two, [])).toEqual({ root: column([0.5, 0.5], leaf('a'), leaf('b')), focused: 'a' });
    const three: Layout = { root: row([0.5, 0.25, 0.25], leaf('a'), leaf('b'), leaf('c')), focused: 'b' };
    const next = equalize(three, []);
    expect(next).toEqual({ root: row([1 / 3, 1 / 3, 1 / 3], leaf('a'), leaf('b'), leaf('c')), focused: 'b' });
    expect(isValidLayout(next)).toBe(true);
  });

  it('changes only the split at the path', () => {
    const nested: Layout = { root: row([0.7, 0.3], leaf('a'), column([0.9, 0.1], leaf('b'), leaf('c'))), focused: 'a' };
    expect(equalize(nested, [1]).root).toEqual(row([0.7, 0.3], leaf('a'), column([0.5, 0.5], leaf('b'), leaf('c'))));
    expect(equalize(nested, []).root).toEqual(row([0.5, 0.5], leaf('a'), column([0.9, 0.1], leaf('b'), leaf('c'))));
  });

  it('returns the same layout when the split is already even or does not exist', () => {
    const even: Layout = { root: row([0.5, 0.5], leaf('a'), leaf('b')), focused: 'a' };
    expect(equalize(even, [])).toBe(even);
    expect(equalize(even, [0])).toBe(even); // path ends at a pane
    expect(equalize(even, [5])).toBe(even); // no such child
    const empty = emptyLayout();
    expect(equalize(empty, [])).toBe(empty);
  });
});

describe('focusNeighbour', () => {
  // a | c
  // b | d
  const grid = (focused: string): Layout => ({
    root: row([0.5, 0.5], column([0.5, 0.5], leaf('a'), leaf('b')), column([0.5, 0.5], leaf('c'), leaf('d'))),
    focused,
  });

  it('moves focus to the pane that touches the focused one in each direction', () => {
    expect(focusNeighbour(grid('a'), 'right').focused).toBe('c');
    expect(focusNeighbour(grid('a'), 'bottom').focused).toBe('b');
    expect(focusNeighbour(grid('d'), 'left').focused).toBe('b');
    expect(focusNeighbour(grid('d'), 'top').focused).toBe('c');
  });

  it('stays put at the edge of the layout', () => {
    const start = grid('a');
    expect(focusNeighbour(start, 'left')).toBe(start);
    expect(focusNeighbour(start, 'top')).toBe(start);
  });

  it('prefers the pane that shares more of the edge', () => {
    const start: Layout = { root: row([0.5, 0.5], leaf('a'), column([0.25, 0.75], leaf('b'), leaf('c'))), focused: 'a' };
    expect(focusNeighbour(start, 'right').focused).toBe('c');
  });

  it('prefers the closest pane', () => {
    const start: Layout = { root: row([0.25, 0.25, 0.5], leaf('a'), leaf('b'), leaf('c')), focused: 'a' };
    expect(focusNeighbour(start, 'right').focused).toBe('b');
  });

  it('breaks a tie towards the first pane in reading order', () => {
    const start: Layout = { root: row([0.5, 0.5], leaf('a'), column([0.5, 0.5], leaf('b'), leaf('c'))), focused: 'a' };
    expect(focusNeighbour(start, 'right').focused).toBe('b');
  });

  it('changes nothing with no panes or no focus', () => {
    expect(focusNeighbour(emptyLayout(), 'right')).toEqual(emptyLayout());
    const unfocused: Layout = { root: leaf('a'), focused: null };
    expect(focusNeighbour(unfocused, 'right')).toBe(unfocused);
  });
});

// A small seeded generator (mulberry32), so a failing sequence can be replayed from its seed.
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every split in a tree, as the path to it and how many children it has. */
function splitPaths(node: Node, path: number[] = []): { path: number[]; count: number }[] {
  if (node.kind === 'leaf') return [];
  return [{ path, count: node.children.length }, ...node.children.flatMap((child, i) => splitPaths(child, [...path, i]))];
}

describe('layout invariants', () => {
  it('hold across random sequences of operations', () => {
    const pool = ['w0', 'w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7'];
    const edges: Edge[] = ['left', 'right', 'top', 'bottom'];
    for (let seed = 1; seed <= 40; seed++) {
      const random = seededRandom(seed);
      const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)];
      let layout = emptyLayout();
      for (let step = 0; step < 200; step++) {
        const id = pick(pool);
        const other = pick(pool);
        switch (Math.floor(random() * 6)) {
          case 0:
            layout = split(layout, other, id, pick(edges));
            break;
          case 1:
            layout = close(layout, id);
            break;
          case 2:
            layout = move(layout, id, other, pick(edges));
            break;
          case 3: {
            const splits = layout.root ? splitPaths(layout.root) : [];
            if (splits.length > 0) {
              const target = pick(splits);
              layout = resize(layout, target.path, Math.floor(random() * target.count), random() - 0.5);
            }
            break;
          }
          case 4:
            layout = focusNeighbour(layout, pick(edges));
            break;
          default:
            layout = prune(
              layout,
              pool.filter(() => random() < 0.8),
            );
        }
        expect(isValidLayout(layout), `seed ${seed}, step ${step}`).toBe(true);
      }
    }
  });
});

describe('parseLayout', () => {
  it('reads back a layout that was stored as JSON', () => {
    const layout: Layout = { root: row([0.5, 0.5], leaf('a'), column([0.25, 0.75], leaf('b'), leaf('c'))), focused: 'b' };
    expect(parseLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
    expect(parseLayout(JSON.parse(JSON.stringify(emptyLayout())))).toEqual(emptyLayout());
  });

  it('refuses anything that is not a layout that keeps the invariants', () => {
    expect(parseLayout(undefined)).toBeNull();
    expect(parseLayout('layout')).toBeNull();
    expect(parseLayout({ root: null, focused: 3 })).toBeNull();
    expect(parseLayout({ root: 'a', focused: null })).toBeNull();
    expect(parseLayout({ root: { kind: 'leaf', id: '' }, focused: null })).toBeNull();
    expect(parseLayout({ root: { kind: 'leaf' }, focused: null })).toBeNull();
    expect(parseLayout({ root: { kind: 'other' }, focused: null })).toBeNull();
    expect(parseLayout({ root: { kind: 'split', direction: 'diagonal', sizes: [1], children: [] }, focused: null })).toBeNull();
    expect(parseLayout({ root: { kind: 'split', direction: 'row', sizes: 'x', children: [] }, focused: null })).toBeNull();
    expect(parseLayout({ root: { kind: 'split', direction: 'row', sizes: ['a', 'b'], children: [leaf('a'), leaf('b')] }, focused: 'a' })).toBeNull();
    expect(parseLayout({ root: { kind: 'split', direction: 'row', sizes: [0.5, 0.5], children: [leaf('a'), 7] }, focused: 'a' })).toBeNull();
    expect(parseLayout({ root: leaf('a'), focused: 'b' })).toBeNull();
    expect(parseLayout({ root: row([0.5, 0.5], leaf('a'), leaf('a')), focused: 'a' })).toBeNull();
  });
});

describe('edgeAt', () => {
  it('is the edge a point is nearest', () => {
    expect(edgeAt(10, 50, 100, 100)).toBe('left');
    expect(edgeAt(90, 50, 100, 100)).toBe('right');
    expect(edgeAt(50, 10, 100, 100)).toBe('top');
    expect(edgeAt(50, 90, 100, 100)).toBe('bottom');
  });

  it('only picks from the edges allowed, the first on a tie', () => {
    expect(edgeAt(10, 70, 100, 100, ['top', 'bottom'])).toBe('bottom');
    expect(edgeAt(50, 50, 100, 100, ['top', 'bottom'])).toBe('top');
  });
});
