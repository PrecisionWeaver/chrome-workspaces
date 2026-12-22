import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { errorMessage } from '../../../shared/protocol/errors';
import {
  ALERT_TONES,
  type AlertTone,
  type CustomSound,
  customFile,
  customSound,
  isAlertTone,
  isCustomSound,
  isSoundFile,
  MAX_SOUND_BYTES,
  type PlayableSound,
  SYSTEM_SOUNDS,
  TONE_FOLDERS,
} from '../../../shared/workspaces/notification-sounds';

const SYSTEM_DIR = '/System/Library/Sounds';
const TONES_DIR = '/System/Library/PrivateFrameworks/ToneLibrary.framework/Versions/A/Resources/AlertTones';
/** A sound added by the user can be a whole song; a notification gets this much of it. */
const MAX_SECONDS = 10;

/** Starts a command and returns what stops it; `done` is called once it ends. */
type Run = (command: string, args: string[], done: (error: Error | null) => void) => { kill(): unknown };

const run: Run = (command, args, done) => execFile(command, args, { timeout: (MAX_SECONDS + 5) * 1000 }, (error) => done(error));

export interface SoundsOptions {
  /** Where the sounds the user added are kept. */
  dir: string;
  run?: Run;
  exists?: (path: string) => boolean;
}

export interface Sounds {
  /** Every sound this Mac can play: the system's, the alert tones it has, then the user's own. */
  list(): PlayableSound[];
  /** Plays a sound at the system volume, in place of one still playing. */
  play(sound: PlayableSound): void;
  /** Keeps a sound file, replacing one of the same name. */
  add(name: string, base64: string): Promise<{ ok: boolean; message: string }>;
  remove(sound: CustomSound): { ok: boolean; message: string };
}

const tonePath = (tone: AlertTone): string => join(TONES_DIR, (TONE_FOLDERS.Modern as readonly string[]).includes(tone) ? 'Modern' : 'Classic', `${tone}.m4r`);

export function createSounds({ dir, run: runCommand = run, exists = existsSync }: SoundsOptions): Sounds {
  let playing: { kill(): unknown } | null = null;

  const pathOf = (sound: PlayableSound): string => {
    if (isCustomSound(sound)) return join(dir, customFile(sound));
    return isAlertTone(sound) ? tonePath(sound) : join(SYSTEM_DIR, `${sound}.aiff`);
  };

  function ownFiles(): string[] {
    try {
      return readdirSync(dir)
        .filter(isSoundFile)
        .sort((a, b) => a.localeCompare(b));
    } catch {
      return []; // Nothing has been added yet.
    }
  }

  // The extension says nothing of what is inside, so macOS is asked whether it can read it.
  const isAudio = (path: string) => new Promise<boolean>((resolve) => void runCommand('/usr/bin/afinfo', [path], (error) => resolve(!error)));

  return {
    list: () => [...SYSTEM_SOUNDS, ...ALERT_TONES.filter((tone) => exists(tonePath(tone))), ...ownFiles().map(customSound)],

    play(sound) {
      let path = pathOf(sound);
      // The notification it goes with is silent, so a file that has gone must not leave nothing to hear.
      if (!exists(path)) {
        console.error(`could not find the sound ${sound}, so Glass is played instead`);
        path = pathOf('Glass');
      }
      const last = playing;
      playing = null;
      last?.kill();
      const started = runCommand('/usr/bin/afplay', ['-t', String(MAX_SECONDS), path], (error) => {
        // One stopped for the next sound ends in an error too.
        if (error && playing === started) console.error(`could not play ${sound}: ${errorMessage(error)}`);
        if (playing === started) playing = null;
      });
      playing = started;
    },

    async add(name, base64) {
      const file = basename(name.replace(/\\/g, '/')).trim();
      if (!isSoundFile(file)) return { ok: false, message: 'That is not a sound file macOS can play. Use AIFF, WAV, MP3, M4A, M4R, AAC or CAF.' };
      const bytes = Buffer.from(base64, 'base64');
      if (bytes.length > MAX_SOUND_BYTES) return { ok: false, message: `${file} is over ${MAX_SOUND_BYTES / (1024 * 1024)} MB.` };
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      // Hidden until it is known to play, so it is never offered before then.
      const checked = join(dir, `.${randomBytes(4).toString('hex')}${extname(file)}`);
      try {
        writeFileSync(checked, bytes, { mode: 0o600 });
        if (!(await isAudio(checked))) return { ok: false, message: `macOS cannot play ${file}, so it was not added.` };
        renameSync(checked, join(dir, file));
      } finally {
        rmSync(checked, { force: true });
      }
      return { ok: true, message: `Added ${file}. Pick it for a notification under Settings → Notifications.` };
    },

    remove(sound) {
      rmSync(join(dir, customFile(sound)), { force: true });
      return { ok: true, message: `Removed ${customFile(sound)}.` };
    },
  };
}
