import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_SOUND_BYTES } from '../../../shared/workspaces/notification-sounds';
import { createSounds } from './sound';

const TONES = '/System/Library/PrivateFrameworks/ToneLibrary.framework/Versions/A/Resources/AlertTones';
type Done = (error: Error | null) => void;

let root: string;
let dir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cw-sounds-'));
  dir = join(root, 'sounds');
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

const base64 = (text: string) => Buffer.from(text).toString('base64');

/** Sounds whose commands are held rather than run; `exists` says yes to everything unless told otherwise. */
function player(exists: (path: string) => boolean = () => true) {
  const runs: { command: string; args: string[]; done: Done; kill: ReturnType<typeof vi.fn> }[] = [];
  const run = (command: string, args: string[], done: Done) => {
    const started = { command, args, done, kill: vi.fn() };
    runs.push(started);
    return started;
  };
  return { sounds: createSounds({ dir, run, exists }), runs };
}

/** Sounds where a file is audio unless it says otherwise. */
const keeper = () =>
  createSounds({
    dir,
    run: (_command, args, done) => {
      done(readFileSync(args.at(-1)!, 'utf8') === 'not audio' ? new Error('no') : null);
      return { kill: () => {} };
    },
  });

describe('playing a sound', () => {
  it('plays the file each kind is kept in, and no more than ten seconds of it', () => {
    const { sounds, runs } = player();
    for (const sound of ['Glass', 'Bamboo', 'Choo Choo', 'custom:My chime.mp3'] as const) sounds.play(sound);
    expect(runs.map(({ command, args }) => [command, ...args])).toEqual([
      ['/usr/bin/afplay', '-t', '10', '/System/Library/Sounds/Glass.aiff'],
      ['/usr/bin/afplay', '-t', '10', `${TONES}/Modern/Bamboo.m4r`],
      ['/usr/bin/afplay', '-t', '10', `${TONES}/Classic/Choo Choo.m4r`],
      ['/usr/bin/afplay', '-t', '10', join(dir, 'My chime.mp3')],
    ]);
  });

  it('plays Glass for a file that has gone, since the notification itself is silent', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { sounds, runs } = player(() => false);
    sounds.play('custom:gone.mp3');
    expect(runs[0]!.args.at(-1)).toBe('/System/Library/Sounds/Glass.aiff');
    expect(log).toHaveBeenCalledWith('could not find the sound custom:gone.mp3, so Glass is played instead');
  });

  it('stops the sound before it, and logs only one that failed by itself', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { sounds, runs } = player();
    sounds.play('Ping');
    sounds.play('Pop');
    expect(runs[0]!.kill).toHaveBeenCalled();
    runs[0]!.done(new Error('killed'));
    expect(log).not.toHaveBeenCalled();
    runs[1]!.done(new Error('no such file'));
    expect(log).toHaveBeenCalledWith('could not play Pop: no such file');
    sounds.play('Tink');
    expect(runs[1]!.kill).not.toHaveBeenCalled();
  });
});

describe("the user's own sounds", () => {
  it('lists the system sounds, the tones this Mac has, then what was added', async () => {
    const { sounds } = player((path) => path.endsWith('Bamboo.m4r'));
    expect(sounds.list().slice(-2)).toEqual(['Tink', 'Bamboo']);
    await keeper().add('b.mp3', base64('b'));
    await keeper().add('A.wav', base64('a'));
    writeFileSync(join(dir, 'notes.txt'), 'x');
    expect(sounds.list().slice(-3)).toEqual(['Bamboo', 'custom:A.wav', 'custom:b.mp3']);
  });

  it('keeps a sound under its file name, replacing one of that name, and removes it', async () => {
    const sounds = keeper();
    expect(await sounds.add('/Users/me/My chime.mp3', base64('one'))).toMatchObject({ ok: true, message: expect.stringContaining('Added My chime.mp3') });
    await sounds.add('My chime.mp3', base64('two'));
    expect(readdirSync(dir)).toEqual(['My chime.mp3']);
    expect(readFileSync(join(dir, 'My chime.mp3'), 'utf8')).toBe('two');
    expect(sounds.remove('custom:My chime.mp3')).toEqual({ ok: true, message: 'Removed My chime.mp3.' });
    expect(existsSync(join(dir, 'My chime.mp3'))).toBe(false);
  });

  it('refuses a file that is not a sound, one macOS cannot read, and one too large, leaving nothing behind', async () => {
    const sounds = keeper();
    expect(await sounds.add('run.sh', base64('x'))).toMatchObject({ ok: false, message: expect.stringContaining('not a sound file') });
    expect(existsSync(dir)).toBe(false);
    expect(await sounds.add('fake.mp3', base64('not audio'))).toEqual({ ok: false, message: 'macOS cannot play fake.mp3, so it was not added.' });
    expect(await sounds.add('big.wav', base64('x'.repeat(MAX_SOUND_BYTES + 1)))).toEqual({ ok: false, message: 'big.wav is over 5 MB.' });
    expect(readdirSync(dir)).toEqual([]);
  });
});
