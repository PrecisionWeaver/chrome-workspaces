import { DENSITIES, THEMES } from '../../../shared/lib/keynav';
import {
  type CustomSound,
  customFile,
  isAlertTone,
  isCustomSound,
  isPlayableSound,
  isSystemSound,
  MAX_SOUND_BYTES,
  type NotificationSound,
  type PlayableSound,
  SOUND_EXTENSIONS,
  SYSTEM_SOUNDS,
  soundLabel,
} from '../../../shared/workspaces/notification-sounds';
import { showNotification } from '../app/notify';
import { FIGURES, type FigureId } from '../app/prefs';
import { el } from '../ui/dom';
import { readBase64 } from '../ui/read-base64';
import { card, endActions, guarded, plain, type PrefsHandle, row, type SettingsContext } from './settings-parts';

function checkbox(label: string, checked: boolean, onChange: (value: boolean) => void, hint = ''): HTMLElement {
  const wrapper = el('label', '', 'pref');
  const box = el('input');
  box.type = 'checkbox';
  box.checked = checked;
  box.addEventListener('change', () => onChange(box.checked));
  wrapper.append(box, el('span', label, 'pref-label'));
  if (hint) wrapper.append(el('span', hint, 'pref-hint'));
  return wrapper;
}

function choice<T extends string>(
  label: string,
  values: readonly T[],
  current: T,
  onChange: (value: T) => void,
  name = (value: T): string => value[0].toUpperCase() + value.slice(1),
): HTMLElement {
  const wrapper = el('label', '', 'pref');
  const select = el('select', '', 'pref-select');
  select.append(...values.map((value) => Object.assign(el('option', name(value)), { value, selected: value === current })));
  select.addEventListener('change', () => onChange(select.value as T));
  wrapper.append(el('span', label, 'pref-label'), select);
  return wrapper;
}

const SOUND_ROWS = [
  { pref: 'soundWaiting', label: 'Sound when waiting', title: 'Test: acme/app needs your input', message: 'This is how a workspace waiting for you sounds.' },
  { pref: 'soundFinished', label: 'Sound when finished', title: 'Test: acme/app finished', message: 'This is how a workspace that finished sounds.' },
] as const;

const SOUND_KINDS: [label: string, is: (sound: PlayableSound) => boolean][] = [
  ['Your sounds', isCustomSound],
  ['System sounds', isSystemSound],
  ['Alert tones', isAlertTone],
];

/** The sounds to pick from, by kind; one picked before that this Mac no longer has stays listed, as gone. */
function soundSelect(current: NotificationSound, sounds: readonly PlayableSound[]): HTMLSelectElement {
  const option = (value: NotificationSound, label: string) => Object.assign(el('option', label), { value });
  const select = el('select', '', 'pref-select');
  select.append(option('default', 'macOS default'), option('none', 'None'));
  if (isPlayableSound(current) && !sounds.includes(current)) select.append(option(current, `${soundLabel(current)} (missing)`));
  for (const [label, is] of SOUND_KINDS) {
    const group = Object.assign(el('optgroup'), { label });
    group.append(...sounds.filter(is).map((sound) => option(sound, soundLabel(sound))));
    if (group.childElementCount > 0) select.append(group);
  }
  select.value = current;
  return select;
}

/** A notification's sound, heard as it is picked, with a button that shows a real notification, even with notifications off. */
function soundRow(
  { pref, label, title, message }: (typeof SOUND_ROWS)[number],
  ctx: SettingsContext,
  prefs: PrefsHandle,
  sounds: readonly PlayableSound[],
  picked: () => void,
): HTMLElement {
  // A new id each time: Chrome updates a notification shown again under the same one without a new banner.
  const sample = () => showNotification(`test-${Date.now()}`, { title, message, sound: prefs.get()[pref] }, ctx.send);
  const wrapper = el('label', '', 'pref');
  const select = soundSelect(prefs.get()[pref], sounds);
  select.addEventListener('change', () => {
    const sound = select.value as NotificationSound;
    prefs.set({ [pref]: sound });
    if (isPlayableSound(sound)) ctx.send({ type: 'playSound', sound });
    // Only macOS can play its default, and only with a notification.
    else if (sound === 'default') sample();
    picked();
  });
  const test = plain('Test', sample, 'Show a sample notification with this sound');
  test.setAttribute('aria-label', `Test: ${label}`);
  test.dataset.focus = `test-${pref}`;
  wrapper.append(el('span', label, 'pref-label'), select, test);
  return wrapper;
}

async function addSound(ctx: SettingsContext, file: File): Promise<void> {
  if (file.size > MAX_SOUND_BYTES) {
    ctx.showResult({ ok: false, message: `${file.name} is over ${MAX_SOUND_BYTES / (1024 * 1024)} MB, so it was not added.` });
    return;
  }
  try {
    const data = await readBase64(file);
    if (!ctx.send({ type: 'admin', request: { action: 'addSound', name: file.name, data } }))
      ctx.showResult({ ok: false, message: 'The helper is not connected, so the sound was not added.' });
  } catch {
    ctx.showResult({ ok: false, message: `Could not read ${file.name}.` });
  }
}

/** The sounds the user added, each with a way to remove it, and the button that adds one. */
function ownSounds(ctx: SettingsContext, prefs: PrefsHandle, sounds: readonly CustomSound[]): HTMLElement {
  const list = el('div', '', 'own-sounds');
  const add = plain(
    'Add sound…',
    () => {
      const input = Object.assign(el('input'), { type: 'file', accept: SOUND_EXTENSIONS.map((extension) => `.${extension}`).join(',') });
      input.addEventListener('change', () => {
        const file = input.files?.[0];
        if (file) void addSound(ctx, file);
      });
      input.click();
    },
    'An AIFF, WAV, MP3, M4A, M4R, AAC or CAF file; the first 10 seconds are played',
  );
  add.dataset.focus = 'add-sound';
  list.append(row('Your sounds', add));
  for (const sound of sounds) {
    const remove = guarded(ctx, `remove-${sound}`, 'Remove', 'Remove it?', () => {
      if (!ctx.send({ type: 'admin', request: { action: 'removeSound', sound } })) return;
      for (const { pref } of SOUND_ROWS) if (prefs.get()[pref] === sound) prefs.set({ [pref]: 'default' });
    });
    remove.setAttribute('aria-label', `Remove ${soundLabel(sound)}`);
    list.append(row(soundLabel(sound), remove, customFile(sound)));
  }
  return list;
}

/** The rows that choose what a notification sounds like. `sounds` is absent from a helper that plays only the system's and keeps none. */
function soundRows(ctx: SettingsContext, prefs: PrefsHandle, sounds: readonly PlayableSound[] | undefined): HTMLElement[] {
  const hint = el(
    'p',
    'No sound with macOS default? In System Settings → Notifications → Google Chrome, turn on “Play sound for notification”.',
    'settings-note sound-hint',
  );
  const showHint = () => {
    hint.hidden = !SOUND_ROWS.some(({ pref }) => prefs.get()[pref] === 'default');
  };
  showHint();
  const rows = SOUND_ROWS.map((sound) => soundRow(sound, ctx, prefs, sounds ?? SYSTEM_SOUNDS, showHint));
  return [...rows, hint, ...(sounds ? [ownSounds(ctx, prefs, sounds.filter(isCustomSound))] : [])];
}

/** The extension's commands, in the order the card lists them; the names are the keys of `commands` in the manifest. */
export const SHORTCUTS = [
  ['_execute_action', 'Open the panel'],
  ['focus-panel', 'Focus the panel'],
  ['next-workspace', 'Next workspace'],
  ['prev-workspace', 'Previous workspace'],
] as const;

/** Theme, density, the collapsed list's figure and notifications; each change is saved as it is made. */
export function preferencesCard(ctx: SettingsContext, prefs: PrefsHandle, sounds?: readonly PlayableSound[]): HTMLElement {
  return card(
    'Preferences',
    choice('Theme', THEMES, prefs.get().theme, (theme) => {
      prefs.set({ theme });
    }),
    choice('Density', DENSITIES, prefs.get().density, (density) => {
      prefs.set({ density });
    }),
    choice(
      'Collapsed list shows',
      Object.keys(FIGURES) as FigureId[],
      prefs.get().figure,
      (figure) => {
        prefs.set({ figure });
      },
      (figure) => FIGURES[figure],
    ),
    checkbox(
      'Desktop notifications',
      prefs.get().notify,
      (notify) => prefs.set({ notify }),
      'When a workspace starts waiting for input or finishes. The toolbar icon always counts those that need you, or those that finished when none do.',
    ),
    checkbox(
      'Notify at loop gates',
      prefs.get().notifyGates,
      (notifyGates) => prefs.set({ notifyGates }),
      'Only when a loop stops at a step that waits for you to press Enter, with the other notifications off.',
    ),
    ...soundRows(ctx, prefs, sounds),
  );
}

/** The keys that work anywhere in the panel. They are bound in code, so nothing else on screen mentions them. */
const PANEL_KEYS = [
  ['⌘K', 'Command palette', 'Finds every workspace and action. Ctrl+K outside macOS.'],
  ['⌘F', 'Find in the terminal', 'Ctrl+F outside macOS.'],
  ['⌘I', 'Focus the terminal', 'Ctrl+I outside macOS.'],
  ['⇧⏎', 'New line in claude', 'Types a new line without sending.'],
] as const;

/** A shortcut's row, its key drawn as a keycap at the right. */
function keyRow(label: string, key: string, title = ''): HTMLElement {
  const line = row(label, key ? el('kbd', key) : el('span', 'not bound', 'unbound'), title);
  line.classList.add('kv-end');
  return line;
}

/** The keys Chrome binds for the extension and the ones bound in the panel. `shortcuts` maps a command name to its bound key. */
export function shortcutsCard(shortcuts: Readonly<Record<string, string>>): HTMLElement {
  // One link for all four: Chrome binds the keys on its own page, and an extension cannot set them.
  const change = plain('Change', () => void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }), "Chrome's shortcuts page, where the keys are bound");
  const bound = SHORTCUTS.map(([name, label]) => keyRow(label, shortcuts[name] ?? ''));
  const keys = PANEL_KEYS.map(([key, label, title]) => keyRow(label, key, title));
  // The button that changes them ends the card, as Plan usage ends in its link out.
  return card('Keyboard shortcuts', ...bound, el('div', 'In the panel', 'kv-group'), ...keys, endActions(change));
}
