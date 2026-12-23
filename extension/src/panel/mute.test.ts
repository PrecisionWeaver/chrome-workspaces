// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installChrome } from '../../testing/chrome-mock';
import { loadPanelHtml } from '../../testing/fixtures';
import { flush } from '../../testing/flush';
import { savePrefs } from '../app/prefs';
import { createMute } from './mute';

let fake: ReturnType<typeof installChrome>;
let button: HTMLButtonElement;
beforeEach(() => {
  fake = installChrome();
  loadPanelHtml();
  button = document.getElementById('unmute') as HTMLButtonElement;
});
afterEach(() => vi.unstubAllGlobals());

describe('createMute', () => {
  it('mutes and unmutes, showing the bell only while muted and leaving other preferences alone', async () => {
    fake.storage.local.prefs = { theme: 'dark' };
    const mute = createMute(button);
    await flush();
    expect([mute.muted, button.hidden]).toEqual([false, true]);
    mute.toggle();
    await flush();
    expect([mute.muted, button.hidden]).toEqual([true, false]);
    expect(fake.storage.local.prefs).toMatchObject({ muted: true, theme: 'dark' });
    button.click();
    await flush();
    expect([mute.muted, button.hidden]).toEqual([false, true]);
  });

  it('starts as it was left, and follows a change made elsewhere', async () => {
    fake.storage.local.prefs = { muted: true };
    const mute = createMute(button);
    await flush();
    expect([mute.muted, button.hidden]).toEqual([true, false]);
    await savePrefs({ muted: false });
    await flush();
    expect([mute.muted, button.hidden]).toEqual([false, true]);
  });
});
