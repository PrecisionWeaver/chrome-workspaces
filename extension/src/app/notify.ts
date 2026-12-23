import type { ControlToHelper } from '../../../shared/protocol/protocol';
import { isPlayableSound, type PlayableSound, pickSound, type SoundChoice } from '../../../shared/workspaces/notification-sounds';

export interface Notice {
  title: string;
  message: string;
  /** One of a list is picked at random. */
  sound: SoundChoice;
  /** Everything is muted, so it is shown without a sound. */
  muted: boolean;
}

/** The last sound this page or worker picked, so the next one differs. */
let last: PlayableSound | null = null;

/**
 * Shows a desktop notification with its sound. Chrome can only silence one, not choose its sound, so a chosen sound
 * is played by the helper beside a silent notification; with no helper to play it, the notification keeps macOS's own.
 */
export function showNotification(id: string, { title, message, sound: choice, muted }: Notice, send: (message: ControlToHelper) => boolean): void {
  const sound = muted ? 'none' : pickSound(choice, last);
  if (isPlayableSound(sound)) last = sound;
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
