// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { arc, around, miniRing } from './ring';

const dash = (percent: number) => miniRing(percent).querySelector('.mini-ring-fill')!.getAttribute('stroke-dasharray');

describe('arc', () => {
  it('is as long as its percentage, starting that far round from the top', () => {
    const slice = arc('slice', 10, 30);
    expect(slice.getAttribute('stroke-dasharray')).toBe('30 70');
    expect(slice.getAttribute('stroke-dashoffset')).toBe('15');
  });
});

describe('around', () => {
  it('goes clockwise from the top', () => {
    expect(around(0, 10)).toEqual([18, 8]);
    expect(around(25, 10).map(Math.round)).toEqual([28, 18]);
  });
});

describe('miniRing', () => {
  it('fills to the percentage over a whole track, and no further than full or empty', () => {
    expect(miniRing(42).querySelector('.mini-ring-track')).not.toBeNull();
    expect(dash(42)).toBe('42 58');
    expect(dash(104)).toBe('100 0');
    expect(dash(-1)).toBe('0 100');
  });

  it('is left to the figure inside it for a screen reader', () => {
    expect(miniRing(42).getAttribute('aria-hidden')).toBe('true');
  });
});
