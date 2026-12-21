import { execFile } from 'node:child_process';
import { errorMessage } from '../../../shared/protocol/errors';
import type { SystemSound } from '../../../shared/workspaces/notification-sounds';

type Run = (command: string, args: string[], done: (error: Error | null) => void) => void;

const run: Run = (command, args, done) => void execFile(command, args, { timeout: 10_000 }, (error) => done(error));

/** Plays a macOS system sound at the system volume. A failure is only logged: the notification it goes with still shows. */
export function playSystemSound(sound: SystemSound, runCommand: Run = run): void {
  runCommand('/usr/bin/afplay', [`/System/Library/Sounds/${sound}.aiff`], (error) => {
    if (error) console.error(`could not play ${sound}: ${errorMessage(error)}`);
  });
}
