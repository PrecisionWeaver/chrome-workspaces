import { existsSync, readFileSync } from 'node:fs';
import { type Loop, parseLoops } from '../../../shared/workspaces/loops';
import { errorMessage } from '../../../shared/protocol/errors';

/**
 * The loops kept in a JSON file: a list of `{ "name", "steps" }`, each step a prompt or `{ "prompt", "gate" }`.
 * Read on every request so edits show up without a restart. No file means no loops; one that cannot be read is an error.
 */
export function readLoopsFile(file: string): Loop[] {
  if (!existsSync(file)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`cannot read ${file}: ${errorMessage(error)}`);
  }
  if (!Array.isArray(parsed)) throw new Error(`${file} must hold a list of loops`);
  return parseLoops(parsed);
}
