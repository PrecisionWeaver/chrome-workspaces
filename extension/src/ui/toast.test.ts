// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lastToast, shownToasts } from '../../testing/fixtures';
import { SWIPE_PX, TOAST_MS, toast } from './toast';

const node = () => document.querySelector('#toasts .toast') as HTMLElement;
const drag = (target: Element, type: string, clientX: number) =>
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX, pointerId: 1 }));
const swipe = (by: number, end = 'pointerup') => {
  drag(node(), 'pointerdown', 100);
  drag(node(), 'pointermove', 100 + by);
  drag(node(), end, 100 + by);
};

beforeEach(() => {
  document.body.innerHTML = '';
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe('a toast', () => {
  it('shows its text and kind at the foot of the panel, an info one unless told otherwise', () => {
    toast('Copied.');
    expect(lastToast()).toEqual({ text: 'Copied.', kind: 'info' });
    expect(document.getElementById('toasts')?.getAttribute('aria-live')).toBe('polite');
    toast('Saved.', { kind: 'ok' });
    expect(lastToast()).toEqual({ text: 'Saved.', kind: 'ok' });
  });

  it('is announced at once when something failed, and politely otherwise', () => {
    toast('Done.', { kind: 'ok' });
    expect(node().getAttribute('role')).toBe('status');
    document.body.innerHTML = '';
    toast('Could not save.', { kind: 'bad' });
    expect(node().getAttribute('role')).toBe('alert');
  });

  it('goes by itself, a failure staying longer than a success', () => {
    toast('Saved.', { kind: 'ok' });
    toast('Could not save.', { kind: 'bad' });
    vi.advanceTimersByTime(TOAST_MS.ok);
    expect(shownToasts().map((t) => t.text)).toEqual(['Could not save.']);
    vi.advanceTimersByTime(TOAST_MS.bad - TOAST_MS.ok);
    expect(shownToasts()).toEqual([]);
  });

  it('waits while the pointer is on it, and starts its wait again when it leaves', () => {
    toast('Saved.', { kind: 'ok' });
    node().dispatchEvent(new Event('mouseenter'));
    vi.advanceTimersByTime(TOAST_MS.ok * 3);
    expect(shownToasts()).toHaveLength(1);
    node().dispatchEvent(new Event('mouseleave'));
    vi.advanceTimersByTime(TOAST_MS.ok - 1);
    expect(shownToasts()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(shownToasts()).toEqual([]);
  });

  it('goes at once from its close button', () => {
    toast('Saved.');
    (node().querySelector('.toast-close') as HTMLButtonElement).click();
    expect(shownToasts()).toEqual([]);
  });

  it('goes when swiped far enough either way, once it has slid out', () => {
    toast('Saved.');
    swipe(SWIPE_PX);
    expect(node().style.opacity).toBe('0');
    vi.advanceTimersByTime(150);
    expect(shownToasts()).toEqual([]);
    toast('Saved.');
    swipe(-SWIPE_PX);
    vi.advanceTimersByTime(150);
    expect(shownToasts()).toEqual([]);
  });

  it('springs back from a short or cancelled swipe, and keeps its wait while held', () => {
    toast('Saved.', { kind: 'ok' });
    drag(node(), 'pointerdown', 100);
    vi.advanceTimersByTime(TOAST_MS.ok * 2);
    drag(node(), 'pointermove', 100 + SWIPE_PX - 1);
    expect(node().style.transform).toBe(`translateX(${SWIPE_PX - 1}px)`);
    drag(node(), 'pointerup', 100 + SWIPE_PX - 1);
    expect(node().style.transform).toBe('');
    swipe(SWIPE_PX * 2, 'pointercancel');
    expect(node().style.transform).toBe('');
    vi.advanceTimersByTime(TOAST_MS.ok - 1);
    expect(shownToasts()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(shownToasts()).toEqual([]);
  });

  it('does not start a swipe from its close button', () => {
    toast('Saved.');
    const close = node().querySelector('.toast-close') as HTMLElement;
    drag(close, 'pointerdown', 100);
    drag(node(), 'pointermove', 100 + SWIPE_PX);
    expect(node().style.transform).toBe('');
  });

  it('restarts the one already showing for the same text instead of stacking a copy', () => {
    toast('Saved.', { kind: 'ok' });
    vi.advanceTimersByTime(TOAST_MS.ok - 1000);
    toast('Saved.', { kind: 'ok' });
    expect(shownToasts()).toHaveLength(1);
    vi.advanceTimersByTime(TOAST_MS.ok - 1);
    expect(shownToasts()).toHaveLength(1);
  });

  it('shows at most three, dropping the oldest', () => {
    for (const text of ['one', 'two', 'three', 'four']) toast(text);
    expect(shownToasts().map((t) => t.text)).toEqual(['two', 'three', 'four']);
  });
});
