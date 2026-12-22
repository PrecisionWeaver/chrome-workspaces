// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadPanelHtml } from '../../testing/fixtures';
import { createNotices, INSTALL_COMMAND, type Notices } from './notices';
import { flush } from '../../testing/flush';

const startHelper = vi.fn(async () => {});
const helperFailure = vi.fn(async (): Promise<{ reason: string; at: string } | null> => null);
const getHelper = vi.fn(async (): Promise<unknown> => ({ token: 't', port: 1 }));
vi.mock('../app/helper-client', () => ({
  startHelper: () => startHelper(),
  getHelper: () => getHelper(),
  helperFailure: () => helperFailure(),
  isHostMissing: (error: unknown) => /native messaging host not found/i.test(String(error)),
}));

let notices: Notices;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const notice = () => $<HTMLDivElement>('notice');
const action = () => notice().querySelector<HTMLButtonElement>('.notice-action')!;

beforeEach(() => {
  loadPanelHtml();
  startHelper.mockReset();
  startHelper.mockResolvedValue(undefined);
  helperFailure.mockReset();
  helperFailure.mockResolvedValue(null);
  getHelper.mockReset();
  getHelper.mockResolvedValue({ token: 't', port: 1 });
  notices = createNotices();
});
afterEach(() => vi.unstubAllGlobals());

describe('clearing the bar', () => {
  it('hides it and empties it once the helper connects', () => {
    notices.showOffline();
    notices.clear();
    expect(notice().hidden).toBe(true);
    expect(notice().textContent).toBe('');
  });
});

describe('the helper offline', () => {
  it('says the helper is not running, with a button to start it', () => {
    notices.showOffline();
    expect(notice().hidden).toBe(false);
    expect(notice().textContent).toContain('Helper not running.');
    action().click();
    expect(startHelper).toHaveBeenCalled();
    expect(notice().textContent).toContain('Starting the helper…');
    expect(action().disabled).toBe(true);
  });

  it('keeps saying how starting it went while reconnects go on failing, and reconnects at once when it started', async () => {
    const started = vi.fn();
    notices = createNotices(started);
    notices.showOffline();
    action().click();
    notices.showOffline();
    expect(notice().textContent).toContain('Starting the helper…');
    await flush();
    expect(started).toHaveBeenCalledTimes(1);
    notices.clear();
    notices.showOffline();
    expect(notice().textContent).toContain('Helper not running.');
  });

  it('says at once what error the helper stopped on', async () => {
    helperFailure.mockResolvedValue({ reason: 'bad config', at: new Date().toISOString() });
    notices.showOffline();
    await flush();
    expect(notice().textContent).toContain('The helper stopped on an error: bad config');
  });

  it('says what error the helper stopped on, also when that is only known at a later look', async () => {
    notices.showOffline();
    await flush();
    expect(notice().textContent).toContain('Helper not running.');
    helperFailure.mockResolvedValue({ reason: 'bad config', at: new Date().toISOString() });
    notices.showOffline();
    await flush();
    expect(notice().textContent).toContain('The helper stopped on an error: bad config');
    expect(action().disabled).toBe(false);
  });

  describe('once told to start', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it('says why it could not, going by an error from after it was asked, and lets it be tried again', async () => {
      helperFailure.mockResolvedValue({ reason: 'old', at: new Date(Date.now() - 60_000).toISOString() });
      notices.showOffline();
      action().click();
      await vi.advanceTimersByTimeAsync(2000);
      expect(notice().textContent).toContain('Starting the helper…');
      helperFailure.mockResolvedValue({ reason: 'new', at: new Date().toISOString() });
      await vi.advanceTimersByTimeAsync(2000);
      expect(notice().textContent).toContain('The helper could not start: new');
      expect(action().disabled).toBe(false);
    });

    it('says so when it is still not up after a while, and nothing once it is', async () => {
      notices.showOffline();
      action().click();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(notice().textContent).toContain('The helper has not started.');
      action().click();
      await vi.advanceTimersByTimeAsync(1000);
      notices.clear();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(notice().hidden).toBe(true);
      expect(notice().textContent).toBe('');
    });
  });

  it('says why starting failed and lets it be tried again', async () => {
    startHelper.mockRejectedValue(new Error('not installed'));
    notices.showOffline();
    action().click();
    await flush();
    expect(notice().textContent).toContain('Could not start the helper: not installed. Try npm run agent:start.');
    expect(action().disabled).toBe(false);
  });

  it('tells a missing native host to run the installer instead of offering to start it', async () => {
    getHelper.mockRejectedValueOnce(new Error('Specified native messaging host not found.'));
    notices.showOffline();
    await flush();
    expect(notice().textContent).toContain('The helper is not installed.');
    expect(notice().textContent).toContain('clone it');
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    action().click();
    expect(writeText).toHaveBeenCalledWith(INSTALL_COMMAND);
    expect(action().textContent).toBe('Copied');
  });

  it('leaves the bar cleared when the helper connected before the host check came back', async () => {
    getHelper.mockRejectedValueOnce(new Error('Specified native messaging host not found.'));
    notices.showOffline();
    notices.clear();
    await flush();
    expect(notice().hidden).toBe(true);
  });

  it('points to the installer when starting fails because the native host is missing', async () => {
    startHelper.mockRejectedValue(new Error('Specified native messaging host not found.'));
    notices.showOffline();
    action().click();
    await flush();
    expect(notice().textContent).toContain('The helper is not installed.');
  });
});
