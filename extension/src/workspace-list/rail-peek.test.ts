// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installChrome } from '../../testing/chrome-mock';
import { loadPanelHtml } from '../../testing/fixtures';
import { collapsible } from '../ui/collapsible';
import { installRailPeek, PEEK_CLOSE_MS, PEEK_OPEN_MS } from './rail-peek';

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const state = () => ['collapsed', 'peek'].filter((name) => document.body.classList.contains(name)).join(' ');
const over = (id: string, pointerType = 'mouse') => $(id).dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType }));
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
  over('workspaces');
  vi.advanceTimersByTime(PEEK_OPEN_MS);
  expect(state()).toBe('peek');
}

describe('the collapsed rail under the pointer', () => {
  it('widens once the pointer has rested on it, and narrows after it leaves', () => {
    over('workspaces');
    vi.advanceTimersByTime(PEEK_OPEN_MS - 50);
    // Moving within the rail does not start the wait again.
    over('list');
    expect(state()).toBe('collapsed');
    vi.advanceTimersByTime(50);
    expect(state()).toBe('peek');
    leave();
    expect(state()).toBe('peek');
    vi.advanceTimersByTime(PEEK_CLOSE_MS);
    expect(state()).toBe('collapsed');
  });

  it('stays as it is when the pointer only crosses it, or for a touch', () => {
    over('workspaces');
    leave();
    over('workspaces', 'touch');
    vi.advanceTimersByTime(PEEK_OPEN_MS * 2);
    expect(state()).toBe('collapsed');
  });

  it('stays narrow over its own buttons, which would move from under the pointer', () => {
    over('workspaces');
    for (const id of ['settings-open', 'new', 'list-usage']) over(id);
    vi.advanceTimersByTime(PEEK_OPEN_MS * 2);
    expect(state()).toBe('collapsed');
  });

  it('stays wide when the pointer comes back in time, or goes to one of the buttons', () => {
    peek();
    leave();
    over('settings-open');
    vi.advanceTimersByTime(PEEK_CLOSE_MS * 2);
    expect(state()).toBe('peek');
  });

  it('waits for a menu opened from it, and for text being typed in it', () => {
    peek();
    const menu = document.createElement('div');
    menu.className = 'ctx-menu';
    document.body.append(menu);
    leave();
    vi.advanceTimersByTime(PEEK_CLOSE_MS * 3);
    expect(state()).toBe('peek');
    menu.remove();
    $('list-search').hidden = false;
    $('list-search').focus();
    vi.advanceTimersByTime(PEEK_CLOSE_MS * 3);
    expect(state()).toBe('peek');
    $('list-search').blur();
    vi.advanceTimersByTime(PEEK_CLOSE_MS);
    expect(state()).toBe('collapsed');
  });

  it('opens for good from the arrow, whether or not it is widened', () => {
    peek();
    $('collapse').click();
    expect(state()).toBe('');
    expect($('collapse').getAttribute('aria-expanded')).toBe('true');
    leave();
    vi.advanceTimersByTime(PEEK_CLOSE_MS);
    expect(state()).toBe('');
    $('collapse').click();
    expect(state()).toBe('collapsed');
    over('collapse');
    $('collapse').click();
    vi.advanceTimersByTime(PEEK_OPEN_MS);
    expect(state()).toBe('');
  });

  it('does nothing to a list that is open', () => {
    document.body.className = '';
    over('workspaces');
    vi.advanceTimersByTime(PEEK_OPEN_MS);
    leave();
    expect(state()).toBe('');
  });
});
