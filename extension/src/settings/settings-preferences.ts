import { DENSITIES, THEMES } from '../../../shared/lib/keynav';
import type { ControlToHelper } from '../../../shared/protocol/protocol';
import { isSystemSound, NOTIFICATION_SOUNDS } from '../../../shared/workspaces/notification-sounds';
import { showNotification } from '../app/notify';
import { el } from '../ui/dom';
import { card, endActions, plain, type PrefsHandle, row } from './settings-parts';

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

function choice<T extends string>(label: string, values: readonly T[], current: T, onChange: (value: T) => void): HTMLElement {
  const wrapper = el('label', '', 'pref');
  const select = el('select', '', 'pref-select');
  select.append(...values.map((value) => Object.assign(el('option', value[0].toUpperCase() + value.slice(1)), { value, selected: value === current })));
  select.addEventListener('change', () => onChange(select.value as T));
  wrapper.append(el('span', label, 'pref-label'), select);
  return wrapper;
}

const SOUND_ROWS = [
  { pref: 'soundWaiting', label: 'Sound when waiting', title: 'Test: acme/app needs your input', message: 'This is how a workspace waiting for you sounds.' },
  { pref: 'soundFinished', label: 'Sound when finished', title: 'Test: acme/app finished', message: 'This is how a workspace that finished sounds.' },
] as const;

/** A notification's sound, played as it is picked, with a button that shows a real notification, even with notifications off. */
function soundRow({ pref, label, title, message }: (typeof SOUND_ROWS)[number], prefs: PrefsHandle, send: (message: ControlToHelper) => boolean): HTMLElement {
  const wrapper = choice(label, NOTIFICATION_SOUNDS, prefs.get()[pref], (sound) => {
    prefs.set({ [pref]: sound });
    if (isSystemSound(sound)) send({ type: 'playSound', sound });
  });
  // A new id each time: Chrome updates a notification shown again under the same one without a new banner.
  const test = plain(
    'Test',
    () => showNotification(`test-${Date.now()}`, { title, message, sound: prefs.get()[pref] }, send),
    'Show a sample notification with this sound',
  );
  test.setAttribute('aria-label', `Test: ${label}`);
  test.dataset.focus = `test-${pref}`;
  wrapper.append(test);
  return wrapper;
}

/** The extension's commands, in the order the card lists them; the names are the keys of `commands` in the manifest. */
export const SHORTCUTS = [
  ['_execute_action', 'Open the panel'],
  ['focus-panel', 'Focus the panel'],
  ['next-workspace', 'Next workspace'],
  ['prev-workspace', 'Previous workspace'],
] as const;

/** Theme, density and notifications; each change is saved as it is made. */
export function preferencesCard(prefs: PrefsHandle, send: (message: ControlToHelper) => boolean): HTMLElement {
  return card(
    'Preferences',
    choice('Theme', THEMES, prefs.get().theme, (theme) => {
      prefs.set({ theme });
    }),
    choice('Density', DENSITIES, prefs.get().density, (density) => {
      prefs.set({ density });
    }),
    checkbox(
      'Desktop notifications',
      prefs.get().notify,
      (notify) => prefs.set({ notify }),
      'When a workspace starts waiting for input or finishes. The toolbar icon always shows how many are waiting.',
    ),
    checkbox(
      'Notify at loop gates',
      prefs.get().notifyGates,
      (notifyGates) => prefs.set({ notifyGates }),
      'Only when a loop stops at a step that waits for you to press Enter, with the other notifications off.',
    ),
    ...SOUND_ROWS.map((sound) => soundRow(sound, prefs, send)),
  );
}

/** The keys Chrome binds for the extension and the ones bound in the panel. `shortcuts` maps a command name to its bound key. */
export function shortcutsCard(shortcuts: Readonly<Record<string, string>>): HTMLElement {
  // One link for all four: Chrome binds the keys on its own page, and an extension cannot set them.
  const change = plain('Change', () => void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }), "Chrome's shortcuts page, where the keys are bound");
  const bound = SHORTCUTS.map(([name, label]) => row(label, shortcuts[name] || 'not bound'));
  for (const line of bound) line.classList.add('kv-end');
  // These keys work anywhere in the panel but are bound in code, so nothing else on screen mentions them.
  const keys = row('Keys', '⌘K palette · ⌘F find · ⌘I terminal · ⇧⏎ new line');
  keys.classList.add('kv-end');
  keys.title =
    'Ctrl instead of ⌘ outside macOS. ⌘K opens the command palette, which finds every workspace and action; ⇧⏎ types a new line in claude without sending.';
  // The button that changes them ends the card, as Plan usage ends in its link out.
  return card('Keyboard shortcuts', ...bound, keys, endActions(change));
}
