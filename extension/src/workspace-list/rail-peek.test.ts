// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installChrome } from '../../testing/chrome-mock';
import { loadPanelHtml } from '../../testing/fixtures';
import { collapsible } from '../ui/collapsible';
import { installRailPeek, PEEK_CLOSE_MS, PEEK_OPEN_MS, PEEK_SLIDE_MS } from './rail-peek';

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const state = () => ['collapsed', 'peek', 'peek-closing'].filter((name) => document.body.classList.contains(name)).join(' ');
const enter = (pointerType = 'mouse') => $('list').dispatchEvent(new PointerEvent('pointerenter', { pointerType }));
const leave = () => $('list').dispatchEvent(new PointerEvent('pointerleave'));

beforeEach(async () => {
  vi.useFakeTimers();
  installChrome().storage.local.listCollapsed = true;
  loadPanelHtml();
  collapsible({ section: document.body, toggle: $('collapse'), storageKey: 'listCollapsed' });
  installRailPeek($('list'), $('collapse'));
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
    vi.advanceTimersByTime(PEEK_SLIDE_MS);
    expect(state()).toBe('collapsed');
  });

  it('turns round when the pointer comes back while it slides shut', () => {
    peek();
    leave();
    vi.advanceTimersByTime(PEEK_CLOSE_MS + PEEK_SLIDE_MS / 2);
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
    vi.advanceTimersByTime(PEEK_CLOSE_MS + PEEK_SLIDE_MS);
    expect(state()).toBe('collapsed');
  });

  it('opens for good from the arrow, and collapsing again does not widen it under the same pointer', () => {
    peek();
    $('collapse').click();
    expect(state()).toBe('');
    $('collapse').click();
    vi.advanceTimersByTime(PEEK_OPEN_MS * 2);
    expect(state()).toBe('collapsed');
  });

  it('does nothing to a list that is open', () => {
    $('collapse').click();
    enter();
    vi.advanceTimersByTime(PEEK_OPEN_MS);
    leave();
    expect(state()).toBe('');
  });
});
