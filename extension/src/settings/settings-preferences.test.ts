// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installChrome } from '../../testing/chrome-mock';
import { normalizePrefs, type Prefs } from '../app/prefs';
import type { PrefsHandle } from './settings-parts';
import { preferencesCard } from './settings-preferences';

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
afterEach(() => vi.unstubAllGlobals());

describe('preferencesCard', () => {
  it('lists each shortcut, or says there is none, with one way to change them', () => {
    const bound = preferencesCard(handle, { 'next-workspace': '⌘⇧Y', 'focus-panel': '⌘⇧K' });
    expect(bound.textContent).toContain('Next workspace⌘⇧Y');
    expect(bound.textContent).toContain('Focus the panel⌘⇧K');
    const card = preferencesCard(handle, {});
    expect(card.textContent?.match(/not bound/g)).toHaveLength(4);
    expect(card.querySelectorAll('.kv button')).toHaveLength(0);
    expect(card.querySelectorAll('.settings-actions.end button')).toHaveLength(1);
    // The settings come first, then the shortcuts, and the button that changes them ends the card.
    expect(card.lastElementChild?.matches('.settings-actions.end')).toBe(true);
    expect(card.lastElementChild?.previousElementSibling?.textContent).toContain('Keys');
    expect(card.querySelector('select')?.compareDocumentPosition(card.querySelector('.kv-end')!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    (card.querySelector('.settings-actions button') as HTMLButtonElement).click();
    expect(chrome.tabs.create).toHaveBeenCalledWith({ url: 'chrome://extensions/shortcuts' });
  });

  it('saves a theme, a density and the notifications switch as each is changed', () => {
    const card = preferencesCard(handle, {});
    const selects = [...card.querySelectorAll<HTMLSelectElement>('select')];
    selects[0]!.value = 'light';
    selects[0]!.dispatchEvent(new Event('change'));
    selects[1]!.value = 'compact';
    selects[1]!.dispatchEvent(new Event('change'));
    const [box, gates] = card.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    box!.checked = true;
    box!.dispatchEvent(new Event('change'));
    gates!.checked = true;
    gates!.dispatchEvent(new Event('change'));
    expect(changes).toEqual([{ theme: 'light' }, { density: 'compact' }, { notify: true }, { notifyGates: true }]);
  });

  it('starts each control from the saved value', () => {
    prefs = { ...prefs, theme: 'dark', density: 'compact', notify: true };
    const card = preferencesCard(handle, {});
    const selects = [...card.querySelectorAll<HTMLSelectElement>('select')];
    expect(selects.map((select) => select.value)).toEqual(['dark', 'compact']);
    expect(card.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true);
  });
});
