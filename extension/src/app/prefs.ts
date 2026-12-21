import { DENSITIES, THEMES, type Density, type Theme } from '../../../shared/lib/keynav';
import { isNotificationSound, type NotificationSound } from '../../../shared/workspaces/notification-sounds';
import { DEFAULT_USAGE_RANGE, USAGE_RANGES, type UsageRangeId } from '../../../shared/usage/usage';

export interface Prefs {
  /** Desktop notification when a workspace starts waiting for input or finishes. */
  notify: boolean;
  /** Desktop notification when a loop stops at a gate for you, even with `notify` off. */
  notifyGates: boolean;
  /** The sound of a notification that a workspace waits for you, a loop gate included. */
  soundWaiting: NotificationSound;
  /** The sound of a notification that a workspace finished. */
  soundFinished: NotificationSound;
  theme: Theme;
  density: Density;
  /** The setup checklist in Settings was dismissed. */
  setupDismissed: boolean;
  /** How far back the usage chart and its figures in Settings go. */
  usageRange: UsageRangeId;
  /** Settings warnings dismissed, by `warningKey`; each is forgotten once its warning clears. */
  dismissedWarnings: string[];
}

const DEFAULTS: Prefs = {
  notify: false,
  notifyGates: false,
  soundWaiting: 'default',
  soundFinished: 'default',
  theme: 'system',
  density: 'comfortable',
  setupDismissed: false,
  usageRange: DEFAULT_USAGE_RANGE,
  dismissedWarnings: [],
};

/** Stored preferences with anything missing or invalid replaced by its default, since storage can hold anything. */
export function normalizePrefs(stored: unknown): Prefs {
  const p = (typeof stored === 'object' && stored !== null ? stored : {}) as Partial<Record<keyof Prefs, unknown>>;
  return {
    notify: p.notify === true,
    notifyGates: p.notifyGates === true,
    soundWaiting: isNotificationSound(p.soundWaiting) ? p.soundWaiting : DEFAULTS.soundWaiting,
    soundFinished: isNotificationSound(p.soundFinished) ? p.soundFinished : DEFAULTS.soundFinished,
    theme: THEMES.includes(p.theme as Theme) ? (p.theme as Theme) : DEFAULTS.theme,
    density: DENSITIES.includes(p.density as Density) ? (p.density as Density) : DEFAULTS.density,
    setupDismissed: p.setupDismissed === true,
    usageRange: USAGE_RANGES.some((range) => range.id === p.usageRange) ? (p.usageRange as UsageRangeId) : DEFAULT_USAGE_RANGE,
    dismissedWarnings: Array.isArray(p.dismissedWarnings) ? p.dismissedWarnings.filter((k): k is string => typeof k === 'string') : DEFAULTS.dismissedWarnings,
  };
}

export async function loadPrefs(): Promise<Prefs> {
  const { prefs } = await chrome.storage.local.get('prefs');
  return normalizePrefs(prefs);
}

export async function savePrefs(change: Partial<Prefs>): Promise<Prefs> {
  const next = { ...(await loadPrefs()), ...change };
  await chrome.storage.local.set({ prefs: next });
  return next;
}

/** Calls `listener` with the new preferences whenever any context changes them. */
export function onPrefsChange(listener: (prefs: Prefs) => void): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && 'prefs' in changes) listener(normalizePrefs(changes.prefs.newValue));
  });
}
