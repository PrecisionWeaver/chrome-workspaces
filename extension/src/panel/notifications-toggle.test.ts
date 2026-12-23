// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installChrome } from '../../testing/chrome-mock';
import { loadPanelHtml } from '../../testing/fixtures';
import { flush } from '../../testing/flush';
import { savePrefs } from '../app/prefs';
import { createNotificationsToggle } from './notifications-toggle';

let fake: ReturnType<typeof installChrome>;
let button: HTMLButtonElement;
beforeEach(() => {
  fake = installChrome();
  loadPanelHtml();
  button = document.getElementById('notifications-toggle') as HTMLButtonElement;
});
afterEach(() => vi.unstubAllGlobals());

const shown = () => [button.querySelector('use')!.getAttribute('href'), button.getAttribute('aria-checked')];
const ON = ['#i-bell', 'true'];
const OFF = ['#i-bell-off', 'false'];

describe('createNotificationsToggle', () => {
  it('turns notifications off and on, striking the bell through while off and leaving other preferences alone', async () => {
    fake.storage.local.prefs = { theme: 'dark' };
    const toggle = createNotificationsToggle(button);
    await flush();
    expect([toggle.on, shown()]).toEqual([true, ON]);
    button.click();
    await flush();
    expect([toggle.on, shown()]).toEqual([false, OFF]);
    expect(button.title).toBe('Notifications are off. Click to turn them on');
    expect(fake.storage.local.prefs).toMatchObject({ notificationsOn: false, theme: 'dark' });
    toggle.toggle();
    await flush();
    expect([toggle.on, shown()]).toEqual([true, ON]);
  });

  it('starts as it was left, and follows a change made elsewhere', async () => {
    fake.storage.local.prefs = { notificationsOn: false };
    createNotificationsToggle(button);
    await flush();
    expect(shown()).toEqual(OFF);
    await savePrefs({ notificationsOn: true });
    await flush();
    expect(shown()).toEqual(ON);
  });
});
