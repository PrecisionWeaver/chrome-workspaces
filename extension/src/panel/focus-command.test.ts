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
    onFocusCommand(() => windowId, focus);
    fake.events.commands.onCommand.emit('next-workspace');
    await flush();
    expect(focus).not.toHaveBeenCalled();
  });
});
