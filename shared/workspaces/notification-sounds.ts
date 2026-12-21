/** The sounds macOS ships in /System/Library/Sounds. A fixed list, so a name can become a path without checking it any further. */
export const SYSTEM_SOUNDS = [
  'Basso',
  'Blow',
  'Bottle',
  'Frog',
  'Funk',
  'Glass',
  'Hero',
  'Morse',
  'Ping',
  'Pop',
  'Purr',
  'Sosumi',
  'Submarine',
  'Tink',
] as const;

export type SystemSound = (typeof SYSTEM_SOUNDS)[number];

/** `default` leaves the sound to macOS and `none` is silent; the rest the helper plays, since Chrome cannot choose a notification's sound. */
export const NOTIFICATION_SOUNDS = ['default', 'none', ...SYSTEM_SOUNDS] as const;

export type NotificationSound = (typeof NOTIFICATION_SOUNDS)[number];

export const isSystemSound = (value: unknown): value is SystemSound => (SYSTEM_SOUNDS as readonly unknown[]).includes(value);

export const isNotificationSound = (value: unknown): value is NotificationSound => (NOTIFICATION_SOUNDS as readonly unknown[]).includes(value);
