import { existsSync, readFileSync, renameSync } from 'node:fs';
import { errorMessage } from '../../../shared/protocol/errors';
import { saveFile } from '../platform/save-file';

type Log = (line: string) => void;

/** What `read` makes of a JSON file, or `empty` when there is none or it cannot be read, which is logged. */
export function loadJson<T>(file: string, empty: T, read: (raw: unknown) => T, log: Log): T {
  if (!existsSync(file)) return empty;
  try {
    return read(JSON.parse(readFileSync(file, 'utf8')));
  } catch (error) {
    log(`could not read ${file}: ${errorMessage(error)}`);
    return empty;
  }
}

/** Saves state that is only a restart's loss, so a failure is logged and the work it records goes on. */
export function trySaveJson(file: string, text: string, log: Log): void {
  try {
    saveFile(file, text);
  } catch (error) {
    log(`could not save ${file}: ${errorMessage(error)}`);
  }
}

/** Moves a damaged file aside, in case it can be mended, so the next save does not overwrite it. */
export function setDamagedAside(file: string, what: string, error: unknown): void {
  console.error(`${what}: ${file} is damaged (${errorMessage(error)}); starting again, the old file is kept as ${file}.damaged`);
  try {
    renameSync(file, `${file}.damaged`);
  } catch {
    // Nothing more to do: the next save replaces it.
  }
}
