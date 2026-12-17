/** The shortcut that moves the keyboard into the panel; `manifest.json` names it and the user binds it at chrome://extensions/shortcuts. */
export const FOCUS_COMMAND = 'focus-panel';

/** The shortcuts that switch workspace; after one, typing should go to the workspace switched to, not the page. */
const SWITCH_COMMANDS = new Set(['next-workspace', 'prev-workspace']);

// A switch to a workspace in another window brings that window forward a moment after the shortcut.
const SWITCH_FOCUS_MS = 1500;

/**
 * Takes the keyboard when the focus shortcut, or a switch shortcut, is pressed in this panel's window, so the panel's
 * own shortcuts and the terminal work without a click. Every open panel hears the command, so only the one in the
 * focused window answers; after a switch, the panel of a window the switch brings forward answers too.
 */
export function onFocusCommand(windowId: () => number | undefined, focus: () => void): void {
  let switchedAt = Number.NEGATIVE_INFINITY;
  const take = (): void => {
    window.focus();
    focus();
  };
  chrome.commands.onCommand.addListener((command) => {
    const switched = SWITCH_COMMANDS.has(command);
    if (command !== FOCUS_COMMAND && !switched) return;
    if (switched) switchedAt = Date.now();
    void chrome.windows.getLastFocused().then((win) => {
      if (win.id !== undefined && win.id === windowId()) take();
    });
  });
  chrome.windows.onFocusChanged.addListener((id) => {
    if (id === windowId() && Date.now() - switchedAt < SWITCH_FOCUS_MS) take();
  });
}
