// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enter, reducedMotion, slide, sliding } from './motion';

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

describe('enter', () => {
  it('fades a page in', () => {
    const page = card('page');
    enter(page);
    expect(page.animate).toHaveBeenCalledOnce();
  });
});
