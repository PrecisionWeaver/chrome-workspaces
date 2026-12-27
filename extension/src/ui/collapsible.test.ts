// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installChrome } from '../../testing/chrome-mock';
import { collapsible, foldDetails } from './collapsible';

let section: HTMLElement;
let toggle: HTMLButtonElement;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  installChrome();
  document.body.replaceChildren();
  section = document.createElement('section');
  toggle = document.createElement('button');
  toggle.setAttribute('aria-label', 'Collapse activity');
  document.body.append(section, toggle);
});
afterEach(() => vi.unstubAllGlobals());

describe('collapsible', () => {
  it('collapses and expands, says which in aria-expanded and the label, and remembers it', async () => {
    const changes: boolean[] = [];
    collapsible({ section, toggle, storageKey: 'activityCollapsed', onChange: (collapsed) => changes.push(collapsed) });
    await flush();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    toggle.click();
    expect(section.classList.contains('collapsed')).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-label')).toBe('Expand activity');
    expect(toggle.title).toBe('Expand activity');
    expect(await chrome.storage.local.get('activityCollapsed')).toEqual({ activityCollapsed: true });
    toggle.click();
    expect(toggle.getAttribute('aria-label')).toBe('Collapse activity');
    expect(changes).toEqual([false, true, false]);
  });

  it('folds from a click on the header, but not from a click on one of its own buttons', async () => {
    const header = document.createElement('div');
    const title = document.createElement('span');
    const refresh = document.createElement('button');
    header.append(title, refresh);
    document.body.append(header);
    collapsible({ section, toggle, storageKey: 'activityCollapsed', header });
    await flush();
    title.click();
    expect(section.classList.contains('collapsed')).toBe(true);
    refresh.click();
    expect(section.classList.contains('collapsed')).toBe(true);
    header.click();
    expect(section.classList.contains('collapsed')).toBe(false);
  });

  it('starts collapsed when it was left that way', async () => {
    await chrome.storage.local.set({ activityCollapsed: true });
    collapsible({ section, toggle, storageKey: 'activityCollapsed' });
    await flush();
    expect(section.classList.contains('collapsed')).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('hands the change to `animate`, but not the saved state, and can be worked from elsewhere', async () => {
    await chrome.storage.local.set({ activityCollapsed: true });
    const animate = vi.fn((apply: () => void) => apply());
    const change = collapsible({ section, toggle, storageKey: 'activityCollapsed', animate });
    await flush();
    expect(section.classList.contains('collapsed')).toBe(true);
    expect(animate).not.toHaveBeenCalled();
    change(false);
    expect(animate).toHaveBeenCalledWith(expect.any(Function), false);
    expect(section.classList.contains('collapsed')).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });
});

describe('foldDetails', () => {
  it('opens and folds from the summary, with a key on it and on what it holds', () => {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    const body = document.createElement('ul');
    details.append(summary, body);
    document.body.append(details);
    foldDetails(details, 'glance:files');
    expect([details.dataset.flip, body.dataset.flip]).toEqual(['glance:files', 'glance:files:0']);
    summary.click();
    expect(details.open).toBe(true);
    summary.click();
    expect(details.open).toBe(false);
  });
});
