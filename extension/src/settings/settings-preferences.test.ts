// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ControlToHelper } from '../../../shared/protocol/protocol';
import { installChrome } from '../../testing/chrome-mock';
import { normalizePrefs, type Prefs } from '../app/prefs';
import type { PrefsHandle } from './settings-parts';
import { preferencesCard, shortcutsCard } from './settings-preferences';

let prefs: Prefs;
let changes: Partial<Prefs>[];
let sent: ControlToHelper[];
let fake: ReturnType<typeof installChrome>;
const send = (message: ControlToHelper) => (sent.push(message), true);
const handle: PrefsHandle = {
  get: () => prefs,
  set(change) {
    changes.push(change);
    prefs = { ...prefs, ...change };
  },
};

beforeEach(() => {
  fake = installChrome();
  sent = [];
  prefs = normalizePrefs(undefined);
  changes = [];
});
afterEach(() => vi.unstubAllGlobals());

describe('shortcutsCard', () => {
  it('lists each shortcut, or says there is none, ending in one way to change them', () => {
    const bound = shortcutsCard({ 'next-workspace': '⌘⇧Y', 'focus-panel': '⌘⇧K' });
    expect(bound.dataset.key).toBe('Keyboard shortcuts');
    expect(bound.textContent).toContain('Next workspace⌘⇧Y');
    expect(bound.textContent).toContain('Focus the panel⌘⇧K');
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
    const card = preferencesCard(handle, send);
    expect(card.textContent).not.toContain('not bound');
    expect(card.querySelector('.settings-actions')).toBeNull();
  });

  it('saves a theme, a density and the notifications switch as each is changed', () => {
    const card = preferencesCard(handle, send);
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

  it('saves a sound as it is picked and plays it, with nothing to play for the default or none', () => {
    const [, , waiting, finished] = preferencesCard(handle, send).querySelectorAll<HTMLSelectElement>('select');
    for (const [select, value] of [
      [waiting!, 'Glass'],
      [finished!, 'none'],
      [waiting!, 'default'],
    ] as const) {
      select.value = value;
      select.dispatchEvent(new Event('change'));
    }
    expect(changes).toEqual([{ soundWaiting: 'Glass' }, { soundFinished: 'none' }, { soundWaiting: 'default' }]);
    expect(sent).toEqual([{ type: 'playSound', sound: 'Glass' }]);
  });

  it('tests each sound with a real notification, even with notifications off', () => {
    prefs = { ...prefs, soundWaiting: 'Glass', soundFinished: 'none' };
    const [waiting, finished] = preferencesCard(handle, send).querySelectorAll<HTMLButtonElement>('button');
    waiting!.click();
    expect(sent).toEqual([{ type: 'playSound', sound: 'Glass' }]);
    expect(fake.mock.notifications.create).toHaveBeenLastCalledWith(
      expect.stringMatching(/^test-/),
      expect.objectContaining({ title: 'Test: acme/app needs your input', silent: true }),
    );
    finished!.click();
    expect(sent).toHaveLength(1);
    expect(fake.mock.notifications.create).toHaveBeenLastCalledWith(
      expect.stringMatching(/^test-/),
      expect.objectContaining({ title: 'Test: acme/app finished', silent: true }),
    );
  });

  it('starts each control from the saved value', () => {
    prefs = { ...prefs, theme: 'dark', density: 'compact', notify: true };
    const card = preferencesCard(handle, send);
    const selects = [...card.querySelectorAll<HTMLSelectElement>('select')];
    expect(selects.map((select) => select.value)).toEqual(['dark', 'compact', 'default', 'default']);
    expect(card.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true);
  });
});
