import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { errorMessage } from '../../../shared/protocol/errors';
import type { LoopEntry } from '../../../shared/workspaces/loop-draft';
import { type Loop, MAX_LOOPS, parseLoops } from '../../../shared/workspaces/loops';
import { permissionSafe, SEEN_KEY, watcherPermissions } from '../../../shared/workspaces/teams-watcher';
import type { TriggerOutcome } from './scheduler';

export interface EditResult {
  ok: boolean;
  message: string;
}

/** The loops file as the Loops view edits it: what the helper reads from it, and what it holds as written. */
export interface LoopsFileState {
  loops: Loop[];
  /** A hash of the file's text, or `none` when there is no file. */
  version: string;
  /** Entries the helper leaves out because it cannot read them. */
  skipped: number;
}

/** What a start from the Loops view came to, in a sentence. */
export function describeTrigger(name: string, outcome: TriggerOutcome): EditResult {
  switch (outcome.outcome) {
    case 'started':
      return { ok: true, message: `Started "${name}" in ${outcome.created ? 'a new workspace, ' : ''}${outcome.workspace.name}.` };
    case 'queued':
      return { ok: true, message: `"${name}" waits for a free slot (${outcome.position} in line).` };
    case 'skipped':
      return { ok: false, message: `Not started: ${outcome.reason}` };
  }
}

const hash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);

/** The file's entries as written, unread ones included, with its version; throws when it is not a JSON list. */
function readRaw(file: string): { entries: unknown[]; version: string } {
  if (!existsSync(file)) return { entries: [], version: 'none' };
  const text = readFileSync(file, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`cannot read ${file}: ${errorMessage(error)}`);
  }
  if (!Array.isArray(parsed)) throw new Error(`${file} must hold a list of loops`);
  return { entries: parsed, version: hash(text) };
}

export function readLoopsState(file: string): LoopsFileState {
  const { entries, version } = readRaw(file);
  const loops = parseLoops(entries);
  return { loops, version, skipped: entries.length - loops.length };
}

const entryName = (entry: unknown): string | null => {
  const name = typeof entry === 'object' && entry !== null ? (entry as { name?: unknown }).name : undefined;
  return typeof name === 'string' ? name.trim().toLowerCase() : null;
};

function writeAtomic(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, file);
}

/**
 * Adds, replaces or removes one loop in the file. `previous` names the loop being changed (null to add one), and
 * `entry` is what it becomes (null to remove it). Every other entry, unreadable ones included, stays as written.
 * Refused when the file changed since `version` was read, so an edit made by hand in the meantime is not lost.
 */
export function saveLoopEntry(file: string, previous: string | null, entry: LoopEntry | null, version: string): EditResult {
  let raw: { entries: unknown[]; version: string };
  try {
    raw = readRaw(file);
  } catch (error) {
    return { ok: false, message: `${errorMessage(error)}. Fix it by hand first.` };
  }
  if (raw.version !== version)
    return {
      ok: false,
      message: 'The loops file changed since this was opened, so nothing was saved. Save again to make your change to the file as it is now.',
    };
  const entries = [...raw.entries];
  const index = previous === null ? -1 : entries.findIndex((other) => entryName(other) === previous.trim().toLowerCase());
  if (previous !== null && index < 0) return { ok: false, message: `"${previous}" is no longer in the loops file.` };
  if (entry === null) {
    entries.splice(index, 1);
  } else {
    const [loop] = parseLoops([entry]);
    if (!loop) return { ok: false, message: 'The helper could not read that loop.' };
    if (entries.some((other, at) => at !== index && entryName(other) === loop.name.toLowerCase()))
      return { ok: false, message: `Another loop is already called "${loop.name}".` };
    if (index < 0 && parseLoops(entries).length >= MAX_LOOPS) return { ok: false, message: `The loops file holds at most ${MAX_LOOPS} loops.` };
    if (index < 0) entries.push(entry);
    else entries[index] = entry;
  }
  try {
    writeAtomic(file, `${JSON.stringify(entries, null, 2)}\n`);
  } catch (error) {
    return { ok: false, message: `Could not save ${file}: ${errorMessage(error)}` };
  }
  if (entry === null) return { ok: true, message: `Deleted "${previous}".` };
  return { ok: true, message: `Saved "${entry.name}".` };
}

/**
 * Moves the loop called `name` to just before the one called `before`, or to the end when `before` is null, so the
 * list reads in the order chosen. Every other entry, unreadable ones included, keeps its place relative to the rest.
 * Refused when the file changed since `version` was read, as a save is.
 */
export function moveLoopEntry(file: string, name: string, before: string | null, version: string): EditResult {
  let raw: { entries: unknown[]; version: string };
  try {
    raw = readRaw(file);
  } catch (error) {
    return { ok: false, message: `${errorMessage(error)}. Fix it by hand first.` };
  }
  if (raw.version !== version)
    return {
      ok: false,
      message: 'The loops file changed since this was opened, so nothing was moved. Try again to move it in the file as it is now.',
    };
  const find = (wanted: string) => raw.entries.findIndex((entry) => entryName(entry) === wanted.trim().toLowerCase());
  const from = find(name);
  if (from < 0) return { ok: false, message: `"${name}" is no longer in the loops file.` };
  if (before !== null && find(before) < 0) return { ok: false, message: `"${before}" is no longer in the loops file.` };
  const entries = [...raw.entries];
  const [moving] = entries.splice(from, 1);
  const to = before === null ? entries.length : entries.findIndex((entry) => entryName(entry) === before.trim().toLowerCase());
  entries.splice(to, 0, moving);
  try {
    writeAtomic(file, `${JSON.stringify(entries, null, 2)}\n`);
  } catch (error) {
    return { ok: false, message: `Could not save ${file}: ${errorMessage(error)}` };
  }
  return { ok: true, message: `Moved "${(moving as { name: string }).name}".` };
}

/**
 * Adds a watcher's permissions to `.claude/settings.json` in its folder, so it searches Teams, marks posts handled and
 * starts the loops its rules name without asking, and nothing else. What the file already holds stays.
 */
export function writeWatcherSettings(
  dir: string,
  key: string,
  loops: readonly string[],
  known: readonly string[],
  prLoops: readonly string[] = [],
): EditResult {
  if (!SEEN_KEY.test(key)) return { ok: false, message: 'That watcher key cannot be used.' };
  const unknown = [...loops, ...prLoops].filter((loop) => !known.includes(loop) || !permissionSafe(loop));
  if (unknown.length) return { ok: false, message: `Not a loop a watcher can start: ${unknown.join(', ')}.` };
  if (existsSync(dir) && !statSync(dir).isDirectory()) return { ok: false, message: `${dir} is a file, not a folder.` };
  const file = join(dir, '.claude', 'settings.json');
  let settings: Record<string, unknown> = {};
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('it is not a JSON object');
      settings = parsed as Record<string, unknown>;
    } catch (error) {
      return { ok: false, message: `Could not read ${file}: ${errorMessage(error)}. Fix it by hand first.` };
    }
  }
  const permissions = typeof settings.permissions === 'object' && settings.permissions !== null ? (settings.permissions as Record<string, unknown>) : {};
  const allow = Array.isArray(permissions.allow) ? permissions.allow.filter((rule): rule is string => typeof rule === 'string') : [];
  const added = watcherPermissions(key, loops, prLoops).filter((rule) => !allow.includes(rule));
  if (added.length === 0) return { ok: true, message: `${file} already allows what the watcher needs.` };
  try {
    writeAtomic(file, `${JSON.stringify({ ...settings, permissions: { ...permissions, allow: [...allow, ...added] } }, null, 2)}\n`);
  } catch (error) {
    return { ok: false, message: `Could not save ${file}: ${errorMessage(error)}` };
  }
  return { ok: true, message: `Allowed in ${file}: ${added.join(', ')}.` };
}
