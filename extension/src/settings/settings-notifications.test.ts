// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ControlToHelper } from '../../../shared/protocol/protocol';
import { MAX_SOUND_BYTES, type PlayableSound } from '../../../shared/workspaces/notification-sounds';
import { installChrome } from '../../testing/chrome-mock';
import { NOTICE_KINDS, type NoticeKind, type NoticePref, normalizePrefs, type Prefs } from '../app/prefs';
import { createArming } from '../ui/dom';
import { notificationsCard, soundsCard } from './settings-notifications';
import type { PrefsHandle, SettingsContext } from './settings-parts';

const SOUNDS: PlayableSound[] = ['Glass', 'Ping', 'Bamboo', 'custom:chime.mp3', 'custom:horn.wav'];
let prefs: Prefs;
let sent: ControlToHelper[];
let connected: boolean;
let results: { ok: boolean; message: string }[];
let ctx: SettingsContext;
let fake: ReturnType<typeof installChrome>;
const handle: PrefsHandle = { get: () => prefs, set: (change) => void (prefs = { ...prefs, ...change }) };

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
});
afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const store = (notices: Partial<Record<NoticeKind, NoticePref>>) => void (prefs = normalizePrefs({ notices }));
/** The card, in the page so focus works. */
function mount(sounds: PlayableSound[] | undefined = SOUNDS): HTMLElement {
  const card = notificationsCard(ctx, handle, sounds);
  document.body.replaceChildren(card);
  return card;
}
const at = <T extends HTMLElement>(card: HTMLElement, key: string) => card.querySelector<T>(`[data-focus="${key}"]`)!;
const menu = (card: HTMLElement, kind: NoticeKind) => at<HTMLSelectElement>(card, `sound-${kind}`);
const options = (card: HTMLElement, kind: NoticeKind) => [...menu(card, kind).options].map((option) => option.textContent);
const chips = (card: HTMLElement) => [...card.querySelectorAll('.sound-play')].map((chip) => chip.textContent);
function pick(card: HTMLElement, kind: NoticeKind, value: string): void {
  const select = menu(card, kind);
  select.focus();
  select.value = value;
  select.dispatchEvent(new Event('change'));
}

describe('notificationsCard', () => {
  it('lists every kind, with the sounds of those that are on', () => {
    store({ review: { on: true, sound: 'none' } });
    const card = mount();
    expect(card.querySelectorAll('input[type="checkbox"]')).toHaveLength(NOTICE_KINDS.length + 1);
    expect([...card.querySelectorAll('select')]).toEqual([menu(card, 'review')]);
    expect(menu(card, 'review').value).toBe('none');
  });

  it('turns a kind on and off, showing its sounds and keeping focus on its switch', () => {
    const card = mount();
    const flip = () => {
      const box = at<HTMLInputElement>(card, 'notice-finished');
      box.focus();
      box.click();
    };
    flip();
    expect(prefs.notices.finished.on).toBe(true);
    expect(menu(card, 'finished').value).toBe('default');
    expect(document.activeElement).toBe(at(card, 'notice-finished'));
    flip();
    expect(prefs.notices.finished.on).toBe(false);
    expect(card.querySelector('select')).toBeNull();
  });

  it('mutes everything, keeping each kind’s choices, with a Test that is silent and sounds that still play when clicked', () => {
    store({ question: { on: true, sound: ['Glass'] }, finished: { on: true, sound: 'default' } });
    const { notices } = prefs;
    const card = mount();
    const hint = card.querySelector<HTMLElement>('.sound-hint')!;
    expect(hint.hidden).toBe(false);
    at(card, 'mute').click();
    expect(prefs).toMatchObject({ muted: true, notices });
    expect(hint.hidden).toBe(true);
    at(card, 'test-question').click();
    expect(fake.mock.notifications.create).toHaveBeenCalledWith(expect.stringMatching(/^test-/), expect.objectContaining({ silent: true }));
    expect(sent).toEqual([]);
    at(card, 'play-question-Glass').click();
    expect(sent).toEqual([{ type: 'playSound', sound: 'Glass' }]);
    at(card, 'mute').click();
    expect(prefs.muted).toBe(false);
    expect(hint.hidden).toBe(false);
  });

  it('adds each sound picked to the list and plays it, leaving the other kinds alone', () => {
    store({ question: { on: true, sound: 'default' } });
    const card = mount();
    pick(card, 'question', 'Glass');
    pick(card, 'question', 'custom:chime.mp3');
    expect(prefs.notices.question.sound).toEqual(['Glass', 'custom:chime.mp3']);
    expect(prefs.notices.finished.sound).toBe('default');
    expect(sent).toEqual([
      { type: 'playSound', sound: 'Glass' },
      { type: 'playSound', sound: 'custom:chime.mp3' },
    ]);
    expect(chips(card)).toEqual(['Glass', 'chime']);
    expect(options(card, 'question')).toEqual(['Add another sound…', 'macOS default', 'No sound', 'All 2 of your sounds', 'horn', 'Ping', 'Bamboo']);
    expect(document.activeElement).toBe(menu(card, 'question'));
  });

  it('adds all of your sounds at once', () => {
    store({ question: { on: true, sound: ['Glass', 'custom:horn.wav'] } });
    const card = mount();
    pick(card, 'question', 'all-own');
    expect(prefs.notices.question.sound).toEqual(['Glass', 'custom:horn.wav', 'custom:chime.mp3']);
    expect(options(card, 'question')).not.toContain('All 2 of your sounds');
  });

  it('puts the default or silence in place of the list, the default heard through a sample notification', () => {
    store({ question: { on: true, sound: ['Glass', 'Ping'] } });
    const card = mount();
    pick(card, 'question', 'add');
    expect(prefs.notices.question.sound).toEqual(['Glass', 'Ping']);
    pick(card, 'question', 'none');
    expect(prefs.notices.question.sound).toBe('none');
    expect(fake.mock.notifications.create).not.toHaveBeenCalled();
    pick(card, 'question', 'default');
    expect(prefs.notices.question.sound).toBe('default');
    expect(fake.mock.notifications.create).toHaveBeenCalledWith(expect.stringMatching(/^test-/), expect.objectContaining({ silent: false }));
    expect(chips(card)).toEqual([]);
  });

  it('plays a sound on the list, and takes one off; the last one off leaves the default', () => {
    store({ question: { on: true, sound: ['Glass', 'custom:gone.mp3'] } });
    const card = mount();
    expect(chips(card)).toEqual(['Glass', 'gone (missing)']);
    at(card, 'play-question-Glass').click();
    expect(sent).toEqual([{ type: 'playSound', sound: 'Glass' }]);
    const remove = () => card.querySelector<HTMLButtonElement>('.sound-remove')!;
    remove().click();
    expect(prefs.notices.question.sound).toEqual(['custom:gone.mp3']);
    expect(document.activeElement).toBe(menu(card, 'question'));
    remove().click();
    expect(prefs.notices.question.sound).toBe('default');
  });

  it('tests a kind with a real notification, playing one of its sounds', () => {
    store({ finished: { on: true, sound: ['Glass', 'Ping'] } });
    at(mount(), 'test-finished').click();
    expect(sent).toEqual([{ type: 'playSound', sound: expect.stringMatching(/^(Glass|Ping)$/) }]);
    expect(fake.mock.notifications.create).toHaveBeenCalledWith(
      expect.stringMatching(/^test-/),
      expect.objectContaining({ title: 'Test: acme/app finished', silent: true }),
    );
  });

  it('says where macOS turns its default sound off, while a kind that is on uses it', () => {
    const card = mount();
    const hint = card.querySelector<HTMLElement>('.sound-hint')!;
    expect(hint.hidden).toBe(true);
    at(card, 'notice-question').click();
    expect(hint.hidden).toBe(false);
    pick(card, 'question', 'Glass');
    expect(hint.hidden).toBe(true);
  });

  it('offers the system sounds with an older helper', () => {
    store({ question: { on: true, sound: 'default' } });
    const card = notificationsCard(ctx, handle);
    expect(options(card, 'question')).toContain('Submarine');
  });
});

describe('soundsCard', () => {
  let find: { query: string };
  beforeEach(() => (find = { query: '' }));
  const mountSounds = (sounds: PlayableSound[] = SOUNDS): HTMLElement => {
    const card = soundsCard(ctx, handle, sounds, find);
    document.body.replaceChildren(card);
    return card;
  };

  it('lists only your own sounds, counted, each played by its name', () => {
    const card = mountSounds(['Glass', 'custom:chime.mp3', 'custom:horn.wav']);
    expect(card.querySelector('h3')!.textContent).toBe('Your sounds · 2');
    expect([...card.querySelectorAll('.own-sound-play')].map((play) => play.textContent)).toEqual(['chime', 'horn']);
    card.querySelector<HTMLButtonElement>('[aria-label="Play horn"]')!.click();
    expect(sent).toEqual([{ type: 'playSound', sound: 'custom:horn.wav' }]);
  });

  it('has a search once the list is long, kept through a redraw and cleared by Escape', () => {
    expect(at(mountSounds(), 'sound-search')).toBeNull();
    const many = Array.from({ length: 9 }, (_, n): PlayableSound => `custom:bell ${n}.mp3`).concat('custom:Door horn.wav');
    let card = mountSounds(many);
    const box = () => at<HTMLInputElement>(card, 'sound-search');
    const shown = () =>
      [...card.querySelectorAll<HTMLElement>('.own-sounds li')].filter((line) => !line.hidden).map((line) => line.querySelector('span')!.textContent);
    const search = (value: string) => {
      box().value = value;
      box().dispatchEvent(new Event('input', { bubbles: true }));
    };
    search('horn DOOR');
    expect(shown()).toEqual(['Door horn']);
    card = mountSounds(many);
    expect(box().value).toBe('horn DOOR');
    expect(shown()).toEqual(['Door horn']);
    search('quack');
    expect(card.querySelector<HTMLElement>('.own-sounds')!.hidden).toBe(true);
    expect([...card.querySelectorAll<HTMLElement>('.settings-note')].filter((note) => !note.hidden).map((note) => note.textContent)).toEqual([
      'No sounds match.',
    ]);
    const left = vi.fn();
    document.addEventListener('keydown', left, { once: true });
    box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(left).not.toHaveBeenCalled();
    document.removeEventListener('keydown', left);
    expect(shown()).toHaveLength(10);
  });

  it('says what it is for while there are none', () => {
    const card = mountSounds(['Glass']);
    expect(card.querySelector('.own-sounds')).toBeNull();
    expect(card.textContent).toContain('Add sound files of your own');
    expect(at(card, 'add-sound')).not.toBeNull();
  });

  it('adds several sound files at once, and says why one was not added', async () => {
    const inputs: HTMLInputElement[] = [];
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
      inputs.push(this);
    });
    const add = at(mountSounds(), 'add-sound');
    const choose = (...files: File[]) => {
      add.click();
      expect(inputs.at(-1)!.multiple).toBe(true);
      Object.defineProperty(inputs.at(-1)!, 'files', { value: files });
      inputs.at(-1)!.dispatchEvent(new Event('change'));
    };
    choose(new File(['ding'], 'ding.mp3'), new File([new Uint8Array(MAX_SOUND_BYTES + 1)], 'song.wav'), new File(['dong'], 'dong.mp3'));
    await vi.waitFor(() =>
      expect(sent).toEqual([
        { type: 'admin', request: { action: 'addSound', name: 'ding.mp3', data: btoa('ding') } },
        { type: 'admin', request: { action: 'addSound', name: 'dong.mp3', data: btoa('dong') } },
      ]),
    );
    expect(results).toEqual([{ ok: false, message: 'song.wav is over 5 MB, so it was not added.' }]);
    connected = false;
    choose(new File(['ding'], 'ding.mp3'));
    await vi.waitFor(() => expect(results.at(-1)!.message).toContain('not connected'));
    expect(sent).toHaveLength(2);
  });

  it('asks twice before removing a sound, and takes it off every list', () => {
    store({
      question: { on: true, sound: ['custom:chime.mp3'] },
      finished: { on: false, sound: ['Glass', 'custom:chime.mp3'] },
      review: { on: true, sound: 'none' },
    });
    const press = () => mountSounds().querySelector<HTMLButtonElement>('[aria-label="Remove chime"]')!.click();
    press();
    expect(sent).toEqual([]);
    press();
    expect(sent).toEqual([{ type: 'admin', request: { action: 'removeSound', sound: 'custom:chime.mp3' } }]);
    expect(prefs.notices.question).toEqual({ on: true, sound: 'default' });
    expect(prefs.notices.finished).toEqual({ on: false, sound: ['Glass'] });
    expect(prefs.notices.review.sound).toBe('none');
  });
});
