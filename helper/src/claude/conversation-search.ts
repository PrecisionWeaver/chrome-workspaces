import type { Stats } from 'node:fs';
import { stat } from 'node:fs/promises';
import { MIN_CONVERSATION_QUERY } from '../../../shared/protocol/protocol';
import type { ConversationHit, HistoryEntry, Workspace } from '../../../shared/protocol/workspace';
import { matchMessages, snippetAround } from '../../../shared/sessions/conversation-search';
import { spokenFromLine, type Spoken } from '../../../shared/sessions/timeline';
import { sessionTranscript, workspaceTranscripts } from './session-status';
import { tailLinesAsync } from './tail';

/** A workspace, live or archived, and the transcripts of its conversations, newest first. */
export interface ConversationSource {
  workspaceId: string | null;
  historyId: string | null;
  name: string;
  transcripts: string[];
}

export interface SearchLimits {
  /** How much of the end of each transcript is read; tool output fills most of a transcript, so this holds a lot of conversation. */
  tailBytes: number;
  /** How many transcripts one query reads, the most recently written first. */
  maxFiles: number;
  /** How many hits one query returns. */
  maxHits: number;
}

const LIMITS: SearchLimits = { tailBytes: 1024 * 1024, maxFiles: 150, maxHits: 15 };

/** What you typed and what claude said in a transcript, oldest first; only its last `bytes` are read. */
export async function readSpoken(path: string, bytes = LIMITS.tailBytes): Promise<Spoken[]> {
  return ((await tailLinesAsync(path, bytes)) ?? []).flatMap(spokenFromLine);
}

/** `compute`'s value, worked out again only once `ttlMs` has passed since the last time. */
export function cachedFor<T>(compute: () => T, ttlMs: number, now: () => number = Date.now): () => T {
  let kept: { value: T; at: number } | null = null;
  return () => {
    if (!kept || now() - kept.at >= ttlMs) kept = { value: compute(), at: now() };
    return kept.value;
  };
}

const stampOf = (info: Stats): string => `${info.size}:${info.mtimeMs}:${info.ino}`;

/**
 * Searches what was said in workspaces' conversations. Files are stat'ed and read without blocking, so the helper's
 * terminals keep running through a first search that reads them all; what each transcript says is parsed once and kept
 * until the file changes, so typing in the palette re-reads only the transcript a running claude is writing to. A
 * search that a newer one has replaced stops where it is, since the palette would drop its answer.
 */
export class ConversationSearch {
  private readonly limits: SearchLimits;
  private readonly parsed = new Map<string, { stamp: string; messages: Spoken[] }>();
  private generation = 0;

  constructor(
    limits: Partial<SearchLimits> = {},
    private readonly read: (path: string, bytes: number) => Promise<Spoken[]> = readSpoken,
  ) {
    this.limits = { ...LIMITS, ...limits };
  }

  /** The newest messages that contain `query` (ignoring case), across every source; a transcript listed twice counts for the first source. */
  async search(query: string, sources: readonly ConversationSource[]): Promise<ConversationHit[]> {
    const generation = ++this.generation;
    const needle = query.trim();
    if (needle.length < MIN_CONVERSATION_QUERY) return [];
    const { maxFiles, maxHits } = this.limits;
    const owners = new Map<string, ConversationSource>();
    for (const source of sources) for (const path of source.transcripts) if (!owners.has(path)) owners.set(path, source);
    const stats = await Promise.all(
      [...owners.keys()].map((path) =>
        stat(path).then(
          (info) => ({ path, info }),
          () => null,
        ),
      ),
    );
    const files = stats
      .filter((file): file is { path: string; info: Stats } => file !== null)
      .sort((a, b) => b.info.mtimeMs - a.info.mtimeMs)
      .slice(0, maxFiles);
    const hits: ConversationHit[] = [];
    for (const { path, info } of files) {
      if (generation !== this.generation) return [];
      const source = owners.get(path) as ConversationSource;
      const messages = await this.messages(path, info);
      if (generation !== this.generation) return [];
      for (const message of matchMessages(messages, needle, maxHits)) {
        const snippet = snippetAround(message.text, needle);
        hits.push({
          workspaceId: source.workspaceId,
          historyId: source.historyId,
          name: source.name,
          who: message.who,
          at: message.at,
          snippet: snippet.text,
          start: snippet.start,
          end: snippet.end,
        });
      }
    }
    return hits.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, maxHits);
  }

  /** What a transcript says, from the cache while the file is as it was; the oldest entries go past `maxFiles` twice over. */
  private async messages(path: string, info: Stats): Promise<Spoken[]> {
    const stamp = stampOf(info);
    const kept = this.parsed.get(path);
    if (kept?.stamp === stamp) return kept.messages;
    const messages = await this.read(path, this.limits.tailBytes);
    this.parsed.delete(path);
    this.parsed.set(path, { stamp, messages });
    if (this.parsed.size > this.limits.maxFiles * 2) this.parsed.delete(this.parsed.keys().next().value as string);
    return messages;
  }
}

/**
 * Every workspace whose conversations can be searched: the live ones in list order, then the archived ones newest
 * first, each with the transcripts its session files name. An archive entry from before it kept the workspace's id
 * is found by the session it was on.
 */
export function conversationSources(
  sessionsDir: string,
  workspaces: readonly Pick<Workspace, 'id' | 'name' | 'cwd'>[],
  history: readonly HistoryEntry[],
): ConversationSource[] {
  const homes = new Map<string, string | null>(workspaces.map((ws) => [ws.id, ws.cwd]));
  for (const entry of history) if (entry.workspaceId && !homes.has(entry.workspaceId)) homes.set(entry.workspaceId, entry.cwd);
  const found = workspaceTranscripts(sessionsDir, homes);
  const sources: ConversationSource[] = workspaces.map((ws) => ({ workspaceId: ws.id, historyId: null, name: ws.name, transcripts: found.get(ws.id) ?? [] }));
  for (const entry of history) {
    const transcripts = [...(entry.workspaceId ? (found.get(entry.workspaceId) ?? []) : [])];
    const kept = entry.resumeId ? sessionTranscript(sessionsDir, entry.resumeId) : null;
    if (kept && !transcripts.includes(kept)) transcripts.push(kept);
    sources.push({ workspaceId: null, historyId: entry.id, name: entry.name, transcripts });
  }
  return sources.filter((source) => source.transcripts.length > 0);
}
