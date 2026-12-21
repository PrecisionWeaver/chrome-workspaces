import { chmodSync, mkdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Writes beside `target` and renames over it, so a crash or a full disk leaves the old file whole. */
function replace(target: string, text: string, mode: number): void {
  // Named for the process, so two helpers never write the same one.
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text, { mode });
    // The mode above is cut down by the umask, and ignored for a file left by an earlier crash.
    chmodSync(tmp, mode);
    renameSync(tmp, target);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

/** Saves a file of the helper's own: only the user can read it, and its folder is made if need be. */
export function saveFile(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  replace(file, text, 0o600);
}

/**
 * Saves a file the user keeps, such as the config or the loops file: its permissions stay as they are, and one that is
 * a link (into a dotfiles repository, say) is written where it points rather than replaced. A new one is private.
 */
export function saveUserFile(file: string, text: string): void {
  let target = file;
  let mode = 0o600;
  try {
    target = realpathSync(file);
    mode = statSync(target).mode & 0o777;
  } catch {
    // There is no file yet.
    mkdirSync(dirname(file), { recursive: true });
  }
  replace(target, text, mode);
}
