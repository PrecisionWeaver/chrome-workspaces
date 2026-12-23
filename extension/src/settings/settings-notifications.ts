import {
  type CustomSound,
  customFile,
  isAlertTone,
  isCustomSound,
  isPlayableSound,
  isSystemSound,
  MAX_SOUND_BYTES,
  type PlayableSound,
  SOUND_EXTENSIONS,
  type SoundChoice,
  SYSTEM_SOUNDS,
  soundChoice,
  soundLabel,
} from '../../../shared/workspaces/notification-sounds';
import { showNotification } from '../app/notify';
import { NOTICE_KINDS, type NoticeKind, type NoticePref } from '../app/prefs';
import { el, icon } from '../ui/dom';
import { keepFocus } from '../ui/focus';
import { readBase64 } from '../ui/read-base64';
import { actions, card, guarded, plain, type PrefsHandle, type SettingsContext } from './settings-parts';

/** What each kind is called, when it comes, and the notification its Test shows. */
const KINDS: Record<NoticeKind, { label: string; hint: string; title: string; message: string }> = {
  question: { label: 'Claude asks a question', hint: '', title: 'acme/app needs your input', message: 'Which of the two should I build?' },
  permission: {
    label: 'Claude needs permission',
    hint: '',
    title: 'acme/app needs your permission',
    message: 'Claude needs your permission to use Bash',
  },
  error: {
    label: 'Claude stops on an error',
    hint: 'A usage limit, a server error, a sign-in that ran out.',
    title: 'acme/app stopped on an error',
    message: 'API Error: 500 Internal server error',
  },
  gate: {
    label: 'A loop stops at a gate',
    hint: 'A step that waits for you to press Enter.',
    title: 'acme/app needs your input',
    message: 'The loop is at a gate.',
  },
  loopFinished: {
    label: 'A loop finishes',
    hint: 'Its last step was answered. Not when you stop it.',
    title: 'acme/app finished Review a pull request',
    message: 'The loop ran all of its steps.',
  },
  finished: { label: 'Claude finishes', hint: '', title: 'acme/app finished', message: 'Claude is idle again.' },
  reminder: {
    label: 'Still waiting after a minute',
    hint: 'Claude finished and you have not replied.',
    title: 'acme/app is still waiting for you',
    message: 'Claude finished a minute ago.',
  },
  compacted: {
    label: 'Claude compacts the conversation',
    hint: 'By itself, when the context fills. Not when you run /compact.',
    title: 'acme/app compacted its conversation',
    message: 'Earlier messages were summarised to make room.',
  },
  review: { label: 'Your review is requested', hint: '', title: 'octocat wants your review on app#42', message: 'Round the order total once' },
  checks: { label: 'Checks fail on your PR', hint: '', title: 'Checks failed on app#42', message: 'Round the order total once' },
  mergeable: {
    label: 'Your PR can merge',
    hint: 'Approved, checks passing, no conflicts.',
    title: 'app#42 can merge',
    message: 'Round the order total once',
  },
};

const SOUND_GROUPS: [label: string, is: (sound: PlayableSound) => boolean][] = [
  ['Your sounds', isCustomSound],
  ['System sounds', isSystemSound],
  ['Alert tones', isAlertTone],
];

/** The menu's own entries, which are not sounds: what it says while there is a list, and the one that adds every sound of yours. */
const ADD = 'add';
const ALL_OWN = 'all-own';

/** Picks the default, silence, or a sound to add to the list; those already on it are left out. */
function soundSelect(choice: SoundChoice, sounds: readonly PlayableSound[]): HTMLSelectElement {
  const option = (value: string, label: string) => Object.assign(el('option', label), { value });
  const select = el('select', '', 'pref-select');
  const list = typeof choice === 'string' ? [] : choice;
  if (list.length > 0) select.append(option(ADD, 'Add another sound…'));
  select.append(option('default', 'macOS default'), option('none', 'No sound'));
  const own = sounds.filter(isCustomSound);
  for (const [label, is] of SOUND_GROUPS) {
    const group = Object.assign(el('optgroup'), { label });
    const left = sounds.filter((sound) => is(sound) && !list.includes(sound));
    if (is === isCustomSound && own.length > 1 && left.length > 0) group.append(option(ALL_OWN, `All ${own.length} of your sounds`));
    group.append(...left.map((sound) => option(sound, soundLabel(sound))));
    if (group.childElementCount > 0) select.append(group);
  }
  select.value = typeof choice === 'string' ? choice : ADD;
  return select;
}

/** One kind of notification: its switch and, while it is on, its sounds. It redraws itself, as the view leaves a card alone while a menu in it has focus. */
function noticeRow(kind: NoticeKind, ctx: SettingsContext, prefs: PrefsHandle, sounds: readonly PlayableSound[], changed: () => void): HTMLElement {
  const { label, hint, title, message } = KINDS[kind];
  const node = el('div', '', 'notice');
  const set = (change: Partial<NoticePref>) => {
    const { notices } = prefs.get();
    prefs.set({ notices: { ...notices, [kind]: { ...notices[kind], ...change } } });
    keepFocus(node, draw);
    changed();
  };
  // A new id each time: Chrome updates a notification shown again under the same one without a new banner.
  const sample = () =>
    showNotification(`test-${Date.now()}`, { title: `Test: ${title}`, message, sound: prefs.get().notices[kind].sound, muted: prefs.get().muted }, ctx.send);
  const hear = (sound: PlayableSound) => void ctx.send({ type: 'playSound', sound });

  function pick(value: string, list: readonly PlayableSound[]): void {
    if (value === ADD) return;
    if (value === ALL_OWN) set({ sound: soundChoice([...list, ...sounds.filter(isCustomSound)]) });
    else if (isPlayableSound(value)) {
      set({ sound: [...list, value] });
      hear(value);
    } else {
      set({ sound: value === 'none' ? 'none' : 'default' });
      // Only macOS can play its default, and only with a notification.
      if (value === 'default') sample();
    }
  }

  function soundChip(sound: PlayableSound, list: readonly PlayableSound[]): HTMLElement {
    const chip = el('span', '', 'sound-chip');
    const name = soundLabel(sound);
    const play = el('button', '', 'sound-play');
    play.type = 'button';
    play.append(icon('play'), el('span', sounds.includes(sound) ? name : `${name} (missing)`));
    play.title = `Play ${name}`;
    play.dataset.focus = `play-${kind}-${sound}`;
    play.addEventListener('click', () => hear(sound));
    const remove = el('button', '', 'sound-remove');
    remove.type = 'button';
    remove.append(icon('x'));
    remove.title = 'Take it off this list';
    remove.setAttribute('aria-label', `Take ${name} off: ${label}`);
    remove.addEventListener('click', () => {
      set({ sound: soundChoice(list.filter((other) => other !== sound)) });
      // The button is gone, so the keyboard goes to the menu that puts a sound back.
      node.querySelector('select')?.focus();
    });
    chip.append(play, remove);
    return chip;
  }

  function draw(): void {
    const { on, sound } = prefs.get().notices[kind];
    const list = typeof sound === 'string' ? [] : sound;
    const toggle = el('label', '', 'pref');
    const box = Object.assign(el('input'), { type: 'checkbox', checked: on });
    box.dataset.focus = `notice-${kind}`;
    box.addEventListener('change', () => set({ on: box.checked }));
    toggle.append(box, el('span', label, 'pref-label'));
    if (hint) toggle.append(el('span', hint, 'pref-hint'));
    node.replaceChildren(toggle);
    if (!on) return;
    const select = soundSelect(sound, sounds);
    select.setAttribute('aria-label', `Sound: ${label}`);
    select.dataset.focus = `sound-${kind}`;
    select.addEventListener('change', () => pick(select.value, list));
    const test = plain('Test', sample, list.length > 1 ? 'Show a sample notification with one of these sounds' : 'Show a sample notification with this sound');
    test.setAttribute('aria-label', `Test: ${label}`);
    test.dataset.focus = `test-${kind}`;
    const controls = el('div', '', 'notice-sound');
    controls.append(select, test);
    node.append(controls);
    if (list.length === 0) return;
    const chips = el('div', '', 'sound-chips');
    chips.append(...list.map((each) => soundChip(each, list)));
    node.append(chips);
  }
  draw();
  return node;
}

async function addSound(ctx: SettingsContext, file: File): Promise<void> {
  if (file.size > MAX_SOUND_BYTES) {
    ctx.showResult({ ok: false, message: `${file.name} is over ${MAX_SOUND_BYTES / (1024 * 1024)} MB, so it was not added.` });
    return;
  }
  try {
    const data = await readBase64(file);
    if (!ctx.send({ type: 'admin', request: { action: 'addSound', name: file.name, data } }))
      ctx.showResult({ ok: false, message: `The helper is not connected, so ${file.name} was not added.` });
  } catch {
    ctx.showResult({ ok: false, message: `Could not read ${file.name}.` });
  }
}

/** Takes a sound that is being removed off every list it is on. */
function dropSound(prefs: PrefsHandle, sound: CustomSound): void {
  const { notices } = prefs.get();
  const without = (choice: SoundChoice): SoundChoice => (typeof choice === 'string' ? choice : soundChoice(choice.filter((other) => other !== sound)));
  const next = Object.fromEntries(NOTICE_KINDS.map((kind) => [kind, { ...notices[kind], sound: without(notices[kind].sound) }]));
  prefs.set({ notices: next as Record<NoticeKind, NoticePref> });
}

/** What is typed in the sounds' own search, kept outside the card because every poll draws the card again. */
export interface SoundSearch {
  query: string;
}

/** About how many sounds the list shows before it scrolls. */
const SOUNDS_IN_VIEW = 7;

function soundSearch(find: SoundSearch, narrow: () => void): HTMLInputElement {
  const box = Object.assign(el('input', '', 'sound-search'), {
    type: 'search',
    placeholder: 'Search your sounds',
    value: find.query,
    autocomplete: 'off',
    spellcheck: false,
  });
  box.setAttribute('aria-label', 'Search your sounds');
  box.dataset.focus = 'sound-search';
  const set = (query: string) => {
    find.query = query;
    narrow();
  };
  box.addEventListener('input', () => set(box.value));
  box.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !box.value) return;
    // Clears the search rather than leaving Settings.
    event.stopPropagation();
    event.preventDefault();
    box.value = '';
    set('');
  });
  return box;
}

/** The sounds the user added, each played by its name and with a way to remove it, in a list that scrolls once it is long, and the button that adds more. */
export function soundsCard(ctx: SettingsContext, prefs: PrefsHandle, all: readonly PlayableSound[], find: SoundSearch): HTMLElement {
  const sounds = all.filter(isCustomSound);
  const add = plain(
    'Add sounds…',
    () => {
      const input = Object.assign(el('input'), { type: 'file', multiple: true, accept: SOUND_EXTENSIONS.map((extension) => `.${extension}`).join(',') });
      input.addEventListener('change', async () => {
        // One at a time, so a pile of files is not all held in memory at once.
        for (const file of [...(input.files ?? [])]) await addSound(ctx, file);
      });
      input.click();
    },
    'AIFF, WAV, MP3, M4A, M4R, AAC or CAF files; the first 10 seconds of each are played',
  );
  add.dataset.focus = 'add-sound';
  const list = el('ul', '', 'own-sounds');
  const none = el('p', 'No sounds match.', 'settings-note');
  const rows = sounds.map((sound) => ({ name: soundLabel(sound).toLowerCase(), line: ownSound(ctx, prefs, sound) }));
  list.append(...rows.map(({ line }) => line));
  const narrow = () => {
    const words = find.query.toLowerCase().split(/\s+/).filter(Boolean);
    for (const { name, line } of rows) line.hidden = !words.every((word) => name.includes(word));
    list.hidden = rows.every(({ line }) => line.hidden);
    none.hidden = !list.hidden;
  };
  // A list that fits needs no search, unless one is under way as sounds are removed.
  const searchable = sounds.length > SOUNDS_IN_VIEW || (sounds.length > 0 && find.query !== '');
  if (!searchable) find.query = '';
  narrow();
  return card(
    sounds.length > 0 ? `Your sounds · ${sounds.length}` : 'Your sounds',
    ...(searchable ? [soundSearch(find, narrow)] : []),
    ...(sounds.length > 0 ? [list, none] : [el('p', 'Add sound files of your own, then pick them for any notification.', 'settings-note')]),
    actions(add),
  );
}

function ownSound(ctx: SettingsContext, prefs: PrefsHandle, sound: CustomSound): HTMLElement {
  const name = soundLabel(sound);
  const play = el('button', '', 'own-sound-play');
  play.type = 'button';
  play.append(icon('play'), el('span', name));
  play.title = `Play ${customFile(sound)}`;
  play.setAttribute('aria-label', `Play ${name}`);
  play.dataset.focus = `own-${sound}`;
  play.addEventListener('click', () => void ctx.send({ type: 'playSound', sound }));
  const remove = guarded(ctx, `remove-${sound}`, 'Remove', 'Remove it?', () => {
    if (ctx.send({ type: 'admin', request: { action: 'removeSound', sound } })) dropSound(prefs, sound);
  });
  remove.setAttribute('aria-label', `Remove ${name}`);
  const line = el('li');
  line.append(play, remove);
  return line;
}

/** The switch over all of them: it leaves each kind's own switch and sounds as they are. */
function muteRow(prefs: PrefsHandle, changed: () => void): HTMLElement {
  const row = el('label', '', 'pref');
  const box = Object.assign(el('input'), { type: 'checkbox', checked: prefs.get().muted });
  box.dataset.focus = 'mute';
  box.addEventListener('change', () => {
    prefs.set({ muted: box.checked });
    changed();
  });
  row.append(
    box,
    el('span', 'Mute everything', 'pref-label'),
    el('span', 'Notifications still show, without a sound. Your choices below are kept.', 'pref-hint'),
  );
  return row;
}

/** What there is a desktop notification for, and the sounds of each. `sounds` is absent from a helper that plays only the system's. */
export function notificationsCard(ctx: SettingsContext, prefs: PrefsHandle, sounds?: readonly PlayableSound[]): HTMLElement {
  const hint = el(
    'p',
    'No sound with macOS default? In System Settings → Notifications → Google Chrome, turn on “Play sound for notification”.',
    'settings-note sound-hint',
  );
  const showHint = () => {
    const { notices, muted } = prefs.get();
    hint.hidden = muted || !Object.values(notices).some(({ on, sound }) => on && sound === 'default');
  };
  showHint();
  return card(
    'Notifications',
    muteRow(prefs, showHint),
    el('p', 'With more than one sound, each notification plays one at random.', 'settings-note'),
    ...NOTICE_KINDS.map((kind) => noticeRow(kind, ctx, prefs, sounds ?? SYSTEM_SOUNDS, showHint)),
    hint,
  );
}
