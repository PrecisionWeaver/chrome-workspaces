import type { Spoken } from './timeline';

/** A line of text around a match, and where the match sits in it (`start` to `end`, as for `slice`). */
export interface Snippet {
  text: string;
  start: number;
  end: number;
}

const SNIPPET_WIDTH = 120;
/** How much of the width goes before the match, so it reads in context; capped, since a narrow panel shows only the front of the line. */
const LEAD = 0.3;
const MAX_LEAD = 24;

/**
 * `text` flattened to one line and cut to about `width` characters around the first case-insensitive match of
 * `query`, with an ellipsis where it was cut. With no match it is the front of the text.
 */
export function snippetAround(text: string, query: string, width = SNIPPET_WIDTH): Snippet {
  const flat = text.replace(/\s+/g, ' ').trim();
  const needle = query.replace(/\s+/g, ' ').trim().toLowerCase();
  const at = needle ? flat.toLowerCase().indexOf(needle) : -1;
  const length = at === -1 ? 0 : needle.length;
  const index = Math.max(at, 0);
  let from = Math.max(0, index - Math.min(MAX_LEAD, Math.floor((width - length) * LEAD)));
  const to = Math.min(flat.length, from + width);
  from = Math.max(0, Math.min(from, to - width));
  const head = from > 0 ? '…' : '';
  const tail = to < flat.length ? '…' : '';
  const start = index - from + head.length;
  return { text: `${head}${flat.slice(from, to)}${tail}`, start, end: start + length };
}

/** The messages whose text contains `query` (ignoring case), newest first, at most `limit` of them. */
export function matchMessages(messages: readonly Spoken[], query: string, limit: number): Spoken[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const found: Spoken[] = [];
  for (let i = messages.length - 1; i >= 0 && found.length < limit; i--) {
    if (messages[i].text.toLowerCase().includes(needle)) found.push(messages[i]);
  }
  return found;
}
