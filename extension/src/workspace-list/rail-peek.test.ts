// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installChrome } from '../../testing/chrome-mock';
import { loadPanelHtml } from '../../testing/fixtures';
import { collapsible } from '../ui/collapsible';
import { SLIDE_MS } from '../ui/motion';
import { installRailPeek, PEEK_CLOSE_MS, PEEK_OPEN_MS } from './rail-peek';

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const state = () => ['collapsed', 'peek', 'peek-closing'].filter((name) => document.body.classList.contains(name)).join(' ');
const enter = (pointerType = 'mouse') => $('list').dispatchEvent(new PointerEvent('pointerenter', { pointerType }));
const leave = () => $('list').dispatchEvent(new PointerEvent('pointerleave'));

beforeEach(async () => {
  vi.useFakeTimers();
  installChrome().storage.local.listCollapsed = true;
  loadPanelHtml();
  collapsible({ section: document.body, toggle: $('collapse'), storageKey: 'listCollapsed', animate: installRailPeek($('list')) });
  // The saved state is applied once storage answers.
  await vi.advanceTimersByTimeAsync(0);
});
afterEach(() => {
  vi.useRealTimers();
  document.body.className = '';
});

function peek() {
  enter();
  vi.advanceTimersByTime(PEEK_OPEN_MS);
  expect(state()).toBe('collapsed peek');
}

describe('the collapsed rail under the pointer', () => {
  it('widens once the pointer has rested on it, and narrows after it leaves', () => {
    enter();
    vi.advanceTimersByTime(PEEK_OPEN_MS - 1);
    expect(state()).toBe('collapsed');
    vi.advanceTimersByTime(1);
    expect(state()).toBe('collapsed peek');
    leave();
    expect(state()).toBe('collapsed peek');
    vi.advanceTimersByTime(PEEK_CLOSE_MS);
    expect(state()).toBe('collapsed peek peek-closing');
    vi.advanceTimersByTime(SLIDE_MS);
    expect(state()).toBe('collapsed');
  });

  it('turns round when the pointer comes back while it slides shut', () => {
    peek();
    leave();
    vi.advanceTimersByTime(PEEK_CLOSE_MS + SLIDE_MS / 2);
    enter();
    expect(state()).toBe('collapsed peek');
    vi.advanceTimersByTime(PEEK_CLOSE_MS + PEEK_OPEN_MS);
    expect(state()).toBe('collapsed peek');
  });

  it('stays narrow when the pointer only crosses it, or for a touch', () => {
    enter();
    leave();
    enter('touch');
    vi.advanceTimersByTime(PEEK_OPEN_MS * 2);
    expect(state()).toBe('collapsed');
  });

  it('stays wide when the pointer comes back in time', () => {
    peek();
    leave();
    enter();
    vi.advanceTimersByTime(PEEK_CLOSE_MS + PEEK_OPEN_MS);
    expect(state()).toBe('collapsed peek');
  });

  it('waits for a menu opened from it, and for text being typed in it', () => {
    peek();
    const menu = document.createElement('div');
    menu.className = 'ctx-menu';
    document.body.append(menu);
    leave();
    vi.advanceTimersByTime(PEEK_CLOSE_MS * 3);
    expect(state()).toBe('collapsed peek');
    menu.remove();
    const rename = document.createElement('input');
    $('list').append(rename);
    rename.focus();
    vi.advanceTimersByTime(PEEK_CLOSE_MS * 3);
    expect(state()).toBe('collapsed peek');
    rename.blur();
    vi.advanceTimersByTime(PEEK_CLOSE_MS + SLIDE_MS);
    expect(state()).toBe('collapsed');
  });

  it('opens for good from the arrow, and collapsing again does not widen it under the same pointer', () => {
    peek();
    vi.advanceTimersByTime(SLIDE_MS);
    $('collapse').click();
    expect(state()).toBe('');
    $('collapse').click();
    leave();
    vi.advanceTimersByTime(SLIDE_MS);
    expect(state()).toBe('collapsed');
    vi.advanceTimersByTime(PEEK_OPEN_MS * 2);
    expect(state()).toBe('collapsed');
  });

  it('does nothing to a list that is open', () => {
    $('collapse').click();
    vi.advanceTimersByTime(SLIDE_MS);
    enter();
    vi.advanceTimersByTime(PEEK_OPEN_MS);
    leave();
    expect(state()).toBe('');
  });
});

describe('collapsing the list and opening it for good', () => {
  const open = () => {
    $('collapse').click();
    vi.advanceTimersByTime(SLIDE_MS);
    expect(state()).toBe('');
  };

  it('widens the rail and then opens the list, whatever the pointer does meanwhile', () => {
    $('collapse').click();
    expect(state()).toBe('collapsed peek');
    // Its name is beside it while the rail is wide, so it keeps the one it was clicked by.
    expect($('collapse').getAttribute('aria-label')).toBe('Expand list');
    enter();
    leave();
    vi.advanceTimersByTime(SLIDE_MS - 1);
    expect(state()).toBe('collapsed peek');
    vi.advanceTimersByTime(1);
    expect(state()).toBe('');
  });

  it('puts the wide rail where the list was and slides it shut', () => {
    open();
    $('collapse').click();
    expect(state()).toBe('collapsed peek peek-closing');
    vi.advanceTimersByTime(SLIDE_MS);
    expect(state()).toBe('collapsed');
  });

  it('waits for a slide the browser is late with', () => {
    open();
    let running = [{}];
    $('list').getAnimations = () => running as Animation[];
    $('collapse').click();
    vi.advanceTimersByTime(SLIDE_MS * 2);
    expect(state()).toBe('collapsed peek peek-closing');
    running = [];
    vi.advanceTimersByTime(20);
    expect(state()).toBe('collapsed');
  });

  it('turns round when clicked again on the way', () => {
    $('collapse').click();
    $('collapse').click();
    expect(state()).toBe('collapsed peek peek-closing');
    vi.advanceTimersByTime(SLIDE_MS / 2);
    $('collapse').click();
    expect(state()).toBe('collapsed peek');
    vi.advanceTimersByTime(SLIDE_MS);
    expect(state()).toBe('');
  });

  it('does both at once when less motion is asked for', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    $('collapse').click();
    expect(state()).toBe('');
    $('collapse').click();
    expect(state()).toBe('collapsed');
    vi.unstubAllGlobals();
  });
});
