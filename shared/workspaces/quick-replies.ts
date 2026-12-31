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
const MIN_SHARE = 0.1;
/** A reply is a habit, suggested when claude names what it asks for, once it is this many and this share of all prompts. Rarer ones were nearly always wrong. */
const HABIT_COUNT = 25;
const HABIT_SHARE = 0.01;
/** How much of the end of claude's last paragraph is read for it. */
const CLOSING_LENGTH = 500;
/** Words that say nothing of what a reply is about. */
const FILLER: ReadonlySet<string> = new Set(
  'a an the it its this that them to do did done is are was be so ok okay yes yeah no and or for of on in up now go going keep try again can could you we i me my all let lets what how good looks sure thanks'.split(
    ' ',
  ),
);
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
  // Pasted or sent twice over by accident.
  if (/^(.{3,}?)\s*\1$/.test(key)) return false;
  return !key.startsWith('/') || !/\s/.test(text);
}

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[a-z]+/g) ?? [];

interface Following {
  total: number;
  next: Map<string, number>;
}

/** Counts which reply follows which within a session, and answers what usually follows the newest one. */
export class ReplyCounts {
  private readonly last = new Map<string, string>();
  private readonly following = new Map<string, Following>();
  private readonly spellings = new Map<string, Map<string, number>>();
  /** How often each reply that can be suggested was said, and how many prompts there were in all. */
  private readonly said = new Map<string, number>();
  private total = 0;

  add(session: string, prompt: string): void {
    const text = prompt.trim();
    const key = replyKey(text);
    if (!key) return;
    const previous = this.last.get(session);
    this.last.set(session, key);
    const wanted = suggestable(text, key);
    this.total++;
    if (wanted) {
      this.said.set(key, (this.said.get(key) ?? 0) + 1);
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

  /**
   * What usually follows the session's newest prompt, most frequent first, then the habits that `closing`, claude's answer
   * to it, names. Empty when nothing clearly does.
   */
  after(session: string, closing = ''): string[] {
    const last = this.last.get(session);
    if (last === undefined) return [];
    const after = this.following.get(last);
    const usual = after ? [...after.next].filter(([, count]) => count >= MIN_COUNT && count / after.total >= MIN_SHARE) : [];
    const often = (a: [string, number], b: [string, number]): number => b[1] - a[1];
    const keys = [...usual.sort(often), ...this.named(closing, last).sort(often)].map(([key]) => key);
    return [...new Set(keys)].map((key) => this.spelling(key));
  }

  /** The habits whose every telling word is in the last paragraph, but for the one only just said. */
  private named(closing: string, last: string): [string, number][] {
    const words = new Set(
      wordsOf(
        (
          closing
            .trim()
            .split(/\n\s*\n/)
            .at(-1) ?? ''
        ).slice(-CLOSING_LENGTH),
      ),
    );
    return [...this.said].filter(([key, count]) => {
      if (key === last || key.startsWith('/') || count < HABIT_COUNT || count / this.total < HABIT_SHARE) return false;
      const telling = wordsOf(key).filter((word) => !FILLER.has(word));
      return telling.length > 0 && telling.every((word) => words.has(word));
    });
  }

  /** The commonest reply that `said` takes, in its commonest spelling, once it has been said often enough to be the person's own way of putting it. */
  wording(said: RegExp): string | null {
    const own = [...this.said].filter(([key, count]) => count >= MIN_COUNT && said.test(key)).sort((a, b) => b[1] - a[1])[0];
    return own ? this.spelling(own[0]) : null;
  }

  /** The session's newest prompt, by `replyKey`. */
  newest(session: string): string | null {
    return this.last.get(session) ?? null;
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
