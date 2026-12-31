// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installChrome } from '../../testing/chrome-mock';
import { normalizePrefs, type Prefs } from '../app/prefs';
import type { PrefsHandle } from './settings-parts';
import { preferencesCard, shortcutsCard } from './settings-preferences';

let prefs: Prefs;
let changes: Partial<Prefs>[];
const handle: PrefsHandle = {
  get: () => prefs,
  set(change) {
    changes.push(change);
    prefs = { ...prefs, ...change };
  },
};

beforeEach(() => {
  installChrome();
  prefs = normalizePrefs(undefined);
  changes = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('shortcutsCard', () => {
  it('lists each shortcut, or says there is none, ending in one way to change them', () => {
    const bound = shortcutsCard({ 'next-workspace': '⌘⇧Y', 'focus-panel': '⌘⇧K' });
    expect(bound.dataset.key).toBe('Keyboard shortcuts');
    expect(bound.textContent).toContain('Next workspace⌘⇧Y');
    expect(bound.textContent).toContain('Focus the panel⌘⇧K');
    expect([...bound.querySelectorAll('kbd')].map((key) => key.textContent)).toEqual(['⌘⇧K', '⌘⇧Y', '⌘K', '⌘F', '⌘I', '⇧⏎', '⌥1–6']);
    const card = shortcutsCard({});
    expect(card.textContent?.match(/not bound/g)).toHaveLength(4);
    expect(card.querySelectorAll('.kv button')).toHaveLength(0);
    expect(card.lastElementChild?.matches('.settings-actions.end')).toBe(true);
    (card.querySelector('.settings-actions button') as HTMLButtonElement).click();
    expect(chrome.tabs.create).toHaveBeenCalledWith({ url: 'chrome://extensions/shortcuts' });
  });
});

describe('preferencesCard', () => {
  it('keeps to the settings, with the shortcuts on a card of their own', () => {
    const card = preferencesCard(handle);
    expect(card.textContent).not.toContain('not bound');
    expect(card.querySelector('.settings-actions')).toBeNull();
  });

  it('saves a theme, a density and the collapsed list’s figure as each is changed', () => {
    const card = preferencesCard(handle);
    const selects = [...card.querySelectorAll<HTMLSelectElement>('select')];
    selects[0]!.value = 'light';
    selects[0]!.dispatchEvent(new Event('change'));
    selects[1]!.value = 'compact';
    selects[1]!.dispatchEvent(new Event('change'));
    selects[2]!.value = 'week';
    selects[2]!.dispatchEvent(new Event('change'));
    selects[3]!.value = 'off';
    selects[3]!.dispatchEvent(new Event('change'));
    expect(changes).toEqual([{ theme: 'light' }, { density: 'compact' }, { figure: 'week' }, { quickReplies: false }]);
  });

  it('starts each control from the saved value', () => {
    prefs = { ...prefs, theme: 'dark', density: 'compact', figure: 'memory' };
    const card = preferencesCard(handle);
    const selects = [...card.querySelectorAll<HTMLSelectElement>('select')];
    expect(selects.map((select) => select.value)).toEqual(['dark', 'compact', 'memory', 'on']);
  });
});
