/** The shortcut that moves the keyboard into the panel; `manifest.json` names it and the user binds it at chrome://extensions/shortcuts. */
export const FOCUS_COMMAND = 'focus-panel';

/**
 * Takes the keyboard when the shortcut is pressed in this panel's window, so the panel's own shortcuts work
 * without a click. Every open panel hears the command, so only the one in the focused window answers.
 */
export function onFocusCommand(windowId: () => number | undefined, focus: () => void): void {
  chrome.commands.onCommand.addListener((command) => {
    if (command !== FOCUS_COMMAND) return;
    void chrome.windows.getLastFocused().then((win) => {
      if (win.id === undefined || win.id !== windowId()) return;
      window.focus();
      focus();
    });
  });
}
