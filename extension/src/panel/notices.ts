import { errorMessage } from '../../../shared/protocol/errors';
import { getHelper, isHostMissing, startHelper } from '../app/helper-client';
import { $, el } from '../ui/dom';

export const INSTALL_COMMAND =
  'git clone https://github.com/PrecisionWeaver/chrome-workspaces.git && cd chrome-workspaces && npm install && npm run install-app';

/**
 * The notice bar above the terminal: what to do about a helper that is not running or not installed. It says what
 * the connection is now, so it stays until that changes; something that just happened is a toast (`ui/toast.ts`).
 */
export interface Notices {
  /** Hides the bar, once the helper is connected. */
  clear(): void;
  showOffline(): void;
  showInstall(): void;
}

/** `onStarted` is called once the helper was told to start, so the connection need not wait out its backoff. */
export function createNotices(onStarted: () => void = () => {}): Notices {
  const noticeEl = $<HTMLDivElement>('notice');
  // Every failed reconnect says the helper is offline again; the bar is left alone, or it would wipe how starting it went.
  let offline = false;

  function clear(): void {
    offline = false;
    noticeEl.hidden = true;
    noticeEl.replaceChildren();
  }

  // Chrome finds no native host until install-app has registered it, so there is nothing for Start helper to start.
  function showInstall(): void {
    const copy = el('button', 'Copy command', 'notice-action');
    copy.type = 'button';
    copy.onclick = () => {
      void navigator.clipboard.writeText(INSTALL_COMMAND);
      copy.textContent = 'Copied';
    };
    noticeEl.hidden = false;
    noticeEl.replaceChildren(
      el(
        'span',
        'The helper is not installed. It comes from the repo, not the extension: clone it, run npm install and npm run install-app in it, then restart Chrome.',
      ),
      copy,
    );
  }

  function showOffline(): void {
    if (offline) return;
    offline = true;
    const start = el('button', 'Start helper', 'notice-action');
    start.type = 'button';
    const message = el('span', 'Helper not running.');
    start.onclick = () => {
      start.disabled = true;
      message.textContent = 'Starting the helper…';
      // On success the control connection reconnects and clears this notice.
      startHelper().then(onStarted, (error) => {
        if (isHostMissing(error)) return showInstall();
        message.textContent = `Could not start the helper: ${errorMessage(error)}. Try npm run agent:start.`;
        start.disabled = false;
      });
    };
    noticeEl.hidden = false;
    noticeEl.replaceChildren(message, start);
    // A helper that was never installed is not "not running"; say so up front.
    getHelper().catch((error) => {
      if (isHostMissing(error) && noticeEl.contains(message)) showInstall();
    });
  }

  return { clear, showOffline, showInstall };
}
