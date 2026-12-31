// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { carry, enter, reducedMotion, slide, slideFold, sliding } from './motion';

let root: HTMLDivElement;
let reduce: boolean;
// Where each key is laid out, since happy-dom lays nothing out.
let tops: Record<string, number>;

const card = (key: string): HTMLElement => {
  const node = document.createElement('div');
  node.dataset.flip = key;
  node.getBoundingClientRect = () => ({ left: 0, top: tops[key] ?? 0 }) as DOMRect;
  node.animate = vi.fn() as unknown as HTMLElement['animate'];
  return node;
};
const animated = (key: string) => vi.mocked(root.querySelector<HTMLElement>(`[data-flip="${key}"]`)!.animate).mock.calls;

beforeEach(() => {
  reduce = false;
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduce && query.includes('reduce') }));
  document.body.replaceChildren();
  root = document.createElement('div');
  document.body.append(root);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('slide', () => {
  it('slides a redrawn card from its old place, fades in a new one and leaves one that stayed', () => {
    tops = { a: 0, b: 50 };
    root.append(card('a'), card('b'));
    slide(root, () => {
      tops = { a: 50, b: 0, c: 100 };
      root.replaceChildren(card('b'), card('a'), card('c'));
    });
    expect(animated('a')[0][0]).toEqual([{ transform: 'translate(0px, -50px)' }, { transform: 'none' }]);
    expect(animated('b')[0][0]).toEqual([{ transform: 'translate(0px, 50px)' }, { transform: 'none' }]);
    expect(animated('c')[0][0]).toEqual([{ opacity: 0, transform: 'translateY(-4px)' }, {}]);
    tops = { a: 50 };
    slide(root, () => root.replaceChildren(card('a')));
    expect(animated('a')).toHaveLength(0);
  });

  it('fades nothing in when it only carries a slide on, or draws the first time', () => {
    tops = { a: 0 };
    slide(root, () => root.replaceChildren(card('a')));
    expect(animated('a')).toHaveLength(0);
    slide(root, () => root.replaceChildren(card('a'), card('b')), { fresh: false });
    expect(animated('b')).toHaveLength(0);
  });

  it('is under way for a moment after it starts', () => {
    vi.useFakeTimers();
    slide(root, () => root.replaceChildren(card('a')));
    expect(sliding()).toBe(true);
    vi.advanceTimersByTime(250);
    expect(sliding()).toBe(false);
  });

  it('only redraws when less motion is asked for', () => {
    reduce = true;
    expect(reducedMotion()).toBe(true);
    tops = { a: 0 };
    root.append(card('a'));
    const redraw = vi.fn(() => {
      tops = { a: 50 };
      root.replaceChildren(card('a'), card('b'));
    });
    slide(root, redraw);
    expect(redraw).toHaveBeenCalledOnce();
    expect(animated('a')).toHaveLength(0);
    expect(animated('b')).toHaveLength(0);
    const page = card('page');
    enter(page);
    expect(page.animate).not.toHaveBeenCalled();
  });
});

describe('what is inside something that moves', () => {
  /** A card whose size and contents matter, and which can be hidden as a folded section's body is. */
  const box = (key: string, rect: () => { top: number; height: number } | null, ...children: HTMLElement[]) => {
    const node = card(key);
    node.append(...children);
    node.checkVisibility = () => rect() !== null;
    node.getBoundingClientRect = () => {
      const { top, height } = rect()!;
      return { left: 0, top, height, bottom: top + height } as DOMRect;
    };
    return node;
  };

  it('is carried by it, and fades in when it had been folded away', () => {
    let open = false;
    const row = box('row', () => (open ? { top: 50, height: 10 } : null));
    const body = box('body', () => (open ? { top: 50, height: 60 } : null), row);
    const head = box('head', () => ({ top: open ? 20 : 80, height: 20 }));
    root.append(box('section', () => (open ? { top: 20, height: 100 } : { top: 80, height: 20 }), head, body));
    slideFold(() => (open = true));
    expect(animated('section').map(([frames]) => frames)).toEqual([
      [{ transform: 'translate(0px, 60px)' }, { transform: 'none' }],
      // Uncovered as it grows, so its foot is not drawn over what is below it.
      [{ clipPath: 'inset(-8px -8px 80px)' }, { clipPath: 'inset(-8px -8px 0)' }],
    ]);
    expect(animated('head')).toHaveLength(0);
    expect(animated('body')[0][0]).toEqual([{ opacity: 0, transform: 'translateY(-4px)' }, {}]);
    expect(animated('row')).toHaveLength(0);
  });

  it('is left alone off screen', () => {
    let top = innerHeight + 100;
    root.append(box('far', () => ({ top, height: 10 })));
    slideFold(() => (top += 50));
    expect(animated('far')).toHaveLength(0);
  });
});

describe('carry', () => {
  it('only redraws on its own, and carries on a slide under way without fading anything in', () => {
    // The slides before this one ended by the real clock, and the fake one starts from nothing: it is put well past them, however slow the machine.
    vi.useFakeTimers();
    vi.advanceTimersByTime(3_600_000);
    tops = { a: 0 };
    root.append(card('a'));
    carry(() => (tops = { a: 10 }));
    expect(animated('a')).toHaveLength(0);
    slideFold(() => (tops = { a: 50 }));
    expect(animated('a')).toHaveLength(1);
    carry(() => {
      tops = { a: 80 };
      root.append(card('b'));
    });
    expect(animated('a')[1][0]).toEqual([{ transform: 'translate(0px, -30px)' }, { transform: 'none' }]);
    expect(animated('b')).toHaveLength(0);
  });

  it('is part of a slide when its redraw makes it', () => {
    tops = { a: 0 };
    root.append(card('a'));
    slideFold(() => carry(() => (tops = { a: 50 })));
    expect(animated('a')).toHaveLength(1);
  });
});

describe('enter', () => {
  it('fades a page in', () => {
    const page = card('page');
    enter(page);
    expect(page.animate).toHaveBeenCalledOnce();
  });
});
