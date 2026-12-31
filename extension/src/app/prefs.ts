import { DENSITIES, THEMES, type Density, type Theme } from '../../../shared/lib/keynav';
import type { SessionNotice, WorkspaceNotice } from '../../../shared/workspaces/attention';
import { type SoundChoice, soundChoice } from '../../../shared/workspaces/notification-sounds';
import type { ReviewNotice } from '../../../shared/workspaces/review-events';
import { DEFAULT_PINS, MAX_PIN_LENGTH, MAX_REPLIES } from '../../../shared/workspaces/quick-replies';
import { DEFAULT_USAGE_RANGE, USAGE_RANGES, type UsageRangeId } from '../../../shared/usage/usage';

/** The figures at the foot of the list, in the order they are cycled through, and what Settings calls each. */
export const FIGURES = { cpu: 'CPU', memory: 'Memory', session: '5-hour limit', week: 'Weekly limit' } as const;
export type FigureId = keyof typeof FIGURES;

/** What there can be a desktop notification for, in the order Settings lists them. */
export const NOTICE_KINDS = [
  'question',
  'permission',
  'error',
  'gate',
  'loopFinished',
  'finished',
  'reminder',
  'compacted',
  'review',
  'checks',
  'mergeable',
] as const satisfies readonly (WorkspaceNotice | SessionNotice | ReviewNotice)[];
export type NoticeKind = (typeof NOTICE_KINDS)[number];

/** Whether a kind of notification is shown, and what it sounds like. */
export interface NoticePref {
  on: boolean;
  sound: SoundChoice;
}

export interface Prefs {
  notices: Readonly<Record<NoticeKind, NoticePref>>;
  /** Off, no kind is notified of, whatever its own switch; those are kept for when it is on again. */
  notificationsOn: boolean;
  theme: Theme;
  density: Density;
  /** The figure that comes first at the foot of the list, and so the one the collapsed rail shows. */
  figure: FigureId;
  /** The setup checklist in Settings was dismissed. */
  setupDismissed: boolean;
  /** How far back the usage chart and its figures in Settings go. */
  usageRange: UsageRangeId;
  /** Settings warnings dismissed, by `warningKey`; each is forgotten once its warning clears. */
  dismissedWarnings: string[];
  /** Whether the row of quick replies shows under the terminal. */
  quickReplies: boolean;
  /** The replies pinned to it, in order. */
  pins: string[];
}

const DEFAULTS: Omit<Prefs, 'notices'> = {
  notificationsOn: true,
  theme: 'system',
  density: 'comfortable',
  figure: 'cpu',
  setupDismissed: false,
  usageRange: DEFAULT_USAGE_RANGE,
  dismissedWarnings: [],
  quickReplies: true,
  pins: [...DEFAULT_PINS],
};

const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});

/**
 * Each kind's stored choice. Preferences from before there were kinds had one switch for every workspace notification, one
 * for loop gates alone, and a sound each for waiting and finished; the kinds they covered start as those were set.
 */
function noticePrefs(stored: Record<string, unknown>): Record<NoticeKind, NoticePref> {
  const all = stored.notify === true;
  const waiting = { on: all, sound: stored.soundWaiting };
  const before: Partial<Record<NoticeKind, { on: boolean; sound: unknown }>> = {
    question: waiting,
    permission: waiting,
    error: waiting,
    gate: { on: all || stored.notifyGates === true, sound: stored.soundWaiting },
    finished: { on: all, sound: stored.soundFinished },
    reminder: waiting,
  };
  const kept = record(stored.notices);
  const read = (kind: NoticeKind): NoticePref => {
    const { on, sound } = record('notices' in stored ? kept[kind] : before[kind]);
    return { on: on === true, sound: soundChoice(sound) };
  };
  return Object.fromEntries(NOTICE_KINDS.map((kind) => [kind, read(kind)])) as Record<NoticeKind, NoticePref>;
}

/** The stored pins that can be used; none is a choice, so only a missing list gets the default ones. */
function storedPins(value: unknown): string[] {
  if (!Array.isArray(value)) return [...DEFAULT_PINS];
  return value
    .flatMap((pin) => (typeof pin === 'string' ? [pin.trim()] : []))
    .filter((pin) => pin !== '' && pin.length <= MAX_PIN_LENGTH && !/[\r\n]/.test(pin))
    .slice(0, MAX_REPLIES);
}

/** Stored preferences with anything missing or invalid replaced by its default, since storage can hold anything. */
export function normalizePrefs(stored: unknown): Prefs {
  const p = record(stored);
  return {
    notices: noticePrefs(p),
    notificationsOn: p.notificationsOn !== false,
    theme: THEMES.includes(p.theme as Theme) ? (p.theme as Theme) : DEFAULTS.theme,
    density: DENSITIES.includes(p.density as Density) ? (p.density as Density) : DEFAULTS.density,
    figure: typeof p.figure === 'string' && Object.hasOwn(FIGURES, p.figure) ? (p.figure as FigureId) : DEFAULTS.figure,
    setupDismissed: p.setupDismissed === true,
    usageRange: USAGE_RANGES.some((range) => range.id === p.usageRange) ? (p.usageRange as UsageRangeId) : DEFAULT_USAGE_RANGE,
    dismissedWarnings: Array.isArray(p.dismissedWarnings) ? p.dismissedWarnings.filter((k): k is string => typeof k === 'string') : DEFAULTS.dismissedWarnings,
    quickReplies: p.quickReplies !== false,
    pins: storedPins(p.pins),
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
