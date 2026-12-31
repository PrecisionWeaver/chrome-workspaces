import type { WaitingOn, WorkspaceStatus } from '../protocol/workspace';
import { API_ERROR } from '../protocol/session-file';

/** The quick replies under the terminal: which can be sent when, and which to suggest from what was said before. Pure logic, no DOM or files. */

/** How many replies the row numbers, pins and suggestions together. */
export const MAX_REPLIES = 6;
export const MAX_SUGGESTIONS = 3;
export const MAX_PIN_LENGTH = 200;
export const DEFAULT_PINS: readonly string[] = ['yes', 'keep going'];

const MAX_SUGGESTION_LENGTH = 60;
/** A reply is suggested once it has followed a prompt this often, and this share of the time. */
const MIN_COUNT = 5;
const MIN_SHARE = 0.15;
/** These end or throw away something, so one click must not reach them unless they were pinned. */
const NEVER: ReadonlySet<string> = new Set(['/clear', '/compact', '/exit', '/quit', '/new', '/reset', 'exit', 'quit']);
/** Commands of claude's own that do work, and so have no file a directory's commands are read from. Its others open a menu or a report. */
const BUILT_IN: ReadonlySet<string> = new Set(['/code-review', '/security-review', '/simplify']);

/** What makes two spellings one reply: case, spacing, closing punctuation and a closing "please" do not count, nor do a command's arguments. */
export function replyKey(text: string): string {
  let key = text.trim().replace(/\s+/g, ' ').toLowerCase();
  if (key.startsWith('/')) return key.split(' ')[0];
  for (;;) {
    const next = key.replace(/[\s.!,]+$/, '').replace(/\s(pls|plz|please)$/, '');
    if (next === key) return key;
    key = next;
  }
}

function suggestable(text: string, key: string): boolean {
  if (text.length > MAX_SUGGESTION_LENGTH || /[\r\n]/.test(text) || /\[(pasted text|image)/i.test(text) || NEVER.has(key)) return false;
  return !key.startsWith('/') || !/\s/.test(text);
}

interface Following {
  total: number;
  next: Map<string, number>;
}

/** Counts which reply follows which within a session, and answers what usually follows the newest one. */
export class ReplyCounts {
  private readonly last = new Map<string, string>();
  private readonly following = new Map<string, Following>();
  private readonly spellings = new Map<string, Map<string, number>>();

  add(session: string, prompt: string): void {
    const text = prompt.trim();
    const key = replyKey(text);
    if (!key) return;
    const previous = this.last.get(session);
    this.last.set(session, key);
    const wanted = suggestable(text, key);
    if (wanted) {
      const spelled = this.spellings.get(key) ?? new Map<string, number>();
      spelled.set(text, (spelled.get(text) ?? 0) + 1);
      this.spellings.set(key, spelled);
    }
    if (previous === undefined) return;
    const after = this.following.get(previous) ?? { total: 0, next: new Map<string, number>() };
    after.total++;
    if (wanted) after.next.set(key, (after.next.get(key) ?? 0) + 1);
    this.following.set(previous, after);
  }

  /** What usually follows the session's newest prompt, most frequent first; empty when nothing clearly does. */
  after(session: string): string[] {
    const last = this.last.get(session);
    const after = last === undefined ? undefined : this.following.get(last);
    if (!after) return [];
    return [...after.next]
      .filter(([, count]) => count >= MIN_COUNT && count / after.total >= MIN_SHARE)
      .sort((a, b) => b[1] - a[1])
      .map(([key]) => this.spelling(key));
  }

  private spelling(key: string): string {
    return [...(this.spellings.get(key) ?? [])].sort((a, b) => b[1] - a[1])[0]?.[0] ?? key;
  }
}

/** Whether a suggestion can be typed where `commands` (names without the slash) are offered; a plugin's command answers to its bare name too. */
export function isOffered(text: string, commands: readonly string[]): boolean {
  if (!text.startsWith('/')) return true;
  const name = text.slice(1);
  return BUILT_IN.has(text) || commands.some((command) => command === name || command.endsWith(`:${name}`));
}

/** The suggestions there is room for beside the pins, without any that is pinned already. */
export function shownSuggestions(pins: readonly string[], suggestions: readonly string[]): string[] {
  const pinned = new Set(pins.map(replyKey));
  return suggestions.filter((text) => !pinned.has(replyKey(text))).slice(0, Math.max(0, Math.min(MAX_SUGGESTIONS, MAX_REPLIES - pins.length)));
}

/** `ready` for the next message, `working`, stopped on an `error`, `blocked` by a permission prompt or question, or `off` with no claude known to run. */
export type RepliesMode = 'ready' | 'working' | 'error' | 'blocked' | 'off';

/** Waits that a message answers. Any other, known or not, may be a dialog, where a typed "yes" could choose something. */
const MESSAGE_WAITS: ReadonlySet<string> = new Set(['idle_prompt', 'loop_gate', 'loop_paused']);

export function repliesMode(status: WorkspaceStatus | undefined, waiting: WaitingOn | null | undefined): RepliesMode {
  if (!status) return 'off';
  if (status === 'working') return 'working';
  if (status === 'idle') return 'ready';
  if (waiting?.type === API_ERROR) return 'error';
  return waiting && MESSAGE_WAITS.has(waiting.type) ? 'ready' : 'blocked';
}
