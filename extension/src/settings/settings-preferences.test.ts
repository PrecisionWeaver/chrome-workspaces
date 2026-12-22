// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ControlToHelper } from '../../../shared/protocol/protocol';
import { MAX_SOUND_BYTES, type PlayableSound } from '../../../shared/workspaces/notification-sounds';
import { installChrome } from '../../testing/chrome-mock';
import { normalizePrefs, type Prefs } from '../app/prefs';
import { createArming } from '../ui/dom';
import type { PrefsHandle, SettingsContext } from './settings-parts';
import { preferencesCard, shortcutsCard } from './settings-preferences';

let prefs: Prefs;
let changes: Partial<Prefs>[];
let sent: ControlToHelper[];
let fake: ReturnType<typeof installChrome>;
let connected: boolean;
let results: { ok: boolean; message: string }[];
let ctx: SettingsContext;
const SOUNDS: PlayableSound[] = ['Glass', 'Bamboo', 'custom:My chime.mp3'];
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
  connected = true;
  results = [];
  ctx = {
    send: (message) => connected && (sent.push(message), true),
    request: () => {},
    render: () => {},
    showResult: (result) => void results.push(result),
    arming: createArming(() => {}, 4000),
  };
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
    expect([...bound.querySelectorAll('kbd')].map((key) => key.textContent)).toEqual(['⌘⇧K', '⌘⇧Y', '⌘K', '⌘F', '⌘I', '⇧⏎']);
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
    const card = preferencesCard(ctx, handle, SOUNDS);
    expect(card.textContent).not.toContain('not bound');
    expect(card.querySelector('.settings-actions')).toBeNull();
  });

  it('saves a theme, a density, the collapsed list’s figure and the notifications switch as each is changed', () => {
    const card = preferencesCard(ctx, handle, SOUNDS);
    const selects = [...card.querySelectorAll<HTMLSelectElement>('select')];
    selects[0]!.value = 'light';
    selects[0]!.dispatchEvent(new Event('change'));
    selects[1]!.value = 'compact';
    selects[1]!.dispatchEvent(new Event('change'));
    selects[2]!.value = 'week';
    selects[2]!.dispatchEvent(new Event('change'));
    const [box, gates] = card.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    box!.checked = true;
    box!.dispatchEvent(new Event('change'));
    gates!.checked = true;
    gates!.dispatchEvent(new Event('change'));
    expect(changes).toEqual([{ theme: 'light' }, { density: 'compact' }, { figure: 'week' }, { notify: true }, { notifyGates: true }]);
  });

  it('saves a sound as it is picked and lets it be heard, the default through a sample notification', () => {
    const [, , , waiting, finished] = preferencesCard(ctx, handle, SOUNDS).querySelectorAll<HTMLSelectElement>('select');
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
    expect(fake.mock.notifications.create).toHaveBeenCalledOnce();
    expect(fake.mock.notifications.create).toHaveBeenCalledWith(expect.stringMatching(/^test-/), expect.objectContaining({ silent: false }));
  });

  it('groups the sounds by kind, keeps one that has gone in view, and offers the system ones to an older helper', () => {
    prefs = { ...prefs, soundWaiting: 'custom:gone.mp3' };
    const options = (card: HTMLElement) => [...card.querySelectorAll('select')[3]!.querySelectorAll('option')].map((option) => option.textContent);
    const card = preferencesCard(ctx, handle, SOUNDS);
    expect(options(card)).toEqual(['macOS default', 'None', 'gone (missing)', 'My chime', 'Glass', 'Bamboo']);
    expect(card.querySelectorAll('select')[3]!.value).toBe('custom:gone.mp3');
    expect([...card.querySelectorAll('select')[3]!.querySelectorAll('optgroup')].map((group) => group.label)).toEqual([
      'Your sounds',
      'System sounds',
      'Alert tones',
    ]);
    const older = preferencesCard(ctx, handle);
    expect(options(older)).toContain('Submarine');
    expect(older.querySelector('.own-sounds')).toBeNull();
  });

  it('says where macOS turns its default sound off, while either sound is the default', () => {
    const card = preferencesCard(ctx, handle, SOUNDS);
    const hint = card.querySelector<HTMLElement>('.sound-hint')!;
    expect(hint.hidden).toBe(false);
    for (const select of [...card.querySelectorAll('select')].slice(3)) {
      select.value = 'Glass';
      select.dispatchEvent(new Event('change'));
    }
    expect(hint.hidden).toBe(true);
  });

  it('adds a sound file, and says why one was not added', async () => {
    const inputs: HTMLInputElement[] = [];
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
      inputs.push(this);
    });
    const add = [...preferencesCard(ctx, handle, SOUNDS).querySelectorAll('button')].find((button) => button.textContent === 'Add sound…')!;
    const choose = (file: File) => {
      add.click();
      Object.defineProperty(inputs.at(-1)!, 'files', { value: [file] });
      inputs.at(-1)!.dispatchEvent(new Event('change'));
    };
    choose(new File(['ding'], 'ding.mp3'));
    await vi.waitFor(() => expect(sent).toEqual([{ type: 'admin', request: { action: 'addSound', name: 'ding.mp3', data: btoa('ding') } }]));
    choose(new File([new Uint8Array(MAX_SOUND_BYTES + 1)], 'song.wav'));
    expect(results.at(-1)).toEqual({ ok: false, message: 'song.wav is over 5 MB, so it was not added.' });
    connected = false;
    choose(new File(['ding'], 'ding.mp3'));
    await vi.waitFor(() => expect(results.at(-1)!.message).toContain('not connected'));
    expect(sent).toHaveLength(1);
  });

  it('asks twice before removing a sound, and puts what used it back on the default', () => {
    prefs = { ...prefs, soundWaiting: 'custom:My chime.mp3', soundFinished: 'Glass' };
    const press = () => preferencesCard(ctx, handle, SOUNDS).querySelector<HTMLButtonElement>('[aria-label="Remove My chime"]')!.click();
    press();
    expect(sent).toEqual([]);
    press();
    expect(sent).toEqual([{ type: 'admin', request: { action: 'removeSound', sound: 'custom:My chime.mp3' } }]);
    expect(changes).toEqual([{ soundWaiting: 'default' }]);
  });

  it('tests each sound with a real notification, even with notifications off', () => {
    prefs = { ...prefs, soundWaiting: 'Glass', soundFinished: 'none' };
    const [waiting, finished] = preferencesCard(ctx, handle, SOUNDS).querySelectorAll<HTMLButtonElement>('button');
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
    prefs = { ...prefs, theme: 'dark', density: 'compact', figure: 'memory', notify: true };
    const card = preferencesCard(ctx, handle, SOUNDS);
    const selects = [...card.querySelectorAll<HTMLSelectElement>('select')];
    expect(selects.map((select) => select.value)).toEqual(['dark', 'compact', 'memory', 'default', 'default']);
    expect(card.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true);
  });
});
