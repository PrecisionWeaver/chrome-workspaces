import { SEEN_KEY } from '../../../shared/workspaces/teams-watcher';
import { loadJson, trySaveJson } from './json-file';

export { SEEN_KEY };

export const MAX_SEEN_IDS = 100;
export const MAX_SEEN_ID = 300;
// Enough for a busy channel's worth of checks; the oldest go first.
const KEPT_PER_KEY = 2000;

/**
 * Ids a watcher has already handled, by key, so it can look back over a window that overlaps its last check (to
 * catch what a search indexed late) without acting on the same thing twice.
 */
export class SeenStore {
  private readonly seen: Record<string, string[]>;

  constructor(
    private readonly file: string,
    private readonly log: (line: string) => void = () => {},
  ) {
    this.seen = this.load();
  }

  /** Whether anything has been marked under `key` yet, even nothing: a loop trigger's first look starts its key. */
  has(key: string): boolean {
    return Object.hasOwn(this.seen, key);
  }

  /** The ids not seen before under `key`, in the order given, now remembered. A key marked with none is still kept. */
  mark(key: string, ids: readonly string[]): string[] {
    const known = new Set(this.seen[key] ?? []);
    const fresh = [...new Set(ids)].filter((id) => !known.has(id));
    if (fresh.length || !this.has(key)) {
      this.seen[key] = [...(this.seen[key] ?? []), ...fresh].slice(-KEPT_PER_KEY);
      this.save();
    }
    return fresh;
  }

  /** Forgets every id under `key`, so its watcher acts on those posts again; false when it had none. */
  forget(key: string): boolean {
    if (!this.seen[key]) return false;
    delete this.seen[key];
    this.save();
    return true;
  }

  private load(): Record<string, string[]> {
    const kept = (raw: unknown): Record<string, string[]> =>
      Object.fromEntries(
        Object.entries(raw ?? {}).flatMap(([key, ids]) =>
          SEEN_KEY.test(key) && Array.isArray(ids) ? [[key, ids.filter((id): id is string => typeof id === 'string')]] : [],
        ),
      );
    return loadJson(this.file, {}, kept, this.log);
  }

  private save(): void {
    trySaveJson(this.file, JSON.stringify(this.seen), this.log);
  }
}
