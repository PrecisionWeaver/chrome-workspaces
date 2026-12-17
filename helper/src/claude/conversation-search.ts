import { statSync } from 'node:fs';
import { MIN_CONVERSATION_QUERY } from '../../../shared/protocol/protocol';
import type { ConversationHit, HistoryEntry, Workspace } from '../../../shared/protocol/workspace';
import { matchMessages, snippetAround } from '../../../shared/sessions/conversation-search';
import { spokenFromLine, type Spoken } from '../../../shared/sessions/timeline';
import { sessionTranscript, workspaceTranscripts } from './session-status';
import { StatCache } from './stat-cache';
import { tailLines } from './tail';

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
export function readSpoken(path: string, bytes = LIMITS.tailBytes): Spoken[] {
  return (tailLines(path, bytes) ?? []).flatMap(spokenFromLine);
}

/**
 * Searches what was said in workspaces' conversations. What each transcript says is parsed once and kept until the
 * file changes, so typing in the palette re-reads only the transcript a running claude is writing to.
 */
export class ConversationSearch {
  private readonly limits: SearchLimits;
  private readonly parsed: StatCache<Spoken[]>;

  constructor(
    limits: Partial<SearchLimits> = {},
    private readonly read: (path: string, bytes: number) => Spoken[] = readSpoken,
  ) {
    this.limits = { ...LIMITS, ...limits };
    this.parsed = new StatCache<Spoken[]>(Number.POSITIVE_INFINITY, this.limits.maxFiles);
  }

  /** The newest messages that contain `query` (ignoring case), across every source; a transcript listed twice counts for the first source. */
  search(query: string, sources: readonly ConversationSource[]): ConversationHit[] {
    const needle = query.trim();
    if (needle.length < MIN_CONVERSATION_QUERY) return [];
    const { maxFiles, maxHits, tailBytes } = this.limits;
    const owners = new Map<string, ConversationSource>();
    for (const source of sources) for (const path of source.transcripts) if (!owners.has(path)) owners.set(path, source);
    const files = [...owners.keys()]
      .flatMap((path) => {
        try {
          return [{ path, written: statSync(path).mtimeMs }];
        } catch {
          return [];
        }
      })
      .sort((a, b) => b.written - a.written)
      .slice(0, maxFiles);
    const hits: ConversationHit[] = [];
    for (const { path } of files) {
      const source = owners.get(path) as ConversationSource;
      const messages = this.parsed.get(path, () => this.read(path, tailBytes));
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
