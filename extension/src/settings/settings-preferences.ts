import { DENSITIES, THEMES } from '../../../shared/lib/keynav';
import { FIGURES, type FigureId } from '../app/prefs';
import { el } from '../ui/dom';
import { card, endActions, plain, type PrefsHandle, row } from './settings-parts';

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

/** The extension's commands, in the order the card lists them; the names are the keys of `commands` in the manifest. */
export const SHORTCUTS = [
  ['_execute_action', 'Open the panel'],
  ['focus-panel', 'Focus the panel'],
  ['next-workspace', 'Next workspace'],
  ['prev-workspace', 'Previous workspace'],
] as const;

/** Theme, density, the collapsed list's figure and whether the quick replies show; each change is saved as it is made. */
export function preferencesCard(prefs: PrefsHandle): HTMLElement {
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
    choice('Quick replies', ['on', 'off'] as const, prefs.get().quickReplies ? 'on' : 'off', (value) => {
      prefs.set({ quickReplies: value === 'on' });
    }),
  );
}

/** The keys that work anywhere in the panel. They are bound in code, so nothing else on screen mentions them. */
const PANEL_KEYS = [
  ['⌘K', 'Command palette', 'Finds every workspace and action. Ctrl+K outside macOS.'],
  ['⌘F', 'Find in the terminal', 'Ctrl+F outside macOS.'],
  ['⌘I', 'Focus the terminal', 'Ctrl+I outside macOS.'],
  ['⇧⏎', 'New line in claude', 'Types a new line without sending.'],
  ['⌥1–6', 'Send a quick reply', 'With ⇧ as well, fills it in without sending.'],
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
