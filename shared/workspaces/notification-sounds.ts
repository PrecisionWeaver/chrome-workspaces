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

/** The alert tones macOS ships for calls and messages, by the folder each is in. Its classic Glass is left out, as a system sound has that name. */
export const TONE_FOLDERS = {
  Modern: ['Aurora', 'Bamboo', 'Chord', 'Circles', 'Complete', 'Hello', 'Input', 'Keys', 'Note', 'Popcorn', 'Pulse', 'Synth'],
  Classic: [
    'Alert',
    'Anticipate',
    'Bell',
    'Bloom',
    'Calypso',
    'Chime',
    'Choo Choo',
    'Descent',
    'Ding',
    'Electronic',
    'Fanfare',
    'Horn',
    'Ladder',
    'Minuet',
    'News Flash',
    'Noir',
    'Sherwood Forest',
    'Spell',
    'Suspense',
    'Swish',
    'Swoosh',
    'Telegraph',
    'Tiptoes',
    'Tri-Tone',
    'Tweet',
    'Typewriters',
    'Update',
  ],
} as const;

export const ALERT_TONES = [...TONE_FOLDERS.Modern, ...TONE_FOLDERS.Classic] as const;

/** The largest sound file that can be added. */
export const MAX_SOUND_BYTES = 5 * 1024 * 1024;

/** The kinds of sound file `afplay` plays. */
export const SOUND_EXTENSIONS = ['aac', 'aif', 'aiff', 'caf', 'm4a', 'm4r', 'mp3', 'wav'] as const;

const CUSTOM = 'custom:';

export type SystemSound = (typeof SYSTEM_SOUNDS)[number];
export type AlertTone = (typeof ALERT_TONES)[number];
/** A sound the user added, by its file name in the helper's sounds folder. */
export type CustomSound = `custom:${string}`;
/** A sound the helper plays. */
export type PlayableSound = SystemSound | AlertTone | CustomSound;
/** `default` leaves the sound to macOS and `none` is silent; the rest the helper plays, since Chrome cannot choose a notification's sound. */
export type NotificationSound = 'default' | 'none' | PlayableSound;
/** What a kind of notification sounds like: the default, nothing, or one of a list picked at random each time. The list is never empty. */
export type SoundChoice = 'default' | 'none' | readonly PlayableSound[];

export const isSystemSound = (value: unknown): value is SystemSound => (SYSTEM_SOUNDS as readonly unknown[]).includes(value);

export const isAlertTone = (value: unknown): value is AlertTone => (ALERT_TONES as readonly unknown[]).includes(value);

/** Whether `name` is safe as a file in the sounds folder: a visible file of a kind that plays, never a path. */
export function isSoundFile(name: string): boolean {
  const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return name.length <= 120 && !/^\.|[/\\]|\p{Cc}/u.test(name) && name.includes('.') && (SOUND_EXTENSIONS as readonly string[]).includes(extension);
}

export const customSound = (file: string): CustomSound => `${CUSTOM}${file}`;

export const customFile = (sound: CustomSound): string => sound.slice(CUSTOM.length);

export const isCustomSound = (value: unknown): value is CustomSound =>
  typeof value === 'string' && value.startsWith(CUSTOM) && isSoundFile(value.slice(CUSTOM.length));

export const isPlayableSound = (value: unknown): value is PlayableSound => isSystemSound(value) || isAlertTone(value) || isCustomSound(value);

/** A stored choice with anything that cannot be played left out; with nothing left it is the default. A single sound, as once stored, is a list of one. */
export function soundChoice(value: unknown): SoundChoice {
  if (value === 'none') return 'none';
  const sounds = [...new Set([value].flat())].filter(isPlayableSound);
  return sounds.length > 0 ? sounds : 'default';
}

/** The sound to play this time: any of the list but the last one played, so a list of two or more never repeats itself. */
export function pickSound(choice: SoundChoice, last: PlayableSound | null, random: () => number = Math.random): NotificationSound {
  if (typeof choice === 'string') return choice;
  const fresh = choice.filter((sound) => sound !== last);
  const from = fresh.length > 0 ? fresh : choice;
  return from[Math.floor(random() * from.length)] ?? 'default';
}

/** What a sound is called in a menu: a custom one goes by its file name, without the extension. */
export const soundLabel = (sound: PlayableSound): string => (isCustomSound(sound) ? customFile(sound).replace(/\.[^.]+$/, '') : sound);
