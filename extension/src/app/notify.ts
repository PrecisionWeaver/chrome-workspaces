import type { ControlToHelper } from '../../../shared/protocol/protocol';
import { isPlayableSound, type NotificationSound } from '../../../shared/workspaces/notification-sounds';

export interface Notice {
  title: string;
  message: string;
  sound: NotificationSound;
}

/**
 * Shows a desktop notification with its sound. Chrome can only silence one, not choose its sound, so a chosen sound
 * is played by the helper beside a silent notification; with no helper to play it, the notification keeps macOS's own.
 */
export function showNotification(id: string, { title, message, sound }: Notice, send: (message: ControlToHelper) => boolean): void {
  const played = isPlayableSound(sound) && send({ type: 'playSound', sound });
  chrome.notifications.create(id, {
    type: 'basic',
    iconUrl: 'icons/icon-128.png',
    title,
    message,
    priority: 1,
    silent: played || sound === 'none',
  });
}
