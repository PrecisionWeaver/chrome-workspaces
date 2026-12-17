import { appendFileSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { HistoryEntry } from '../../../shared/protocol/workspace';
import { cachedFor, ConversationSearch, conversationSources, readSpoken, type ConversationSource } from './conversation-search';

const you = (text: string, at: string) => JSON.stringify({ type: 'user', timestamp: at, message: { role: 'user', content: text } });
const claude = (text: string, at: string) =>
  JSON.stringify({ type: 'assistant', timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text }] } });
const toolResult = (text: string, at: string) =>
  JSON.stringify({ type: 'user', timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', content: text }] } });

let folder = '';
function transcript(name: string, ...lines: string[]): string {
  folder ||= mkdtempSync(join(tmpdir(), 'cw-search-'));
  const path = join(folder, `${name}.jsonl`);
  writeFileSync(path, `${lines.join('\n')}\n`);
  return path;
}

const live = (name: string, transcripts: string[]): ConversationSource => ({ workspaceId: `ws-${name}`, historyId: null, name, transcripts });

describe('ConversationSearch', () => {
  it('finds what you and claude said, newest first, with who, when, which workspace, and a snippet showing the match', async () => {
    const app = transcript(
      'app',
      you('Please look at PROJ-123', '2026-10-01T10:00:00Z'),
      toolResult('PROJ-123 appears in a tool result', '2026-10-01T10:00:30Z'),
      claude('PROJ-123 is the login bug.', '2026-10-01T10:01:00Z'),
    );
    const old = transcript('app-old', you('an earlier proj-123 question', '2026-09-01T10:00:00Z'));
    const api = transcript('api', claude('Nothing to see', '2026-10-02T10:00:00Z'));
    const hits = await new ConversationSearch().search('proj-123', [live('acme/app', [app, old]), live('acme/api', [api])]);
    expect(hits).toEqual([
      {
        workspaceId: 'ws-acme/app',
        historyId: null,
        name: 'acme/app',
        who: 'claude',
        at: '2026-10-01T10:01:00Z',
        snippet: 'PROJ-123 is the login bug.',
        start: 0,
        end: 8,
      },
      {
        workspaceId: 'ws-acme/app',
        historyId: null,
        name: 'acme/app',
        who: 'you',
        at: '2026-10-01T10:00:00Z',
        snippet: 'Please look at PROJ-123',
        start: 15,
        end: 23,
      },
      {
        workspaceId: 'ws-acme/app',
        historyId: null,
        name: 'acme/app',
        who: 'you',
        at: '2026-09-01T10:00:00Z',
        snippet: 'an earlier proj-123 question',
        start: 11,
        end: 19,
      },
    ]);
  });

  it('names an archived workspace by its history entry', async () => {
    const path = transcript('archived', you('deploy acme/app', '2026-10-01T10:00:00Z'));
    const hits = await new ConversationSearch().search('deploy', [{ workspaceId: null, historyId: 'h-1', name: 'PROJ-9', transcripts: [path] }]);
    expect(hits).toMatchObject([{ workspaceId: null, historyId: 'h-1', name: 'PROJ-9', who: 'you' }]);
  });

  it('keeps the newest of at most `maxHits`, and searches a transcript listed twice once', async () => {
    const lines = Array.from({ length: 30 }, (_, i) => you(`match ${i}`, `2026-10-01T10:${String(i).padStart(2, '0')}:00Z`));
    const path = transcript('many', ...lines);
    const hits = await new ConversationSearch({ maxHits: 15 }).search('match', [
      live('a', [path]),
      { ...live('b', [path]), workspaceId: null, historyId: 'h-2' },
    ]);
    expect(hits).toHaveLength(15);
    expect(hits[0].snippet).toBe('match 29');
    expect(hits.every((hit) => hit.name === 'a')).toBe(true);
  });

  it('reads only the most recently written transcripts when there are more than `maxFiles`', async () => {
    const older = transcript('older', you('needle old', '2026-10-01T10:00:00Z'));
    const newer = transcript('newer', you('needle new', '2026-10-02T10:00:00Z'));
    utimesSync(older, new Date('2026-10-01T10:00:00Z'), new Date('2026-10-01T10:00:00Z'));
    utimesSync(newer, new Date('2026-10-02T10:00:00Z'), new Date('2026-10-02T10:00:00Z'));
    const hits = await new ConversationSearch({ maxFiles: 1 }).search('needle', [live('a', [older, join(folder, 'missing.jsonl')]), live('b', [newer])]);
    expect(hits.map((hit) => hit.snippet)).toEqual(['needle new']);
  });

  it('parses a transcript once until it changes', async () => {
    const path = transcript('cached', you('first needle', '2026-10-01T10:00:00Z'));
    const read = vi.fn(readSpoken);
    const search = new ConversationSearch({}, read);
    expect(await search.search('needle', [live('a', [path])])).toHaveLength(1);
    expect(await search.search('first', [live('a', [path])])).toHaveLength(1);
    expect(read).toHaveBeenCalledTimes(1);
    appendFileSync(path, `${claude('second needle', '2026-10-01T11:00:00Z')}\n`);
    expect((await search.search('needle', [live('a', [path])])).map((hit) => hit.snippet)).toEqual(['second needle', 'first needle']);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('lets the helper get on with other work while it reads, rather than holding every terminal up', async () => {
    const paths = Array.from({ length: 20 }, (_, i) => transcript(`busy-${i}`, you(`needle ${i}`, `2026-10-01T10:${String(i).padStart(2, '0')}:00Z`)));
    let ran = false;
    setTimeout(() => (ran = true), 0);
    const hits = await new ConversationSearch().search('needle', [live('a', paths)]);
    expect(ran).toBe(true);
    expect(hits).toHaveLength(15);
  });

  it('ends a search that a newer one has replaced, part way through, since its answer would be dropped', async () => {
    const a = transcript('gen-a', you('needle a', '2026-10-01T10:00:00Z'));
    const b = transcript('gen-b', you('needle b', '2026-10-01T11:00:00Z'));
    const reads: string[] = [];
    const slow = async (path: string, bytes: number) => {
      reads.push(path);
      await new Promise((resolve) => setTimeout(resolve, 10));
      return readSpoken(path, bytes);
    };
    const search = new ConversationSearch({}, slow);
    const first = search.search('needle', [live('a', [a, b])]);
    const second = search.search('needle a', [live('a', [a, b])]);
    expect(await first).toEqual([]);
    expect((await second).map((hit) => hit.snippet)).toEqual(['needle a']);
  });

  it('finds nothing for a query shorter than three characters', async () => {
    const path = transcript('short', you('ab ab ab', '2026-10-01T10:00:00Z'));
    expect(await new ConversationSearch().search(' ab ', [live('a', [path])])).toEqual([]);
  });
});

describe('readSpoken', () => {
  it('reads only the end of a long transcript', async () => {
    const path = transcript('long', you(`start ${'x'.repeat(5000)}`, '2026-10-01T10:00:00Z'), you('the end', '2026-10-01T11:00:00Z'));
    expect((await readSpoken(path, 200)).map((m) => m.text)).toEqual(['the end']);
    expect(await readSpoken(join(folder, 'missing.jsonl'))).toEqual([]);
  });
});

describe('conversationSources', () => {
  it('lists live workspaces then archived ones, from their session files, with an old entry found by the session it kept', async () => {
    const files = mkdtempSync(join(tmpdir(), 'cw-search-sessions-'));
    const t = (id: string) => transcript(id, you('hello', '2026-10-01T10:00:00Z'));
    const ids = ['11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '22222222-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '33333333-aaaa-4aaa-8aaa-aaaaaaaaaaaa'];
    const session = (id: string, workspace: string) => ({
      session_id: id,
      cw_workspace_id: workspace,
      cwd: '/Users/me/acme',
      started_at: '2026-10-01T10:00:00Z',
      transcript_path: t(id),
    });
    writeFileSync(join(files, `${ids[0]}.json`), JSON.stringify(session(ids[0], 'ws-live')));
    writeFileSync(join(files, `${ids[1]}.json`), JSON.stringify(session(ids[1], 'ws-gone')));
    writeFileSync(join(files, `${ids[2]}.json`), JSON.stringify(session(ids[2], 'ws-older')));
    const entry = (over: Partial<HistoryEntry>): HistoryEntry => ({
      id: 'h-1',
      name: 'PROJ-1',
      cwd: '/Users/me/acme',
      ticket: null,
      url: null,
      pr: null,
      model: null,
      tabs: [],
      pinned: false,
      color: null,
      resumeId: null,
      closedAt: '2026-10-02T10:00:00Z',
      ...over,
    });
    const sources = conversationSources(
      files,
      [
        { id: 'ws-live', name: 'acme/app', cwd: '/Users/me/acme' },
        { id: 'ws-empty', name: 'acme/api', cwd: '/Users/me/acme' },
      ],
      [
        entry({ id: 'h-1', name: 'PROJ-1', workspaceId: 'ws-gone' }),
        entry({ id: 'h-2', name: 'PROJ-2', resumeId: ids[2] }),
        entry({ id: 'h-3', name: 'PROJ-3' }),
      ],
    );
    expect(sources).toEqual([
      { workspaceId: 'ws-live', historyId: null, name: 'acme/app', transcripts: [join(folder, `${ids[0]}.jsonl`)] },
      { workspaceId: null, historyId: 'h-1', name: 'PROJ-1', transcripts: [join(folder, `${ids[1]}.jsonl`)] },
      { workspaceId: null, historyId: 'h-2', name: 'PROJ-2', transcripts: [join(folder, `${ids[2]}.jsonl`)] },
    ]);
  });
});

describe('cachedFor', () => {
  it('works a value out again only once its time is up', () => {
    let now = 0;
    let calls = 0;
    const sources = cachedFor(
      () => ++calls,
      15_000,
      () => now,
    );
    expect([sources(), sources()]).toEqual([1, 1]);
    now = 14_999;
    expect(sources()).toBe(1);
    now = 15_000;
    expect(sources()).toBe(2);
  });
});
