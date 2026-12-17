// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installChrome } from '../../testing/chrome-mock';
import { onFocusCommand } from './focus-command';

let fake: ReturnType<typeof installChrome>;
beforeEach(() => {
  fake = installChrome();
});
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('onFocusCommand', () => {
  it('takes the keyboard when the shortcut is pressed in its own window', async () => {
    const { windowId } = fake.addWindow();
    const focus = vi.fn();
    const windowFocus = vi.spyOn(window, 'focus').mockImplementation(() => {});
    onFocusCommand(() => windowId, focus);
    fake.events.commands.onCommand.emit('focus-panel');
    await flush();
    expect(windowFocus).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('leaves it alone for another command, another window, or before it knows its window', async () => {
    const { windowId } = fake.addWindow();
    const focus = vi.fn();
    onFocusCommand(() => windowId + 1, focus);
    onFocusCommand(() => undefined, focus);
    fake.events.commands.onCommand.emit('focus-panel');
    fake.events.commands.onCommand.emit('next-workspace');
    onFocusCommand(() => windowId, focus);
    fake.events.commands.onCommand.emit('_execute_action');
    await flush();
    expect(focus).not.toHaveBeenCalled();
  });

  it('takes the keyboard after a switch shortcut in its own window, so typing goes to the workspace switched to', async () => {
    const { windowId } = fake.addWindow();
    const focus = vi.fn();
    const windowFocus = vi.spyOn(window, 'focus').mockImplementation(() => {});
    onFocusCommand(() => windowId, focus);
    fake.events.commands.onCommand.emit('next-workspace');
    await flush();
    fake.events.commands.onCommand.emit('prev-workspace');
    await flush();
    expect(windowFocus).toHaveBeenCalledTimes(2);
    expect(focus).toHaveBeenCalledTimes(2);
  });

  it('takes it in the window a switch moves to, when the workspace is in another window', async () => {
    const first = fake.addWindow().windowId;
    const second = fake.addWindow().windowId;
    const focus = vi.fn();
    vi.spyOn(window, 'focus').mockImplementation(() => {});
    // This panel is in the second window; the shortcut was pressed in the first, and the switch then brings the second forward.
    onFocusCommand(() => second, focus);
    fake.events.commands.onCommand.emit('next-workspace');
    await flush();
    expect(focus).not.toHaveBeenCalled();
    fake.events.windows.onFocusChanged.emit(second);
    expect(focus).toHaveBeenCalledTimes(1);
    // Focus coming back later, with no switch just before, is the person's own doing.
    vi.useFakeTimers();
    try {
      fake.events.commands.onCommand.emit('next-workspace');
      vi.advanceTimersByTime(5000);
      fake.events.windows.onFocusChanged.emit(second);
      expect(focus).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
    expect(first).not.toBe(second);
  });
});
