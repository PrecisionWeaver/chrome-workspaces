// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ControlToHelper } from '../../../shared/protocol/protocol';
import type { SystemSnapshot, UpdateStatus, UsageDay, UsageHour } from '../../../shared/protocol/system';
import type { TimelineEvent } from '../../../shared/sessions/timeline';
import { formatBytes, formatDuration, formatKb, formatTokens, newTokens } from '../ui/format';
import { normalizePrefs, savePrefs } from '../app/prefs';
import { FILTERS } from './settings-search';
import { createSettingsView, type SettingsView } from './settings-view';
import { installChrome } from '../../testing/chrome-mock';
import {
  isolateDocumentListeners,
  loadPanelHtml,
  makeSession,
  makeSnapshot,
  makeWorkspace,
  makeUsageDay,
  makeUsageHours,
  lastToast,
} from '../../testing/fixtures';

isolateDocumentListeners();

describe('formatBytes and formatKb', () => {
  it.each([
    [0, '0 B'],
    [1023, '1023 B'],
    [1024, '1.0 KB'],
    [1536, '1.5 KB'],
    [1024 * 1024, '1.0 MB'],
    [5.5 * 1024 * 1024, '5.5 MB'],
    [1024 ** 3, '1.00 GB'],
    [2.5 * 1024 ** 3, '2.50 GB'],
  ])('%d bytes reads %s', (bytes, expected) => expect(formatBytes(bytes)).toBe(expected));

  it('reads kilobytes as bytes', () => expect(formatKb(2048)).toBe('2.0 MB'));
});

describe('formatTokens', () => {
  it.each([
    [0, '0'],
    [999, '999'],
    [1000, '1.0K'],
    [1234, '1.2K'],
    [99_999, '100.0K'],
    [150_000, '150K'],
    [1_200_000, '1.2M'],
    [250_000_000, '250M'],
    [3_400_000_000, '3.4B'],
  ])('%d reads %s', (count, expected) => expect(formatTokens(count)).toBe(expected));
});

describe('newTokens', () => {
  it('leaves out cache reads, which repeat earlier input', () => {
    expect(newTokens({ input: 1, output: 2, cacheWrite: 3, cacheRead: 1000 })).toBe(6);
  });
});

describe('formatDuration', () => {
  it.each([
    [5, '5s'],
    [65, '1m 5s'],
    [3700, '1h 1m'],
    [90_000, '1d 1h'],
  ])('%d seconds reads %s', (seconds, expected) => expect(formatDuration(seconds)).toBe(expected));
});

// The hour a snapshot was taken in is the person's own, so the zone is pinned: 12:00 UTC is 08:00 in Eastern Daylight Time.
process.env.TZ = 'America/New_York';
const NOW = Date.parse('2026-03-10T12:00:00.000Z');

let fake: ReturnType<typeof installChrome>;
let view: SettingsView;
let sent: ControlToHelper[];
let toggled: number;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const cards = () => [...document.querySelectorAll<HTMLElement>('#settings-body .settings-card')];
const card = (key: string) => cards().find((node) => node.dataset.key === key)!;
const text = (selector: string, root: ParentNode = document) => [...root.querySelectorAll(selector)].map((node) => node.textContent);
const button = (label: string, root: ParentNode = document) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label)!;
const sentOfType = <T extends ControlToHelper['type']>(type: T) =>
  sent.filter((message): message is Extract<ControlToHelper, { type: T }> => message.type === type);
const requests = () => sentOfType('admin').map((message) => message.request);
const flush = () => vi.advanceTimersByTimeAsync(0);
const kv = (root: ParentNode) =>
  Object.fromEntries([...root.querySelectorAll('.kv')].map((row) => [row.querySelector('.k')!.textContent, row.querySelector('.v')!.textContent]));

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  fake = installChrome();
  fake.mock.commands.getAll.mockResolvedValue([
    { name: 'next-workspace', shortcut: 'Ctrl+Shift+Right' },
    { name: 'prev-workspace', shortcut: 'Ctrl+Shift+Left' },
  ]);
  loadPanelHtml();
  sent = [];
  toggled = 0;
  view = createSettingsView({ send: (message) => (sent.push(message), true), onToggle: () => void toggled++ });
  await flush();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Opens the view with a snapshot already in, and clears the opening requests. */
async function open(snapshot: SystemSnapshot = makeSnapshot()) {
  view.setSystem({ type: 'system', snapshot, error: null });
  view.show();
  await flush();
  sent.length = 0;
}

describe('plan usage card', () => {
  const resets = (minutes: number) => new Date(Date.parse('2026-03-10T12:00:00.000Z') + minutes * 60_000).toISOString();

  it('draws a ring for each limit with how much is used and when it resets, and says how old the figures are', async () => {
    await open(
      makeSnapshot({
        plan: {
          limits: [
            { id: 'five_hour', label: 'Current session', percent: 23.5, resetsAt: resets(130) },
            { id: 'seven_day', label: 'Current week', percent: 95, resetsAt: resets(60 * 24 * 3) },
          ],
          updatedAt: '2026-03-10T11:55:00.000Z',
        },
      }),
    );
    const plan = card('Plan usage');
    const labels = [...plan.querySelectorAll('.plan-limit-label')].map((n) => n.textContent);
    expect(labels).toEqual(['Current session', 'Current week']);
    expect([...plan.querySelectorAll('.plan-limit-percent')].map((n) => n.textContent)).toEqual(['24% used', '95% used']);
    expect(plan.querySelector('.plan-limit-reset')!.textContent).toBe('Resets in 2h 10m');
    expect([...plan.querySelectorAll('.plan-meter-fill')].map((n) => n.getAttribute('stroke-dasharray'))).toEqual(['23.5 76.5', '95 5']);
    expect([...plan.querySelectorAll('.plan-meter')].map((n) => n.classList.contains('bad'))).toEqual([false, true]);
    expect(plan.textContent).toContain('Reported 5m ago.');
  });

  it('marks an even pace on the ring and warns only when the limit would run out before it resets', async () => {
    await open(
      makeSnapshot({
        plan: {
          limits: [
            { id: 'five_hour', label: 'Current session', percent: 40, resetsAt: resets(150) },
            { id: 'seven_day', label: 'Current week', percent: 90, resetsAt: resets(60 * 24 * 3) },
            { id: 'spend_limit', label: 'Spend limit', percent: 50, resetsAt: resets(60 * 24 * 3) },
          ],
          updatedAt: '2026-03-10T11:55:00.000Z',
        },
      }),
    );
    const lines = [...card('Plan usage').querySelectorAll('.plan-limit')];
    expect(lines.map((n) => n.querySelector('.plan-meter-pace')?.getAttribute('data-tip'))).toEqual([
      'Even pace: 50% by now',
      'Even pace: 57% by now',
      undefined,
    ]);
    // Half way round a ring is straight down from its centre.
    const half = lines[0].querySelector('.plan-meter-pace')!;
    expect(Number(half.getAttribute('x1'))).toBeCloseTo(18);
    expect(Number(half.getAttribute('y1'))).toBeGreaterThan(18);
    expect(lines.map((n) => n.querySelector('.plan-limit-pace') !== null)).toEqual([false, true, false]);
    expect(lines[1].querySelector('.plan-limit-pace')!.textContent).toMatch(/^At this pace you'll hit the limit .+, before it resets$/);
  });

  it('stops at 100% when claude reports a little past it', async () => {
    await open(
      makeSnapshot({
        plan: { limits: [{ id: 'five_hour', label: 'Current session', percent: 104.2, resetsAt: resets(30) }], updatedAt: '2026-03-10T11:55:00.000Z' },
      }),
    );
    const plan = card('Plan usage');
    expect(plan.querySelector('.plan-limit-percent')!.textContent).toBe('100% used');
    expect(plan.querySelector('.plan-meter-fill')!.getAttribute('stroke-dasharray')).toBe('100 0');
    expect(plan.querySelector('.plan-meter')!.classList.contains('bad')).toBe(true);
    expect(plan.querySelector('.plan-meter')!.getAttribute('aria-valuenow')).toBe('100');
  });

  it("shows a spend limit's dollars beside its reset", async () => {
    await open(
      makeSnapshot({
        plan: {
          limits: [
            { id: 'spend_limit', label: 'Spend limit', percent: 112, resetsAt: resets(60 * 24 * 3), spend: { usedUsd: 56, limitUsd: 50, period: 'monthly' } },
          ],
          updatedAt: '2026-03-10T11:55:00.000Z',
        },
      }),
    );
    const plan = card('Plan usage');
    expect(plan.querySelector('.plan-limit-percent')!.textContent).toBe('100% used');
    expect(plan.querySelector('.plan-limit-reset')!.textContent).toMatch(/^\$56 \/ \$50 spent \(monthly\) · Resets /);
  });

  it('says what is needed when there are no figures', async () => {
    await open();
    expect(card('Plan usage').querySelector('.plan-meter')).toBeNull();
    expect(card('Plan usage').textContent).toContain('No figures yet');
  });
});

describe('opening, closing and polling', () => {
  it('shows a loading note, asks the helper straight away, and tells the panel', () => {
    view.show();
    expect($('settings').hidden).toBe(false);
    expect($('settings-cards').textContent).toBe('Loading…');
    expect(sent).toEqual([{ type: 'system' }]);
    expect(view.isOpen).toBe(true);
    expect(toggled).toBe(1);
  });

  it('asks again every three seconds while open, and stops when closed', () => {
    view.show();
    sent.length = 0;
    vi.advanceTimersByTime(6000);
    expect(sentOfType('system')).toHaveLength(2);
    view.close();
    expect($('settings').hidden).toBe(true);
    vi.advanceTimersByTime(6000);
    expect(sentOfType('system')).toHaveLength(2);
    expect(toggled).toBe(2);
  });

  it('does not ask while the panel is hidden, and asks as soon as it is shown again', () => {
    let visibility: DocumentVisibilityState = 'hidden';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    view.show();
    vi.advanceTimersByTime(6000);
    expect(sent).toEqual([]);
    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(sentOfType('system')).toHaveLength(1);
    vi.restoreAllMocks();
  });

  it('closes from its button, and not twice', () => {
    view.show();
    $('settings-close').click();
    expect(view.isOpen).toBe(false);
    view.close();
    expect(toggled).toBe(2);
  });

  it('closes on Escape, but only while open', () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(toggled).toBe(0);
    view.show();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(view.isOpen).toBe(false);
  });

  it('refreshes on the refresh button, also polling the open activity lists and the log', async () => {
    await open();
    $('settings-refresh').click();
    expect(sent).toEqual([{ type: 'system' }]);
  });

  it('shows what time the snapshot is from', async () => {
    await open();
    expect($('settings-updated').textContent).toMatch(/^updated /);
  });

  it('says why the system could not be read, until a snapshot arrives', () => {
    view.show();
    view.setSystem({ type: 'system', snapshot: null, error: 'helper is busy' });
    expect($('settings-cards').textContent).toBe('Could not read the system: helper is busy');
    expect($('settings-updated').textContent).toBe('');
  });

  it('keeps the last snapshot when a later answer has none', async () => {
    await open();
    view.setSystem({ type: 'system', snapshot: null, error: 'timeout' });
    expect(cards().length).toBeGreaterThan(0);
  });

  it('does not draw while closed, and draws what arrived when opened', () => {
    view.setSystem({ type: 'system', snapshot: makeSnapshot(), error: null });
    expect(cards()).toHaveLength(0);
    view.show();
    expect(cards().length).toBeGreaterThan(0);
  });
});

describe('results', () => {
  it('shows an admin result as a toast, good or bad, and polls so the change shows', async () => {
    await open();
    view.setResult({ type: 'adminResult', action: 'clearLog', ok: true, message: 'Log cleared.' });
    expect(lastToast()).toEqual({ text: 'Log cleared.', kind: 'ok' });
    expect(sentOfType('system')).toHaveLength(1);

    view.setResult({ type: 'adminResult', action: 'checkGh', ok: false, message: 'nope' });
    expect(lastToast()).toEqual({ text: 'nope', kind: 'bad' });
  });
});

describe('the cards', () => {
  it('lists them in order, with the setup and warning cards first only when there is something to show', async () => {
    await open();
    expect(cards().map((node) => node.dataset.key)).toEqual([
      'Usage',
      'Plan usage',
      'Workspaces',
      'Preferences',
      'Keyboard shortcuts',
      'Notifications',
      'Helper',
      'Data',
      'Configuration',
    ]);
  });

  describe('Helper', () => {
    it('shows the helper’s facts', async () => {
      await open();
      expect(kv(card('Helper'))).toEqual({
        Status: 'Running',
        Process: 'pid 42',
        Uptime: '1h 1m',
        Memory: '50.0 MB',
        CPU: '1.5%',
        Port: '4000',
        Node: 'v22.18.0',
        Version: 'abc1234',
        Connections: '2',
        'Extension ID': 'Matches this extension',
        'Review requests': expect.stringMatching(/^3 PRs, fetched /),
      });
    });

    it('says whether the helper’s extension id matches this extension', async () => {
      const snapshot = makeSnapshot();
      await open({ ...snapshot, helper: { ...snapshot.helper, extensionId: 'other-id' } });
      expect(kv(card('Helper'))['Extension ID']).toBe('Does not match this extension (ext-id)');
    });

    it('says reviews are not fetched yet, or what last went wrong', async () => {
      await open(makeSnapshot({ reviews: { fetchedAt: null, count: 0, error: null } }));
      expect(kv(card('Helper'))['Review requests']).toBe('not fetched yet');
      await open(makeSnapshot({ reviews: { fetchedAt: '2026-03-10T11:00:00.000Z', count: 2, error: 'gh: not logged in\nmore' } }));
      expect(kv(card('Helper'))['Review requests']).toContain('(last error: gh: not logged in)');
    });

    it('refreshes reviews and runs the GitHub check at one click', async () => {
      await open();
      button('Refresh reviews', card('Helper')).click();
      button('Check GitHub CLI', card('Helper')).click();
      expect(sent.map((message) => message.type)).toEqual(['refreshReviews', 'admin']);
      expect(requests()).toEqual([{ action: 'checkGh' }]);
    });

    it('copies debug info, without the config or any prompts, and says so', async () => {
      const writeText = vi.fn(async () => {});
      vi.stubGlobal('navigator', { clipboard: { writeText } });
      await open();
      button('Copy debug info', card('Helper')).click();
      const copied = JSON.parse((writeText.mock.calls[0] as unknown as [string])[0]);
      expect(Object.keys(copied)).toEqual(['extension', 'helper', 'storage', 'sessions']);
      expect(copied.extension).toBe('1.2.3');
      expect(copied.sessions).toEqual([{ id: 'ws-00000001', pid: 100, status: null, cwdMissing: false }]);
      expect(lastToast()?.text).toBe('Debug info copied.');
    });

    it('says unknown when the version is not known', async () => {
      const snapshot = makeSnapshot();
      await open({ ...snapshot, helper: { ...snapshot.helper, commit: null } });
      expect(kv(card('Helper')).Version).toBe('unknown');
    });

    it('asks twice before restarting or stopping, and sends the request on the second click', async () => {
      await open();
      const helper = card('Helper');
      button('Restart helper', helper).click();
      expect(requests()).toEqual([]);
      expect(button('Ends every terminal. Restart?', card('Helper'))).toBeDefined();
      button('Ends every terminal. Restart?', card('Helper')).click();
      expect(requests()).toEqual([{ action: 'restartHelper' }]);

      button('Stop helper', card('Helper')).click();
      button('Stop until started again?', card('Helper')).click();
      expect(requests()).toEqual([{ action: 'restartHelper' }, { action: 'stopHelper' }]);
    });

    it('disarms a confirmation after four seconds', async () => {
      await open();
      button('Stop helper', card('Helper')).click();
      vi.advanceTimersByTime(4000);
      expect(button('Stop helper', card('Helper'))).toBeDefined();
      button('Stop helper', card('Helper')).click();
      expect(requests()).toEqual([]);
    });

    it('cannot restart or stop a helper that was started by hand, and says why', async () => {
      const snapshot = makeSnapshot();
      await open({ ...snapshot, helper: { ...snapshot.helper, managed: false } });
      for (const label of ['Restart helper', 'Stop helper']) {
        const b = button(label, card('Helper'));
        expect(b.disabled).toBe(true);
        expect(b.title).toContain('npm run agent:start');
      }
    });

    it('shows and hides the log, asking for it, and keeping it current while shown', async () => {
      await open();
      button('Show log', card('Helper')).click();
      expect(sentOfType('systemLog')).toHaveLength(1);
      expect(card('Helper').querySelector('.settings-log')!.textContent).toBe('Loading…');
      view.setLog('line one\nline two');
      expect(card('Helper').querySelector('.settings-log')!.textContent).toBe('line one\nline two');
      view.setLog('');
      expect(card('Helper').querySelector('.settings-log')!.textContent).toBe('(empty)');

      sent.length = 0;
      vi.advanceTimersByTime(3000);
      expect(sentOfType('systemLog')).toHaveLength(1);

      button('Hide log', card('Helper')).click();
      expect(card('Helper').querySelector('.settings-log')).toBeNull();
      sent.length = 0;
      vi.advanceTimersByTime(3000);
      expect(sentOfType('systemLog')).toEqual([]);
    });

    it('ignores a log that arrives after it was hidden', async () => {
      await open();
      view.setLog('stray');
      expect(card('Helper').querySelector('.settings-log')).toBeNull();
    });
  });

  describe('Preferences', () => {
    it('shows the saved theme, density and notification choice', async () => {
      // happy-dom picks the wrong option when `selected` is set before appending, so the choices tested sit second in their lists.
      fake.storage.local.prefs = { theme: 'dark', density: 'compact', figure: 'memory', notify: true };
      loadPanelHtml();
      view = createSettingsView({ send: () => true, onToggle: () => {} });
      await flush();
      await open();
      const selects = [...card('Preferences').querySelectorAll<HTMLSelectElement>('select')];
      expect(selects.map((select) => select.value)).toEqual(['dark', 'compact', 'memory', 'on']);
      expect(card('Notifications').querySelector<HTMLInputElement>('[data-focus="notice-question"]')!.checked).toBe(true);
    });

    it('shows the shortcuts, and opens Chrome’s shortcuts page to change it', async () => {
      await open();
      expect(kv(card('Keyboard shortcuts'))['Next workspace']).toBe('Ctrl+Shift+Right');
      expect(kv(card('Keyboard shortcuts'))['Previous workspace']).toBe('Ctrl+Shift+Left');
      expect(kv(card('Keyboard shortcuts'))['Focus the panel']).toBe('not bound');
      button('Change', card('Keyboard shortcuts')).click();
      expect(fake.mock.tabs.create).toHaveBeenCalledWith({ url: 'chrome://extensions/shortcuts' });
      fake.mock.commands.getAll.mockResolvedValue([]);
      await open();
      expect(kv(card('Keyboard shortcuts'))['Next workspace']).toBe('not bound');
    });

    it('follows the figure picked at the foot of the list while it is open', async () => {
      await open();
      await savePrefs({ figure: 'memory' });
      await flush();
      expect(card('Preferences').querySelectorAll('select')[2]!.value).toBe('memory');
    });

    it('follows the bell in the list header while it is open', async () => {
      await open();
      await savePrefs({ notificationsOn: false });
      await flush();
      expect(card('Notifications').querySelector<HTMLInputElement>('[data-focus="notifications-on"]')!.checked).toBe(false);
    });

    it('offers each theme and density, capitalised', async () => {
      await open();
      const selects = [...card('Preferences').querySelectorAll<HTMLSelectElement>('select')];
      expect(selects.map((select) => [...select.options].map((option) => option.textContent))).toEqual([
        ['System', 'Dark', 'Light'],
        ['Comfortable', 'Compact'],
        ['CPU', 'Memory', '5-hour limit', 'Weekly limit'],
        ['On', 'Off'],
      ]);
    });

    it('saves a change at once', async () => {
      await open();
      const [theme, density] = [...card('Preferences').querySelectorAll<HTMLSelectElement>('select')] as [HTMLSelectElement, HTMLSelectElement];
      // Each is saved on top of what the last stored, so they are made one after another as a person would.
      theme.value = 'dark';
      theme.dispatchEvent(new Event('change'));
      await flush();
      density.value = 'compact';
      density.dispatchEvent(new Event('change'));
      await flush();
      const box = card('Notifications').querySelector<HTMLInputElement>('[data-focus="notice-question"]')!;
      box.checked = true;
      box.dispatchEvent(new Event('change'));
      await flush();
      expect(fake.storage.local.prefs).toEqual({
        theme: 'dark',
        density: 'compact',
        figure: 'cpu',
        notificationsOn: true,
        notices: { ...normalizePrefs(undefined).notices, question: { on: true, sound: 'default' } },
        setupDismissed: false,
        usageRange: '14d',
        quickReplies: true,
        pins: ['yes', 'keep going'],
        dismissedWarnings: [],
      });
    });
  });

  describe('Updates, in the Helper card', () => {
    const status = (overrides: Partial<UpdateStatus> = {}): UpdateStatus => ({
      current: 'abc1234',
      branch: 'main',
      upstream: 'origin/main',
      release: 'v1.3.0',
      behind: 0,
      ahead: 0,
      dirty: false,
      commits: [],
      canUpdate: true,
      reason: null,
      ...overrides,
    });

    it('offers to check before anything has been checked', async () => {
      await open();
      expect(text('.settings-note', card('Helper'))).toEqual([]);
      button('Check for updates', card('Helper')).click();
      expect(sentOfType('checkUpdates')).toHaveLength(1);
      expect(button('Checking…', card('Helper')).disabled).toBe(true);
    });

    it('says it is up to date, with what is running and the latest release', async () => {
      await open();
      view.setUpdates({ type: 'updates', status: status(), error: null });
      expect(kv(card('Helper'))).toMatchObject({ Version: 'abc1234 on main (tracks origin/main)', 'Latest release': 'v1.3.0' });
      expect(text('.settings-note', card('Helper'))).toEqual(['Already up to date.']);
      expect(button('Update now', card('Helper'))).toBeUndefined();
    });

    it('says why it is not behind when the helper gives a reason', async () => {
      await open();
      view.setUpdates({ type: 'updates', status: status({ reason: 'On a feature branch.', upstream: null, release: null }), error: null });
      expect(text('.settings-note', card('Helper'))).toEqual(['On a feature branch.']);
      expect(kv(card('Helper')).Version).toBe('abc1234 on main');
    });

    it('lists the commits an update brings, and how many more there are', async () => {
      await open();
      view.setUpdates({
        type: 'updates',
        status: status({
          behind: 5,
          commits: [
            { short: 'a1', subject: 'Fix it' },
            { short: 'b2', subject: 'Add it' },
          ],
        }),
        error: null,
      });
      expect(kv(card('Helper')).Available).toBe('5 new commits');
      expect(text('.update-commit', card('Helper'))).toEqual(['a1  Fix it', 'b2  Add it', '…and 3 more']);
    });

    it('uses the singular for one commit', async () => {
      await open();
      view.setUpdates({ type: 'updates', status: status({ behind: 1, commits: [{ short: 'a1', subject: 'Fix it' }] }), error: null });
      expect(kv(card('Helper')).Available).toBe('1 new commit');
      expect(text('.update-commit.more', card('Helper'))).toEqual([]);
    });

    it('asks twice before updating, then waits for the helper and offers to reload the extension', async () => {
      await open();
      view.setUpdates({ type: 'updates', status: status({ behind: 1, commits: [{ short: 'a1', subject: 'Fix it' }] }), error: null });
      button('Update now', card('Helper')).click();
      expect(requests()).toEqual([]);
      button('Update, rebuild and restart?', card('Helper')).click();
      expect(requests()).toEqual([{ action: 'applyUpdate' }]);
      expect(button('Updating…', card('Helper')).disabled).toBe(true);
      expect(button('Reload extension', card('Helper'))).toBeUndefined();
      view.setResult({ type: 'adminResult', action: 'applyUpdate', ok: true, message: 'Updated. The helper is restarting.' });
      expect(text('.settings-note', card('Helper'))).toEqual(['Updated. The helper is restarting.']);
      button('Reload extension', card('Helper')).click();
      expect(fake.mock.runtime.reload).toHaveBeenCalled();
    });

    it('says why an update failed and lets it be tried again', async () => {
      await open();
      view.setUpdates({ type: 'updates', status: status({ behind: 1, commits: [{ short: 'a1', subject: 'Fix it' }] }), error: null });
      button('Update now', card('Helper')).click();
      button('Update, rebuild and restart?', card('Helper')).click();
      view.setResult({ type: 'adminResult', action: 'applyUpdate', ok: false, message: 'Not updated: npm install failed.' });
      expect(text('.settings-note.warn', card('Helper'))).toEqual(['Not updated: npm install failed.']);
      expect(button('Update now', card('Helper')).disabled).toBe(false);
      expect(button('Reload extension', card('Helper'))).toBeUndefined();
    });

    it('cannot update when it is not safe, and says why', async () => {
      await open();
      view.setUpdates({ type: 'updates', status: status({ behind: 2, canUpdate: false, reason: 'Uncommitted changes.', commits: [] }), error: null });
      expect(button('Update now', card('Helper')).disabled).toBe(true);
      expect(button('Update now', card('Helper')).title).toBe('Uncommitted changes.');
      expect(text('.settings-note.warn', card('Helper'))).toEqual(['Uncommitted changes.']);
    });

    it('says when a check failed, and lets it be tried again', async () => {
      await open();
      view.setUpdates({ type: 'updates', status: null, error: 'offline' });
      expect(text('.settings-note.warn', card('Helper'))).toEqual(['Could not check: offline']);
      button('Check for updates', card('Helper')).click();
      expect(sentOfType('checkUpdates')).toHaveLength(1);
    });
  });

  describe('the resources chart at the top of Workspaces', () => {
    const sample = (i: number, rssKb: number, cpu: number) => ({ t: 1_000_000 + i * 60_000, rssKb, cpu });
    const running = (id: string, name: string, history: ReturnType<typeof sample>[]) =>
      makeSession({ id, name, pid: 10, history, processes: [{ pid: 10, ppid: 1, command: 'claude', cpu: 2, rssKb: 100_000, elapsed: '01:00', ports: [] }] });

    it('charts the running workspaces together, with memory and CPU each scaled to its own peak', async () => {
      const a = running('ws-a', 'acme/app', [sample(0, 100_000, 10), sample(1, 200_000, 20), sample(2, 300_000, 30)]);
      const b = running('ws-b', 'acme/api', [sample(0, 100_000, 10), sample(1, 100_000, 10), sample(2, 100_000, 10)]);
      await open(makeSnapshot({ sessions: [a, b] }));
      const resources = card('Workspaces');
      expect(resources.querySelector('h3')!.textContent).toBe('Workspaces · 2 running');
      expect(text('.usage-headline span', resources)).toEqual(['245.3 MB', '5.5% CPU', 'across 2 running workspaces and the helper']);
      expect(resources.querySelector('.resources-lines .mem')!.getAttribute('points')).toBe('16.67,50.00 50.00,26.00 83.33,2.00');
      expect(resources.querySelectorAll('.resources-column')).toHaveLength(3);
      expect(resources.querySelector<HTMLElement>('.resources-column')!.dataset.tip).toContain('Memory 195.3 MB\nCPU 20.0%\n2 workspaces');
      expect(text('.usage-axis span', resources)).toEqual(['2m ago', "workspaces' peak 390.6 MB · 40.0%", 'now']);
    });

    it('lists the three workspaces using the most memory', async () => {
      const mk = (id: string, kb: number) =>
        makeSession({ id, name: `acme/${id}`, pid: 10, processes: [{ pid: 10, ppid: 1, command: 'claude', cpu: 1, rssKb: kb, elapsed: '01:00', ports: [] }] });
      await open(makeSnapshot({ sessions: [mk('one', 1000), mk('two', 4000), mk('three', 3000), mk('four', 2000)] }));
      expect([...card('Workspaces').querySelectorAll('.resources-top .kv .k')].map((n) => n.textContent)).toEqual(['acme/two', 'acme/three', 'acme/four']);
    });

    it('draws the chart while it is still collecting samples', async () => {
      await open(makeSnapshot({ sessions: [running('ws-a', 'acme/app', [sample(0, 100_000, 1), sample(1, 100_000, 1)])] }));
      expect(card('Workspaces').querySelector('.resources-chart')).not.toBeNull();
      expect(card('Workspaces').textContent).toContain('collecting samples');
      expect(card('Workspaces').querySelector('.usage-headline')).not.toBeNull();
    });

    it('has no chart and no note when nothing is running', async () => {
      await open(makeSnapshot({ sessions: [makeSession({ pid: null, processes: [], history: [] })] }));
      expect(card('Workspaces').querySelector('.resources-chart')).toBeNull();
      expect(card('Workspaces').textContent).not.toContain('collecting samples');
      expect(card('Workspaces').querySelector('.usage-headline')).toBeNull();
    });
  });

  describe('Usage', () => {
    const usage = (overrides: Partial<SystemSnapshot['usage']> = {}): SystemSnapshot['usage'] => ({
      daily: [
        makeUsageDay({ day: '2026-03-09', tokens: 1_000_000, costUsd: 3 }),
        makeUsageDay({ day: '2026-03-10', tokens: 10 }),
        makeUsageDay({ day: '2026-03-11' }),
      ],
      hourly: makeUsageHours(),
      workspaces: [],
      costUsd: 12.5,
      counting: false,
      unpriced: [],
      ...overrides,
    });
    const bars = () => [...card('Usage').querySelectorAll<HTMLElement>('.usage-bar')];
    const headline = () => text('.usage-headline span', card('Usage'));
    const pick = async (label: string) => {
      button(label, card('Usage')).click();
      await flush();
    };

    /** Sixty days ending 2026-03-11: ten tokens and a dollar each, but a hundred and ten dollars today. */
    const sixty = (): UsageDay[] =>
      Array.from({ length: 60 }, (_, i) => {
        const day = new Date(Date.UTC(2026, 2, 11) - (59 - i) * 86_400_000).toISOString().slice(0, 10);
        const today = i === 59;
        return makeUsageDay({
          day,
          tokens: today ? 100 : 10,
          costUsd: today ? 10 : 1,
          output: today ? 40 : 4,
          cacheRead: 1000,
          models: [{ model: 'claude-opus-5-5', tokens: today ? 100 : 10, costUsd: today ? 10 : 1 }],
        });
      });

    it('draws a bar a day, scaled to the busiest, with a sliver for any use and nothing for none', async () => {
      await open(makeSnapshot({ usage: usage() }));
      expect(bars().map((bar) => bar.querySelector<HTMLElement>('.usage-fill')!.style.height)).toEqual(['100%', '4%', '0%']);
      expect(bars()[0]!.dataset.tip).toBe('2026-03-09\n1.0M tokens · ~$3.00\n3-day average 1.0M');
      expect(bars()[0]!.dataset.tipTarget).toBe('.usage-fill');
    });

    it('splits the range by workspace, folding the smallest into one line, and leaves it out for a single workspace', async () => {
      const own = (name: string, tokens: number, costUsd: number) => ({ id: name, name, daily: [{ day: '2026-03-11', tokens, costUsd }] });
      const names = ['acme/app', 'acme/api', 'acme/web', 'acme/docs', 'acme/cli', 'acme/lib', 'acme/ops'];
      const workspaces = names.map((n, i) => own(n, 100, 7 - i));
      await open(makeSnapshot({ usage: usage({ daily: sixty(), workspaces }) }));
      await pick('Today');
      const rows = [...card('Usage').querySelectorAll('.usage-split-row')];
      expect(rows.map((r) => r.querySelector('.usage-split-name')!.textContent)).toEqual([...names.slice(0, 5), '2 more']);
      expect(rows[0]!.querySelector('.usage-split-figure')!.textContent).toBe('~$7.00 · 25%');
      expect(rows[5]!.querySelector('.usage-split-figure')!.textContent).toBe('~$3.00 · 11%');

      await open(makeSnapshot({ usage: usage({ daily: sixty(), workspaces: workspaces.slice(0, 1) }) }));
      await pick('Today');
      expect(card('Usage').querySelector('.usage-split')).toBeNull();
    });

    it('offers today, 7, 14 and 30 days, with 14 chosen to begin with', async () => {
      await open(makeSnapshot({ usage: usage() }));
      const buttons = [...card('Usage').querySelectorAll<HTMLButtonElement>('[aria-label="Usage range"] .usage-range-btn')];
      expect(buttons.map((b) => b.textContent)).toEqual(['Today', '7 days', '14 days', '30 days']);
      expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'true', 'false']);
    });

    it("draws a trend line over the bars, and notes each bar's average in its tip", async () => {
      await open(makeSnapshot({ usage: usage({ daily: sixty() }) }));
      const line = card('Usage').querySelector('.usage-trend polyline')!;
      expect(line.getAttribute('points')!.split(' ')).toHaveLength(14);
      expect(bars()[13]!.dataset.tip).toContain('3-day average 40');
    });

    it('averages today by the hour, stopping at the hour it is', async () => {
      const hourly = makeUsageHours({ 5: { tokens: 300 } });
      await open(makeSnapshot({ usage: usage({ daily: sixty(), hourly }) }));
      await pick('Today');
      expect(card('Usage').querySelector('.usage-trend polyline')!.getAttribute('points')!.split(' ')).toHaveLength(9);
      expect(bars()[5]!.dataset.tip).toContain('3-hour average 100');
      expect(bars()[12]!.dataset.tip).not.toContain('average');
    });

    it('draws as many bars as the range has days', async () => {
      await open(makeSnapshot({ usage: usage({ daily: sixty() }) }));
      expect(bars()).toHaveLength(14);
      await pick('30 days');
      expect(bars()).toHaveLength(30);
      expect(card('Usage').querySelector('.usage-chart')!.classList.contains('dense')).toBe(true);
      await pick('7 days');
      expect(bars()).toHaveLength(7);
      expect(bars().map((bar) => bar.classList.contains('now'))).toEqual([false, false, false, false, false, false, true]);
    });

    it('draws today by hour, marking the hour it is and dimming those still to come', async () => {
      const hourly = makeUsageHours({ 9: { tokens: 400, costUsd: 4 }, 11: { tokens: 100 }, 14: { tokens: 50 } });
      await open(makeSnapshot({ usage: usage({ daily: sixty(), hourly }) }));
      await pick('Today');
      expect(bars()).toHaveLength(24);
      // The snapshot is at 08:00, so hour 9 is still to come and is not averaged.
      expect(bars()[9]!.dataset.tip).toBe('09:00\n400 tokens · ~$4.00');
      expect(bars()[9]!.querySelector<HTMLElement>('.usage-fill')!.style.height).toBe('100%');
      expect(bars()[11]!.querySelector<HTMLElement>('.usage-fill')!.style.height).toBe('25%');
      expect(bars()[3]!.querySelector<HTMLElement>('.usage-fill')!.style.height).toBe('0%');
      // The snapshot was taken at 08:00 local time (12:00 UTC).
      expect(bars().map((bar, _hour) => (bar.classList.contains('now') ? 'now' : bar.classList.contains('context') ? 'later' : 'past'))).toEqual([
        ...Array(8).fill('past'),
        'now',
        ...Array(15).fill('later'),
      ]);
      expect(text('.usage-axis span', card('Usage'))).toEqual(['00:00', 'peak 400', '23:00']);
    });

    it('draws today against its week when the helper sends no hours', async () => {
      await open(makeSnapshot({ usage: { ...usage({ daily: sixty() }), hourly: undefined as unknown as UsageHour[] } }));
      await pick('Today');
      expect(bars()).toHaveLength(7);
      expect(bars().map((bar) => bar.classList.contains('context'))).toEqual([true, true, true, true, true, true, false]);
    });

    it('changes the cost and tokens, and how they compare with the range before, as the range does', async () => {
      await open(makeSnapshot({ usage: usage({ daily: sixty() }) }));
      await pick('Today');
      expect(headline()).toEqual(['~$10', '100 tokens', '↑ 900% vs yesterday']);
      await pick('7 days');
      expect(headline()).toEqual(['~$16', '160 tokens', '↑ 129% vs the previous 7 days']);
      await pick('14 days');
      expect(headline()).toEqual(['~$23', '230 tokens', '↑ 64% vs the previous 14 days']);
      await pick('30 days');
      expect(headline()).toEqual(['~$39', '390 tokens', '↑ 30% vs the previous 30 days']);
    });

    it('remembers the range, and uses it when the view is made again', async () => {
      await open(makeSnapshot({ usage: usage({ daily: sixty() }) }));
      await pick('30 days');
      expect(fake.storage.local.prefs).toMatchObject({ usageRange: '30d' });
      loadPanelHtml();
      view = createSettingsView({ send: () => true, onToggle: () => {} });
      await flush();
      await open(makeSnapshot({ usage: usage({ daily: sixty() }) }));
      expect(bars()).toHaveLength(30);
      expect(button('30 days', card('Usage')).getAttribute('aria-pressed')).toBe('true');
    });

    it('breaks the range down: per day, active days, busiest day, output, cache reads and model', async () => {
      await open(makeSnapshot({ usage: usage({ daily: sixty() }) }));
      await pick('7 days');
      expect(kv(card('Usage'))).toEqual({
        'Per day': '23 tokens · ~$2.29',
        'Active days': '7 of 7',
        'Busiest day': 'Mar 11 · 100 tokens · ~$10',
        Output: '64 tokens (40% of new work)',
        'Cache reads': '7.0K tokens',
        'By model': 'claude-opus-5-5160 tokens · ~$16 · 100%',
        'Since sessions began': '~$13',
      });
    });

    it('leaves out the per-day figures for a single day, which has no spread', async () => {
      await open(makeSnapshot({ usage: usage({ daily: sixty() }) }));
      await pick('Today');
      expect(Object.keys(kv(card('Usage')))).toEqual(['Output', 'Cache reads', 'By model', 'Since sessions began']);
    });

    it('lists the dearest models first, and folds the rest into a count', async () => {
      const models = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((model, i) => ({ model, tokens: 10, costUsd: i + 1 }));
      await open(makeSnapshot({ usage: usage({ daily: [makeUsageDay({ day: '2026-03-11', tokens: 70, costUsd: 28, models })] }) }));
      expect(text('.usage-model .usage-split-name', card('Usage'))).toEqual(['g', 'f', 'e', 'd', 'c']);
      expect(text('.usage-model .usage-split-figure', card('Usage'))[0]).toBe('10 tokens · ~$7.00 · 25%');
      expect(card('Usage').querySelector('.kv-list')!.lastElementChild!.textContent).toBe('+ 2 more');
    });

    it('says so when a range has no usage, rather than showing a page of zeros', async () => {
      await open(makeSnapshot({ usage: usage({ daily: [makeUsageDay({ day: '2026-03-11' })] }) }));
      expect(text('.settings-note', card('Usage'))[0]).toBe('No usage in the last 14 days.');
      expect(headline()).toEqual(['~$0', '0 tokens']);
      await pick('Today');
      expect(text('.settings-note', card('Usage'))[0]).toBe('No usage today.');
    });

    it('notes that counting is not done, and totals the cost since the sessions began', async () => {
      await open(makeSnapshot({ usage: usage({ counting: true }) }));
      expect(kv(card('Usage'))['Since sessions began']).toBe('~$13 (still counting…)');
    });

    it('names the models that have no rate, singular or plural', async () => {
      await open(makeSnapshot({ usage: usage({ unpriced: ['mystery'] }) }));
      expect(text('.settings-note.warn', card('Usage'))[0]).toBe('No rate for mystery, so it is missing from the cost. Add it under "pricing" in the config.');
      await open(makeSnapshot({ usage: usage({ unpriced: ['a', 'b'] }) }));
      expect(text('.settings-note.warn', card('Usage'))[0]).toBe(
        'No rate for a, b, so they are missing from the cost. Add them under "pricing" in the config.',
      );
    });

    it('shows the rates', async () => {
      await open();
      expect(text('.settings-note', card('Usage')).at(-1)).toContain('opus $15/$75');
    });
  });

  describe('layout', () => {
    const widen = async (width: number) => {
      Object.defineProperty(document.getElementById('settings-body')!, 'clientWidth', { configurable: true, value: width });
      await open(makeSnapshot());
    };
    const columnKeys = () =>
      [...document.querySelectorAll('#settings-cards > .settings-column')].map((c) => [...c.children].map((n) => (n as HTMLElement).dataset.key));

    it('is one column in a narrow panel, with Usage and the sessions still at the top', async () => {
      await widen(400);
      expect(columnKeys()).toHaveLength(1);
      expect(columnKeys()[0]!.slice(0, 3)).toEqual(['Usage', 'Plan usage', 'Workspaces']);
      expect(document.querySelector('.settings-top')).toBeNull();
    });

    it('is two columns when the panel is wide, with Usage and the sessions at the top of each', async () => {
      await widen(800);
      const columns = columnKeys();
      expect(columns).toHaveLength(2);
      expect(columns.map((c) => c[0])).toEqual(['Usage', 'Workspaces']);
      expect(columns[0]![1]).toBe('Plan usage');
    });

    it('is three when it is wider still, and keeps a focused dropdown where it is across a refresh', async () => {
      await widen(1200);
      expect(columnKeys().map((c) => c[0])).toEqual(['Usage', 'Workspaces', 'Plan usage']);
      const select = card('Preferences').querySelector('select')!;
      select.focus();
      const before = card('Preferences');
      view.setSystem({ type: 'system', snapshot: makeSnapshot(), error: null });
      expect(card('Preferences')).toBe(before);
      expect(document.activeElement).toBe(select);
    });
  });

  describe('Workspaces', () => {
    const running = makeSession({ id: 'ws-a', name: 'acme/app', pid: 10 });
    const stopped = makeSession({ id: 'ws-b', name: 'acme/api', pid: null, processes: [] });

    it('follows the order of the workspace list, at once when that changes', async () => {
      const [app, api] = [makeWorkspace({ id: 'ws-a' }), makeWorkspace({ id: 'ws-b' })];
      view.setWorkspaces([api, app]);
      await open(makeSnapshot({ sessions: [running, stopped] }));
      expect(text('.session-name', card('Workspaces'))).toEqual(['acme/api', 'acme/app']);
      const drawn = card('Workspaces');
      view.setWorkspaces([{ ...api }, { ...app }]);
      expect(card('Workspaces')).toBe(drawn);
      view.setWorkspaces([app, api]);
      expect(text('.session-name', card('Workspaces'))).toEqual(['acme/app', 'acme/api']);
    });

    it('lists every session, with the count of running ones in the title', async () => {
      await open(makeSnapshot({ sessions: [running, stopped] }));
      expect(card('Workspaces').querySelector('h3')!.textContent).toBe('Workspaces · 1 running');
      expect(text('.session-name', card('Workspaces'))).toEqual(['acme/app', 'acme/api']);
      expect(text('.session-detail', card('Workspaces'))).toEqual(['2.0 MB · 0.1%', 'not running']);
    });

    it('draws one chart of memory and CPU once a running session has been sampled a few times, in amber when memory is over the limit', async () => {
      const sample = (i: number, rssKb: number) => ({ t: 1_000_000 + i * 60_000, rssKb, cpu: i });
      const growing = makeSession({ id: 'ws-a', name: 'acme/app', pid: 10, history: [sample(0, 100_000), sample(1, 200_000), sample(2, 300_000)] });
      const leaking = makeSession({ id: 'ws-c', name: 'acme/web', pid: 11, history: [sample(0, 1_000_000), sample(1, 4_500_000), sample(2, 5_000_000)] });
      const fresh = makeSession({ id: 'ws-d', name: 'acme/cli', pid: 12, history: [sample(0, 100_000), sample(1, 100_000)] });
      await open(makeSnapshot({ sessions: [growing, leaking, fresh, stopped] }));
      const charts = [...card('Workspaces').querySelectorAll<SVGElement>('.session-head .resource-chart')];
      expect(charts).toHaveLength(2);
      expect(charts.map((c) => c.classList.contains('warn'))).toEqual([false, true]);
      // Each line is scaled to its own range, so both are drawn in the same box.
      expect(charts[0]!.querySelector('.mem')!.getAttribute('points')).toBe('0.0,15.0 30.0,8.0 60.0,1.0');
      expect(charts[0]!.querySelector('.cpu')!.getAttribute('points')).toBe('0.0,15.0 30.0,8.0 60.0,1.0');
      expect(charts[0]!.closest('.session-trend')!.getAttribute('title')).toBe(
        'Over the last 2m\nMemory: 293.0 MB now, peak 293.0 MB\nCPU: 2.0% now, peak 2.0%',
      );
      expect(card('Workspaces').querySelectorAll('.sparkline')).toHaveLength(0);
    });

    it('keeps the one chart in the header when a session is expanded, with no second pair of lines', async () => {
      const sample = (i: number) => ({ t: 1_000_000 + i * 60_000, rssKb: 100_000 + i * 1000, cpu: i });
      await open(makeSnapshot({ sessions: [makeSession({ id: 'ws-a', pid: 10, history: [sample(0), sample(1), sample(2)] })] }));
      card('Workspaces').querySelector<HTMLButtonElement>('.session-toggle')!.click();
      await flush();
      expect(card('Workspaces').querySelectorAll('.resource-chart')).toHaveLength(1);
      expect(card('Workspaces').querySelector('.session-trends')).toBeNull();
      expect(card('Workspaces').querySelector('.session-head .resource-chart')).not.toBeNull();
    });

    it('gives the process list a fixed box, and keeps where it was scrolled to across a refresh', async () => {
      const snapshot = makeSnapshot({ sessions: [makeSession({ id: 'ws-a', pid: 10 })] });
      await open(snapshot);
      card('Workspaces').querySelector<HTMLButtonElement>('.session-toggle')!.click();
      await flush();
      const procs = () => card('Workspaces').querySelector<HTMLElement>('.procs')!;
      expect(procs().classList.contains('fixed')).toBe(true);
      expect(procs().dataset.session).toBe('ws-a');
      procs().scrollTop = 40;
      procs().dispatchEvent(new Event('scroll'));
      view.setSystem({ type: 'system', snapshot: makeSnapshot({ sessions: [makeSession({ id: 'ws-a', pid: 10 })] }), error: null });
      expect(procs().scrollTop).toBe(40);
    });

    it('still renders when the helper does not report its own CPU yet', async () => {
      const { cpu: _cpu, ...helper } = makeSnapshot().helper;
      await open(makeSnapshot({ helper, sessions: [running] }));
      expect(text('.memory-line:not(.memory-total) .v', card('Workspaces'))).toEqual(['50.0 MB · –']);
      expect(text('.memory-total .v', card('Workspaces'))).toEqual(['52.0 MB · –']);
    });

    it('totals the helper and every workspace', async () => {
      await open(makeSnapshot({ sessions: [running, { ...running, id: 'ws-c' }] }));
      expect(text('.memory-line:not(.memory-total) .v', card('Workspaces'))).toEqual(['50.0 MB · 1.5%']);
      expect(text('.memory-total .v', card('Workspaces'))).toEqual(['54.0 MB · 1.7%']);
      expect(card('Workspaces').querySelector<HTMLElement>('.memory-total')!.title).toContain('Helper 50.0 MB + workspaces 4.0 MB');
    });

    it('says when there are no workspaces', async () => {
      await open(makeSnapshot({ sessions: [] }));
      expect(text('.settings-empty', card('Workspaces'))).toEqual(['No workspaces yet.']);
    });

    it('shows tokens and cost, once counted, with the total in the title', async () => {
      const tokens = { input: 1000, output: 500, cacheWrite: 500, cacheRead: 90_000, costUsd: 0.42, counting: false };
      await open(makeSnapshot({ sessions: [{ ...running, tokens }] }));
      expect(card('Workspaces').querySelector('h3')!.textContent).toBe('Workspaces · 1 running · 2.0K tokens');
      expect(text('.session-tokens', card('Workspaces'))).toEqual(['2.0K tokens · ~$0.42']);
      expect(card('Workspaces').querySelector<HTMLElement>('.session-tokens')!.title).toContain('cache read 90,000');
    });

    it('says counting while the first read runs, and leaves it out of the total', async () => {
      const tokens = { input: 1000, output: 0, cacheWrite: 0, cacheRead: 0, costUsd: 0, counting: true };
      await open(makeSnapshot({ sessions: [{ ...running, tokens }] }));
      expect(text('.session-tokens', card('Workspaces'))).toEqual(['counting tokens…']);
      expect(card('Workspaces').querySelector('h3')!.textContent).toBe('Workspaces · 1 running');
    });

    it('shows what claude is doing, and a missing directory', async () => {
      await open(makeSnapshot({ sessions: [{ ...running, status: 'needs_input', cwdMissing: true }] }));
      expect(text('.session-chip', card('Workspaces'))).toEqual(['needs input', 'directory missing']);
    });

    it('shows no status for a session that is not running', async () => {
      await open(makeSnapshot({ sessions: [{ ...stopped, status: 'working' }] }));
      expect(text('.session-chip', card('Workspaces'))).toEqual([]);
    });

    it('expands a running session to its processes, with ports, and collapses it again', async () => {
      const processes = [
        { pid: 10, ppid: 1, command: '-zsh', cpu: 0, rssKb: 1024, elapsed: '10:00', ports: [] },
        { pid: 11, ppid: 10, command: 'node server.js', cpu: 12.34, rssKb: 51_200, elapsed: '09:00', ports: [3000, 3001] },
      ];
      await open(makeSnapshot({ sessions: [{ ...running, processes }] }));
      const toggle = () => card('Workspaces').querySelector<HTMLButtonElement>('.session-toggle')!;
      expect(toggle().querySelector('.caret.open')).toBeNull();
      toggle().click();
      expect(toggle().querySelector('.caret.open')).not.toBeNull();
      expect(text('.proc .cmd', card('Workspaces'))).toEqual(['-zsh', 'node server.js']);
      expect(text('.proc .num', card('Workspaces'))).toEqual(['0.0%', '1.0 MB', '10:00', '12.3%', '50.0 MB', '09:00']);
      expect(text('.port', card('Workspaces'))).toEqual([':3000', ':3001']);
      expect(card('Workspaces').querySelector('.session-detail')!.textContent).toBe('51.0 MB · 12.3%');
      expect(card('Workspaces').querySelector('.session-ports')!.textContent).toBe(':3000 :3001');
      expect(card('Workspaces').querySelector('.session-count')!.textContent).toBe('2 processes');
      toggle().click();
      expect(card('Workspaces').querySelector('.procs')).toBeNull();
    });

    it('names the claude session when expanded, and copies its id', async () => {
      const writeText = vi.fn(async () => {});
      vi.stubGlobal('navigator', { clipboard: { writeText } });
      await open(makeSnapshot({ sessions: [{ ...running, claudeSessionId: '0b7c1b4a-6f3e-4c1a-9d2e-123456789abc' }] }));
      card('Workspaces').querySelector<HTMLButtonElement>('.session-toggle')!.click();
      const copy = button('Session 0b7c1b4a', card('Workspaces'));
      expect(copy.title).toContain('0b7c1b4a-6f3e-4c1a-9d2e-123456789abc');
      copy.click();
      expect(writeText).toHaveBeenCalledWith('0b7c1b4a-6f3e-4c1a-9d2e-123456789abc');
      expect(lastToast()?.text).toBe('Session id copied.');
    });

    it('cannot expand a session that is not running, so there is no restart to reach', async () => {
      await open(makeSnapshot({ sessions: [stopped] }));
      expect(card('Workspaces').querySelector<HTMLButtonElement>('.session-toggle')!.disabled).toBe(true);
      expect([...card('Workspaces').querySelectorAll('button')].some((b) => b.textContent === 'Restart')).toBe(false);
    });

    it('keeps restart under the accordion, and restarts after asking twice', async () => {
      await open(makeSnapshot({ sessions: [running] }));
      expect([...card('Workspaces').querySelectorAll('button')].some((b) => b.textContent === 'Restart')).toBe(false);
      card('Workspaces').querySelector<HTMLButtonElement>('.session-toggle')!.click();
      button('Restart', card('Workspaces')).click();
      button('End its shell?', card('Workspaces')).click();
      expect(requests()).toEqual([{ action: 'restartSession', id: 'ws-a' }]);
    });

    describe('processes', () => {
      const processes = [
        { pid: 10, ppid: 1, command: '-zsh', cpu: 0, rssKb: 1024, elapsed: '10:00', ports: [] },
        { pid: 11, ppid: 10, command: 'node server.js', cpu: 1, rssKb: 1024, elapsed: '09:00', ports: [3000] },
      ];
      const expand = async () => {
        await open(makeSnapshot({ sessions: [{ ...running, processes }] }));
        card('Workspaces').querySelector<HTMLButtonElement>('.session-toggle')!.click();
      };

      it('stops or force kills a process after asking twice, but never the shell itself', async () => {
        await expand();
        const rows = card('Workspaces').querySelectorAll('.proc');
        expect(rows[0]!.querySelector('.proc-actions')).toBeNull();
        button('Stop', rows[1] as HTMLElement).click();
        button('Stop it and its children?', card('Workspaces')).click();
        button('Force', card('Workspaces').querySelectorAll('.proc')[1] as HTMLElement).click();
        button('Force kill (SIGKILL)?', card('Workspaces')).click();
        expect(requests()).toEqual([
          { action: 'killProcess', id: 'ws-a', pid: 11 },
          { action: 'killProcess', id: 'ws-a', pid: 11, force: true },
        ]);
      });

      it('opens a listening port in a tab', async () => {
        await expand();
        card('Workspaces').querySelector<HTMLButtonElement>('.port')!.click();
        expect(fake.mock.tabs.create).toHaveBeenCalledWith({ url: 'http://localhost:3000' });
      });
    });

    describe('activity', () => {
      const events: TimelineEvent[] = [
        { at: '2026-03-10T11:00:00.000Z', kind: 'you', tool: '', summary: 'Fix the bug' },
        { at: '2026-03-10T11:01:00.000Z', kind: 'tool', tool: 'Edit', summary: 'Edit a.ts', file: '/src/a.ts' },
        { at: '2026-03-10T11:02:00.000Z', kind: 'tool', tool: 'Read', summary: 'Read b.ts', file: '/src/b.ts' },
        { at: '2026-03-10T11:03:00.000Z', kind: 'tool', tool: 'Write', summary: 'Write a.ts again', file: '/src/a.ts' },
        { at: '', kind: 'said', tool: '', summary: 'Done' },
      ];
      const expand = async () => {
        await open(makeSnapshot({ sessions: [running] }));
        card('Workspaces').querySelector<HTMLButtonElement>('.session-toggle')!.click();
        button('Show activity', card('Workspaces')).click();
      };

      it('asks for the timeline, shows loading, and keeps it current while shown', async () => {
        await expand();
        expect(sentOfType('timeline')).toEqual([{ type: 'timeline', id: 'ws-a' }]);
        expect(card('Workspaces').querySelector('.activity')!.textContent).toBe('Loading…');
        const link = card('Workspaces').querySelector<HTMLElement>('.session-actions .session-link')!;
        expect(link.getAttribute('aria-expanded')).toBe('true');
        expect(link.querySelector('.caret.open')).not.toBeNull();
        sent.length = 0;
        vi.advanceTimersByTime(3000);
        expect(sentOfType('timeline')).toEqual([{ type: 'timeline', id: 'ws-a' }]);
        button('Hide activity', card('Workspaces')).click();
        sent.length = 0;
        vi.advanceTimersByTime(3000);
        expect(sentOfType('timeline')).toEqual([]);
      });

      it('lists events newest first, naming who or what did each, and the files changed but not merely read', async () => {
        await expand();
        view.setTimeline({ type: 'timeline', id: 'ws-a', events, error: null });
        const activity = card('Workspaces').querySelector('.activity')!;
        expect(text('.activity-kind', activity)).toEqual(['Claude', 'Write', 'Read', 'Edit', 'You']);
        expect(text('.activity-text', activity)).toEqual(['Done', 'Write a.ts again', 'Read b.ts', 'Edit a.ts', 'Fix the bug']);
        expect(activity.querySelector('.activity-files')!.textContent).toBe('Changed 1 file: a.ts');
        expect(activity.querySelector<HTMLElement>('.activity-files')!.title).toBe('/src/a.ts');
        expect(text('.activity-time', activity)[0]).toBe('');
      });

      it('names several changed files, in the order first changed', async () => {
        await expand();
        view.setTimeline({
          type: 'timeline',
          id: 'ws-a',
          error: null,
          events: [
            { at: '', kind: 'tool', tool: 'Edit', summary: 'x', file: '/src/b.ts' },
            { at: '', kind: 'tool', tool: 'Edit', summary: 'y', file: '/lib/c.ts' },
          ],
        });
        expect(card('Workspaces').querySelector('.activity-files')!.textContent).toBe('Changed 2 files: b.ts, c.ts');
      });

      it('says when there is nothing yet, or it could not be read', async () => {
        await expand();
        view.setTimeline({ type: 'timeline', id: 'ws-a', events: [], error: null });
        expect(card('Workspaces').querySelector('.activity')!.textContent).toBe('Nothing yet.');
        view.setTimeline({ type: 'timeline', id: 'ws-a', events: [], error: 'no transcript' });
        expect(card('Workspaces').querySelector('.activity')!.textContent).toBe('no transcript');
      });
    });
  });

  describe('Data', () => {
    it('shows the sizes', async () => {
      await open(makeSnapshot({ storage: { uploadsBytes: 5 * 1024 * 1024, logBytes: 2048, dataBytes: 1024 } }));
      expect(kv(card('Data'))).toEqual({ Uploads: '5.0 MB', 'Helper log': '2.0 KB', 'Data folder': '1.0 KB' });
    });

    it('asks twice before clearing uploads or the log', async () => {
      await open();
      button('Clear uploads', card('Data')).click();
      button('Delete all uploads?', card('Data')).click();
      button('Clear log', card('Data')).click();
      button('Empty the log?', card('Data')).click();
      expect(requests()).toEqual([{ action: 'clearUploads' }, { action: 'clearLog' }]);
    });

    it('prunes worktrees and exports at one click', async () => {
      await open();
      button('Prune worktrees', card('Data')).click();
      button('Export workspaces', card('Data')).click();
      expect(requests()).toEqual([{ action: 'pruneWorktrees' }]);
      expect(sent.map((message) => message.type)).toEqual(['admin', 'exportData']);
    });
  });

  describe('Configuration', () => {
    it('shows the effective config', async () => {
      const snapshot = makeSnapshot();
      await open({
        ...snapshot,
        config: { ...snapshot.config, repoDirs: { app: '/Users/me/app' }, watchRepos: ['acme/app'], defaultModel: 'opus' },
      });
      const facts = kv(card('Configuration'));
      expect(facts['Default directory']).toBe('~');
      expect(facts['Default model']).toBe('opus');
      expect(facts.Command).toBe('claude');
      expect(facts['Repo folders']).toBe('~/code');
      expect(text('.repo-dir .mono', card('Configuration'))).toEqual(['app', '~/app']);
      expect(facts['Watched repos']).toBe('acme/app');
      expect(facts.Prices).toBe('opus: $15 in / $75 out');
      expect(facts['Warn above']).toBe('4096 MB per workspace\nservers idle 4 h');
      expect(facts.Jira).toBe('none');
      expect(facts['Ignored entries']).toBeUndefined();
      expect(text('.settings-note', card('Configuration'))[0]).toBe(
        'Read from ~/.chrome-workspaces/config.json. Edit sets the default directory, model, command and prompts; for the rest, edit the file and restart the helper.',
      );
    });

    it('opens the editor from Edit in place of the cards, applies what the helper sends, and closes with Settings', async () => {
      await open();
      button('Edit', card('Configuration')).click();
      expect(sentOfType('getConfigEdit')).toHaveLength(1);
      expect($('settings-body').hidden).toBe(true);
      const editor = document.querySelector<HTMLFormElement>('.config-editor')!;
      expect(editor.hidden).toBe(false);
      view.setConfigEdit({
        type: 'configEdit',
        edit: {
          values: { defaultCwd: '~/code', defaultModel: '', claudeCommand: '', promptsFile: '', loopUsageLimit: '' },
          promptsPath: '/p.md',
          prompts: null,
        },
        error: null,
      });
      expect(editor.querySelector('input')!.value).toBe('~/code');
      view.setConfigSaved({ type: 'configSaved', ok: true, message: 'Saved.', edit: null });
      expect(lastToast()?.text).toBe('Saved.');
      expect($('settings-body').hidden).toBe(false);
      button('Edit', card('Configuration')).click();
      view.close();
      expect(editor.hidden).toBe(true);
      expect($('settings-body').hidden).toBe(false);
    });

    it('says none for empty lists, and claude’s own model by default', async () => {
      const snapshot = makeSnapshot();
      await open({ ...snapshot, config: { ...snapshot.config, repoRoots: [] } });
      const facts = kv(card('Configuration'));
      expect(facts['Repo folders']).toBe('none');
      expect(facts['Repo directories']).toBe('none');
      expect(facts['Watched repos']).toBe('none');
      expect(facts['Default model']).toBe("claude's own");
      expect(facts['Claude arguments']).toBeUndefined();
      expect(facts['Team prompts']).toBeUndefined();
      expect(facts['Team templates']).toBeUndefined();
    });

    it('shows the Jira site, and the entries the helper ignored with why', async () => {
      const snapshot = makeSnapshot();
      await open({
        ...snapshot,
        config: { ...snapshot.config, jiraBaseUrl: 'https://acme.atlassian.net' },
        setup: { ...snapshot.setup, configProblems: ['watchRepos entry "x" is ignored.', 'defaultModel is not a model name.'] },
      });
      const facts = kv(card('Configuration'));
      expect(facts.Jira).toBe('https://acme.atlassian.net');
      expect(facts['Ignored entries']).toBe('watchRepos entry "x" is ignored.\ndefaultModel is not a model name.');
    });

    it('shows the plan usage loop runs are held at, or that they never are', async () => {
      const snapshot = makeSnapshot();
      await open(snapshot);
      expect(kv(card('Configuration'))['Hold loop runs at']).toBe('80% plan usage');
      await open({ ...snapshot, config: { ...snapshot.config, loopUsageLimit: 100 } });
      expect(kv(card('Configuration'))['Hold loop runs at']).toBe('never');
    });

    it('shows the claude arguments and the team files', async () => {
      const snapshot = makeSnapshot();
      await open({
        ...snapshot,
        config: {
          ...snapshot.config,
          claudeArgs: ['--permission-mode', 'acceptEdits'],
          promptsFiles: ['/team/a.md', '/team/b.md'],
          templatesFile: '/team/t.json',
        },
      });
      const facts = kv(card('Configuration'));
      expect(facts['Claude arguments']).toBe('--permission-mode acceptEdits');
      expect(facts['Team prompts']).toBe('/team/a.md\n/team/b.md');
      expect(facts['Team templates']).toBe('/team/t.json');
    });
  });

  describe('Needs attention', () => {
    const warnings = [
      { id: 'ws-a', name: 'acme/app', kind: 'memory' as const, message: 'acme/app is using 5 GB' },
      { id: 'ws-a', name: 'acme/app', kind: 'idle-server' as const, message: 'A server on :3000 has been idle 6 h', pid: 77 },
    ];

    it('lists warnings with their count, and the limits', async () => {
      await open(makeSnapshot({ warnings }));
      expect(cards()[0]!.dataset.key).toBe('Needs attention');
      expect(text('.warning-text', cards()[0]!)).toEqual(['acme/app is using 5 GB', 'A server on :3000 has been idle 6 h']);
      expect(cards()[0]!.querySelector('h3')!.textContent).toBe('Needs attention · 2');
      expect(text('.settings-note', cards()[0]!)[0]).toContain('4096 MB per workspace, servers idle over 4 h');
      expect(view.warningCount).toBe(2);
    });

    it('offers to stop only an idle server, after asking twice', async () => {
      await open(makeSnapshot({ warnings }));
      expect(text('button', cards()[0]!)).toEqual(['Dismiss', 'Stop it', 'Dismiss']);
      button('Stop it', cards()[0]!).click();
      button('Stop it?', cards()[0]!).click();
      expect(requests()).toEqual([{ action: 'killProcess', id: 'ws-a', pid: 77 }]);
    });

    it('hides a dismissed warning from the card and the count, and remembers it', async () => {
      await open(makeSnapshot({ warnings }));
      cards()[0]!.querySelectorAll<HTMLButtonElement>('button')[0]!.click();
      await flush();
      expect(text('.warning-text', card('Needs attention')!)).toEqual(['A server on :3000 has been idle 6 h']);
      expect(card('Needs attention')!.querySelector('h3')!.textContent).toBe('Needs attention · 1');
      expect(view.warningCount).toBe(1);
      expect(fake.storage.local.prefs).toMatchObject({ dismissedWarnings: ['memory:ws-a:'] });
      // Still dismissed at the next snapshot.
      view.setSystem({ type: 'system', snapshot: makeSnapshot({ warnings }), error: null });
      expect(view.warningCount).toBe(1);
    });

    it('drops the card once every warning is dismissed', async () => {
      await open(makeSnapshot({ warnings }));
      button('Dismiss', cards()[0]!).click();
      button('Dismiss', card('Needs attention')!).click();
      expect(card('Needs attention')).toBeUndefined();
      expect(view.warningCount).toBe(0);
    });

    it('shows a dismissed warning again once it has cleared and come back', async () => {
      await open(makeSnapshot({ warnings }));
      button('Dismiss', cards()[0]!).click();
      view.setSystem({ type: 'system', snapshot: makeSnapshot({ warnings: [warnings[1]!] }), error: null });
      view.setSystem({ type: 'system', snapshot: makeSnapshot({ warnings }), error: null });
      expect(view.warningCount).toBe(2);
    });

    it('keeps a server warning dismissed through a snapshot where its CPU blipped, while the process lives', async () => {
      const server = { pid: 77, ppid: 10, command: 'node', cpu: 8, rssKb: 1000, elapsed: '20:00:00', ports: [3000] };
      const sessions = [makeSession({ id: 'ws-a', pid: 10, processes: [server] })];
      await open(makeSnapshot({ warnings, sessions }));
      button('Dismiss', cards()[0]!).click();
      button('Dismiss', card('Needs attention')!).click();
      view.setSystem({ type: 'system', snapshot: makeSnapshot({ warnings: [], sessions }), error: null });
      view.setSystem({ type: 'system', snapshot: makeSnapshot({ warnings: [warnings[1]!], sessions }), error: null });
      expect(view.warningCount).toBe(0);
      // Once the process is gone the dismissal is forgotten.
      view.setSystem({ type: 'system', snapshot: makeSnapshot({ warnings: [], sessions: [makeSession({ id: 'ws-a', pid: 10 })] }), error: null });
      view.setSystem({ type: 'system', snapshot: makeSnapshot({ warnings: [warnings[1]!], sessions }), error: null });
      expect(view.warningCount).toBe(1);
    });

    it('is absent when there are no warnings', async () => {
      await open();
      expect(card('Needs attention')).toBeUndefined();
      expect(view.warningCount).toBe(0);
    });
  });

  describe('Getting started', () => {
    const incomplete = () => makeSnapshot({ setup: { promptsFileExists: false, repoRoots: [], statusHooks: true, configProblems: [] } });

    it('lists what is done and what is not, with what to do about it', async () => {
      await open(incomplete());
      const setup = card('Getting started');
      expect(setup.querySelector('h3')!.textContent).toBe('Getting started · 7 of 9 done');
      const open_ = [...setup.querySelectorAll('.setup-row:not(.done)')];
      expect(open_.map((row) => row.querySelector('.setup-label')!.textContent)).toEqual(['Prompts file', 'Repo folders']);
      expect(open_[0]!.querySelector('.setup-detail')!.textContent).toContain('npm run setup');
      expect(setup.querySelectorAll('.setup-row.done .setup-detail')).toHaveLength(0);
      expect(view.setupRemaining).toBe(2);
    });

    it('is absent when everything is done', async () => {
      await open();
      expect(card('Getting started')).toBeUndefined();
      expect(view.setupRemaining).toBe(0);
    });

    it('counts the switch shortcut as open until one is bound', async () => {
      fake.mock.commands.getAll.mockResolvedValue([]);
      view.setSystem({ type: 'system', snapshot: makeSnapshot(), error: null });
      await flush();
      view.show();
      expect(card('Getting started').querySelector('.setup-row:not(.done) .setup-label')!.textContent).toBe('Switch shortcut');
    });

    it('can be dismissed, remembering that, and then stops counting', async () => {
      await open(incomplete());
      button('Dismiss', card('Getting started')).click();
      await flush();
      expect(card('Getting started')).toBeUndefined();
      expect(fake.storage.local.prefs).toMatchObject({ setupDismissed: true });
      expect(view.setupRemaining).toBe(0);
    });

    it('stays dismissed when the view is made again', async () => {
      fake.storage.local.prefs = { setupDismissed: true };
      loadPanelHtml();
      view = createSettingsView({ send: () => true, onToggle: () => {} });
      await flush();
      await open(incomplete());
      expect(card('Getting started')).toBeUndefined();
    });
  });
});

describe('searching', () => {
  const search = () => $<HTMLInputElement>('settings-search');
  const type = (value: string) => {
    search().value = value;
    search().dispatchEvent(new Event('input', { bubbles: true }));
  };
  const press = (key: string, init: KeyboardEventInit = {}, on: EventTarget = search()) =>
    on.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));

  it('leaves only the cards that match, through a refresh too, and says when none do', async () => {
    await open();
    type('density');
    expect(cards().map((node) => node.dataset.key)).toEqual(['Preferences']);
    view.setSystem({ type: 'system', snapshot: makeSnapshot(), error: null });
    expect(cards().map((node) => node.dataset.key)).toEqual(['Preferences']);
    type('nothing like it');
    expect($('settings-cards').textContent).toBe('No settings match.');
  });

  it('clears on Escape first and leaves on the next, and starts empty when opened again', async () => {
    await open();
    type('density');
    press('Escape');
    expect(view.isOpen).toBe(true);
    expect(search().value).toBe('');
    expect(cards().length).toBeGreaterThan(1);
    type('density');
    view.close();
    await open();
    expect(search().value).toBe('');
    press('Escape');
    expect(view.isOpen).toBe(false);
  });

  const filter = (name: string) => button(name, $('settings-filters'));
  const names = () => cards().map((node) => node.dataset.key);
  const pressed = () => text('[aria-pressed="true"]', $('settings-filters'));

  it('narrows the page to a group of cards, and back by All or the same filter again', async () => {
    await open(makeSnapshot({ sounds: ['Glass'] }));
    const all = names();
    expect(pressed()).toEqual(['All']);
    filter('Notifications').click();
    expect(names()).toEqual(['Notifications', 'Your sounds']);
    expect(pressed()).toEqual(['Notifications']);
    view.setSystem({ type: 'system', snapshot: makeSnapshot({ sounds: ['Glass'] }), error: null });
    expect(names()).toEqual(['Notifications', 'Your sounds']);
    filter('Notifications').click();
    expect(names()).toEqual(all);
    filter('Usage').click();
    filter('All').click();
    expect(names()).toEqual(all);
  });

  it('lays what is left across the rows of a wide panel, and puts the page back as it was', async () => {
    Object.defineProperty($('settings-body'), 'clientWidth', { configurable: true, value: 1100 });
    const columns = () =>
      [...document.querySelectorAll('#settings-cards > .settings-column')].map((c) => [...c.children].map((n) => (n as HTMLElement).dataset.key));
    await open(makeSnapshot({ sounds: ['Glass'] }));
    const before = columns();
    filter('System').click();
    expect(columns()).toEqual([['Helper'], ['Data'], ['Configuration']]);
    filter('Notifications').click();
    expect(columns()).toEqual([['Notifications'], ['Your sounds']]);
    filter('All').click();
    expect(columns()).toEqual(before);
    type('density');
    expect(columns()).toEqual([['Preferences']]);
  });

  it('searches within the filter, and offers the rest when nothing there matches', async () => {
    await open();
    filter('Usage').click();
    type('density');
    expect(cards()).toEqual([]);
    expect($('settings-cards').textContent).toContain('No settings match in Usage.');
    button('Search all settings').click();
    expect(names()).toEqual(['Preferences']);
    expect(pressed()).toEqual(['All']);
    expect(document.activeElement).toBe(search());
  });

  it('starts unfiltered when opened again, and has every card in a filter but those that want attention', async () => {
    await open();
    const all = names();
    const filtered = Object.values(FILTERS).flat() as string[];
    expect(all.filter((name) => !filtered.includes(name!)).filter((name) => name !== 'Getting started' && name !== 'Needs attention')).toEqual([]);
    filter('System').click();
    expect(names()).not.toEqual(all);
    view.close();
    await open();
    expect(names()).toEqual(all);
  });

  it('is where the find shortcut goes while Settings is open', async () => {
    press('f', { metaKey: true }, document);
    expect(document.activeElement).not.toBe(search());
    await open();
    press('f', { metaKey: true }, document);
    expect(document.activeElement).toBe(search());
  });
});

describe('redrawing', () => {
  it('keeps the scroll position', async () => {
    await open();
    $('settings-body').scrollTop = 120;
    view.setSystem({ type: 'system', snapshot: makeSnapshot(), error: null });
    expect($('settings-body').scrollTop).toBe(120);
  });

  it('keeps the place in the list of your own sounds, in a card of its own', async () => {
    const snapshot = makeSnapshot({ sounds: ['Glass', 'custom:chime.mp3'] });
    await open(snapshot);
    const names = cards().map((node) => node.dataset.key);
    expect(names[names.indexOf('Notifications') + 1]).toBe('Your sounds');
    const list = () => card('Your sounds').querySelector<HTMLElement>('.own-sounds')!;
    list().scrollTop = 40;
    view.setSystem({ type: 'system', snapshot, error: null });
    expect(list().scrollTop).toBe(40);
  });

  it('leaves a card with a focused dropdown in place, so the dropdown stays open', async () => {
    await open();
    const select = card('Preferences').querySelector<HTMLSelectElement>('select')!;
    select.focus();
    const before = card('Preferences');
    view.setSystem({ type: 'system', snapshot: makeSnapshot({ helper: { ...makeSnapshot().helper, pid: 99 } }), error: null });
    expect(card('Preferences')).toBe(before);
    expect(kv(card('Helper')).Process).toBe('pid 99');
  });
});

describe('download', () => {
  it('saves the export as a dated JSON file, then releases it', () => {
    const create = vi.fn(() => 'blob:abc');
    const revoke = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }));
    const clicked: { download: string; href: string }[] = [];
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      clicked.push({ download: this.download, href: this.href });
    };
    view.download('{"a":1}');
    HTMLAnchorElement.prototype.click = click;
    expect(clicked).toEqual([{ download: 'chrome-workspaces-2026-03-10.json', href: 'blob:abc' }]);
    expect(revoke).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(revoke).toHaveBeenCalledWith('blob:abc');
  });
});
