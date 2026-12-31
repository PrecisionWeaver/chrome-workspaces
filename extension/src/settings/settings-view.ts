import type { ControlToClient, ControlToHelper } from '../../../shared/protocol/protocol';
import type { SystemSnapshot } from '../../../shared/protocol/system';
import type { Workspace } from '../../../shared/protocol/workspace';
import { $, createArming, el, isShortcut, wireBack } from '../ui/dom';
import { keepFocus } from '../ui/focus';
import { carry } from '../ui/motion';
import { type CardLayout, columnCountFor, flowCards, keysOf, layoutCards, layoutFromKeys, placeCards } from './settings-layout';
import { configCard, dataCard } from './settings-data';
import { type ConfigEditor, createConfigEditor } from './settings-config-edit';
import { type PrefsHandle, plain, type SettingsContext } from './settings-parts';
import { setupCard, setupChecklist, shownWarnings, warningsCard } from './settings-attention';
import { notificationsCard, type SoundSearch, soundsCard } from './settings-notifications';
import { preferencesCard, SHORTCUTS, shortcutsCard } from './settings-preferences';
import { FILTERS, filterCards, searchCards, type SettingsFilter } from './settings-search';
import { helperCard, type HelperState, newHelperState, updateAnswered } from './settings-helper';
import { newSessionsState, type SessionsState, workspacesCard } from './settings-sessions';
import { planCard, usageCard } from './settings-usage';
import { warningKey } from '../../../shared/usage/guardrails';
import { inListOrder } from '../../../shared/workspaces/list-filter';
import { remaining } from '../../../shared/workspaces/onboarding';
import { loadPrefs, normalizePrefs, onPrefsChange, savePrefs, type Prefs } from '../app/prefs';
import { toast } from '../ui/toast';

export interface SettingsViewOptions {
  send(message: ControlToHelper): boolean;
  /** Called when the view opens or closes, so the panel can swap it with the terminal. */
  onToggle(): void;
}

export interface SettingsView {
  readonly isOpen: boolean;
  show(): void;
  close(): void;
  setSystem(message: Extract<ControlToClient, { type: 'system' }>): void;
  /** The panel's workspaces, whose order the Workspaces card follows. */
  setWorkspaces(list: readonly Workspace[]): void;
  /** How many warnings the last snapshot had that are not dismissed, for a marker on the settings button. */
  readonly warningCount: number;
  /** How many setup steps are still open, 0 once everything is done or the checklist is dismissed. */
  readonly setupRemaining: number;
  setTimeline(message: Extract<ControlToClient, { type: 'timeline' }>): void;
  setUpdates(message: Extract<ControlToClient, { type: 'updates' }>): void;
  setResult(message: Extract<ControlToClient, { type: 'adminResult' }>): void;
  setConfigEdit(message: Extract<ControlToClient, { type: 'configEdit' }>): void;
  setConfigSaved(message: Extract<ControlToClient, { type: 'configSaved' }>): void;
  setLog(text: string): void;
  download(json: string): void;
}

const POLL_MS = 3000;
// A destructive button turns into a confirmation for this long before it disarms.
const ARM_MS = 4000;

export function createSettingsView({ send, onToggle }: SettingsViewOptions): SettingsView {
  const section = $<HTMLElement>('settings');
  const body = $<HTMLDivElement>('settings-body');
  const grid = $<HTMLDivElement>('settings-cards');
  const search = $<HTMLInputElement>('settings-search');
  const filters = $<HTMLFieldSetElement>('settings-filters');
  const updatedEl = $<HTMLSpanElement>('settings-updated');

  let isOpen = false;
  /** The group of cards picked under the search; null is all of them. */
  let filter: SettingsFilter | null = null;
  let snapshot: SystemSnapshot | null = null;
  let workspaces: readonly Workspace[] = [];
  let error: string | null = null;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let prefs: Prefs = normalizePrefs(undefined);
  // Read once per snapshot; the shortcuts are a browser setting the helper cannot see.
  let shortcuts: Record<string, string> = {};
  const readShortcut = () =>
    chrome.commands.getAll().then((commands) => {
      const bound = Object.fromEntries(SHORTCUTS.map(([name]) => [name, commands.find((c) => c.name === name)?.shortcut ?? '']));
      if (SHORTCUTS.every(([name]) => bound[name] === shortcuts[name])) return;
      shortcuts = bound;
      if (isOpen) render();
    });
  void readShortcut();
  void loadPrefs().then((loaded) => {
    prefs = loaded;
    if (isOpen) render();
  });
  // The preferences that are also set elsewhere: by a click at the foot of the list, and by the bell in its header or ⌘K.
  onPrefsChange(({ figure, notificationsOn }) => {
    if (figure === prefs.figure && notificationsOn === prefs.notificationsOn) return;
    prefs = { ...prefs, figure, notificationsOn };
    if (isOpen) render();
  });
  const prefsHandle: PrefsHandle = {
    get: () => prefs,
    set(change) {
      prefs = { ...prefs, ...change };
      void savePrefs(change);
    },
  };
  const configEditor: ConfigEditor = createConfigEditor({ host: section, cards: body, send, showResult: (result) => showResult(result) });
  const sessions: SessionsState = newSessionsState();
  const soundSearch: SoundSearch = { query: '' };
  const helper: HelperState = newHelperState();

  const ctx: SettingsContext = {
    send,
    request: (action) => void send({ type: 'admin', request: action }),
    render: () => render(),
    showResult: (result) => showResult(result),
    arming: createArming(() => render(), ARM_MS),
  };

  // ---- sections ----

  function setUsageRange(usageRange: Prefs['usageRange']): void {
    prefs = { ...prefs, usageRange };
    void savePrefs({ usageRange });
    render();
  }

  // A button waiting for its second press keeps keyboard focus through the redraw.
  const place = (layout: CardLayout, held: HTMLElement | null): void => keepFocus(grid, () => placeCards(grid, layout, held));

  function render(): void {
    carry(draw);
  }

  function draw(): void {
    const scroll = body.scrollTop;
    const soundsScroll = grid.querySelector('.own-sounds')?.scrollTop ?? 0;
    updatedEl.textContent = snapshot ? `updated ${new Date(snapshot.takenAt).toLocaleTimeString()}` : '';
    if (!snapshot) {
      grid.replaceChildren(el('div', error ? `Could not read the system: ${error}` : 'Loading…', 'settings-empty'));
      return;
    }
    const all = [
      ...[setupCard(ctx, prefsHandle, shortcuts['next-workspace'] ?? '', snapshot), warningsCard(ctx, prefsHandle, snapshot)].filter(
        (card): card is HTMLElement => card !== null,
      ),
      planCard(snapshot),
      usageCard(snapshot, prefs.usageRange, setUsageRange),
      workspacesCard(ctx, sessions, { ...snapshot, sessions: inListOrder(snapshot.sessions, workspaces) }),
      preferencesCard(prefsHandle),
      notificationsCard(ctx, prefsHandle, snapshot.sounds),
      // An older helper keeps no sounds of the user's own.
      ...(snapshot.sounds ? [soundsCard(ctx, prefsHandle, snapshot.sounds, soundSearch)] : []),
      shortcutsCard(shortcuts),
      helperCard(ctx, helper, snapshot),
      dataCard(ctx, snapshot),
      configCard(snapshot, () => configEditor.open(snapshot?.helper.configPath ?? '')),
    ];
    const cards = searchCards(filterCards(all, filter), search.value);
    if (cards.length === 0) {
      const none = el('div', filter ? `No settings match in ${filter}.` : 'No settings match.', 'settings-empty');
      if (filter) {
        const everywhere = plain('Search all settings', () => {
          pickFilter(null);
          search.focus();
        });
        everywhere.dataset.focus = 'search-all';
        none.append(everywhere);
      }
      keepFocus(grid, () => grid.replaceChildren(none));
      return;
    }
    columnsNow = columnCountFor(body.clientWidth);
    // Where the cards were put last time stays put while the cards and columns are the same, so a refresh never shuffles them.
    const signature = `${columnsNow}|${snapshot.sessions.length}|${cards.map((card) => card.dataset.key).join(',')}`;
    // A few results are read across; only the whole page is packed into columns of even height.
    const narrowed = filter !== null || search.value.trim() !== '';
    const settled = narrowed || placement?.signature === signature;
    const layout = narrowed ? flowCards(cards, columnsNow) : settled && placement ? layoutFromKeys(cards, placement.keys) : layoutCards(cards, columnsNow);
    // Detaching a focused dropdown closes it, so its card stays put, a poll behind, until focus leaves.
    const active = document.activeElement;
    const held = active instanceof HTMLSelectElement && grid.contains(active) ? active.closest<HTMLElement>('.settings-card') : null;
    place(layout, held);
    if (!settled && columnsNow > 1 && !held) {
      // Heights are only known once the cards are laid out, so the first placement is a guess and this one evens the columns by them.
      const heights = new Map(cards.map((card) => [card, card.offsetHeight]));
      if ([...heights.values()].some((h) => h > 0)) {
        const balanced = layoutCards(cards, columnsNow, (card) => heights.get(card) ?? 0);
        placement = { signature, keys: keysOf(balanced) };
        place(balanced, null);
      }
    } else if (!settled && columnsNow > 1) {
      placement = null;
    }
    body.scrollTop = scroll;
    const ownSounds = grid.querySelector('.own-sounds');
    if (ownSounds) ownSounds.scrollTop = soundsScroll;
    for (const list of grid.querySelectorAll<HTMLElement>('.procs[data-session]'))
      list.scrollTop = sessions.procScroll.get(list.dataset.session as string) ?? 0;
  }

  // Widening the panel adds a column, so the cards are dealt again when that changes, and not for every pixel.
  let columnsNow = 0;
  /** Where the cards went the last time they were evened out by height, for as long as the cards and columns stay the same. */
  let placement: { signature: string; keys: string[][] } | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => {
      const count = columnCountFor(body.clientWidth);
      if (isOpen && snapshot && count !== columnsNow) render();
    }).observe(body);
  }

  function showResult({ ok, message }: { ok: boolean; message: string }): void {
    toast(message, { kind: ok ? 'ok' : 'bad' });
  }

  function poll(): void {
    // Nobody is looking at a hidden panel; it asks again when it is shown.
    if (document.visibilityState !== 'visible') return;
    send({ type: 'system' });
    // An open activity list stays current while the view is showing.
    for (const id of sessions.activityOpen) send({ type: 'timeline', id });
    if (helper.logText !== null) send({ type: 'systemLog' });
  }

  const filterButtons = [null, ...(Object.keys(FILTERS) as SettingsFilter[])].map((name) => {
    const button = el('button', name ?? 'All', 'settings-filter');
    button.type = 'button';
    // Picking the one that is on goes back to everything.
    button.addEventListener('click', () => pickFilter(name === filter ? null : name));
    return { name, button };
  });
  filters.append(...filterButtons.map(({ button }) => button));

  function setFilter(name: SettingsFilter | null): void {
    filter = name;
    for (const each of filterButtons) each.button.setAttribute('aria-pressed', String(each.name === filter));
  }

  function pickFilter(name: SettingsFilter | null): void {
    setFilter(name);
    render();
    body.scrollTop = 0;
  }
  setFilter(null);

  search.addEventListener('input', () => {
    render();
    // What was found starts at the top, wherever the page was scrolled.
    body.scrollTop = 0;
  });
  search.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !search.value) return;
    // The first Escape clears the search; with none, it leaves the view as anywhere else.
    event.stopPropagation();
    event.preventDefault();
    search.value = '';
    render();
  });
  document.addEventListener('keydown', (event) => {
    if (!isOpen || body.hidden || !isShortcut(event, 'f')) return;
    event.preventDefault();
    search.focus();
    search.select();
  });

  function show(): void {
    isOpen = true;
    search.value = '';
    setFilter(null);
    soundSearch.query = '';
    // Heights may have changed while it was closed, so the columns are evened out again.
    placement = null;
    section.hidden = false;
    render();
    poll();
    clearInterval(pollTimer);
    pollTimer = setInterval(poll, POLL_MS);
    onToggle();
  }

  document.addEventListener('visibilitychange', () => {
    if (isOpen) poll();
  });

  function close(): void {
    if (!isOpen) return;
    isOpen = false;
    configEditor.close();
    section.hidden = true;
    clearInterval(pollTimer);
    onToggle();
  }

  wireBack('settings-close', close, () => isOpen);
  $<HTMLButtonElement>('settings-refresh').addEventListener('click', poll);

  return {
    get isOpen() {
      return isOpen;
    },
    show,
    close,
    setWorkspaces(list) {
      const order = () =>
        snapshot
          ? inListOrder(snapshot.sessions, workspaces)
              .map((session) => session.id)
              .join()
          : '';
      const before = order();
      workspaces = list;
      // The panel renders on every state message; only a new order is worth a redraw here.
      if (isOpen && order() !== before) render();
    },
    setUpdates(message) {
      helper.updates = { status: message.status, error: message.error, checking: false, applied: null };
      if (isOpen) render();
    },
    setTimeline(message) {
      sessions.activity.set(message.id, { events: message.events, error: message.error });
      if (isOpen) render();
    },
    get setupRemaining() {
      return snapshot && !prefs.setupDismissed ? remaining(setupChecklist(snapshot, shortcuts['next-workspace'] ?? '')) : 0;
    },
    get warningCount() {
      return snapshot ? shownWarnings(prefsHandle, snapshot).length : 0;
    },
    setSystem(message) {
      snapshot = message.snapshot ?? snapshot;
      // A dismissal lasts while its warning does, so the same trouble coming back later is shown again.
      // A server's lasts while the process does: a blip of CPU lifts its warning for a snapshot, and
      // that must not bring back one the user has dismissed.
      if (message.snapshot) {
        const current = new Set(message.snapshot.warnings.map(warningKey));
        for (const session of message.snapshot.sessions) {
          for (const proc of session.processes) current.add(warningKey({ kind: 'idle-server', id: session.id, pid: proc.pid }));
        }
        const dismissedWarnings = prefs.dismissedWarnings.filter((k) => current.has(k));
        if (dismissedWarnings.length !== prefs.dismissedWarnings.length) {
          prefs = { ...prefs, dismissedWarnings };
          void savePrefs({ dismissedWarnings });
        }
      }
      void readShortcut();
      error = message.error;
      if (isOpen) render();
    },
    setConfigEdit(message) {
      configEditor.setEdit(message);
    },
    setConfigSaved(message) {
      configEditor.setSaved(message);
    },
    setResult(message) {
      showResult(message);
      if (message.action === 'applyUpdate') {
        updateAnswered(helper, message);
        if (isOpen) render();
      }
      if (isOpen) poll();
    },
    setLog(text) {
      if (helper.logText === null) return;
      helper.logText = text || '(empty)';
      if (isOpen) render();
    },
    download(json) {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      link.download = `chrome-workspaces-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    },
  };
}
