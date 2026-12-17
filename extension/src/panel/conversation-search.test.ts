import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationHit } from '../../../shared/protocol/workspace';
import { makeHistoryEntry, makeWorkspace } from '../../testing/fixtures';
import { createConversationSearch } from './conversation-search';
import { createPanelState, type PanelState } from './state';

const NOW = new Date('2026-10-10T12:00:00Z');

const hit = (overrides: Partial<ConversationHit> = {}): ConversationHit => ({
  workspaceId: 'ws-a',
  historyId: null,
  name: 'acme/app',
  who: 'claude',
  at: '2026-10-08T12:00:00Z',
  snippet: 'PROJ-123 is the login bug',
  start: 0,
  end: 8,
  ...overrides,
});

let state: PanelState;
const send = vi.fn();
const show = vi.fn();
const openWorkspace = vi.fn();
const restore = vi.fn();
let search: ReturnType<typeof createConversationSearch>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  for (const fn of [send, show, openWorkspace, restore]) fn.mockClear();
  state = createPanelState();
  search = createConversationSearch({ send, show, state, openWorkspace, restore });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('asking', () => {
  it('asks the helper once typing pauses for 250 ms, with the latest search, trimmed', () => {
    search.query('pr');
    search.query('proj');
    vi.advanceTimersByTime(249);
    search.query(' proj-1 ');
    vi.advanceTimersByTime(249);
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(send.mock.calls).toEqual([[{ type: 'searchConversations', query: 'proj-1' }]]);
  });

  it('does not ask for fewer than three characters, and an empty search cancels one waiting to go', () => {
    search.query('ab');
    vi.advanceTimersByTime(500);
    search.query('abc');
    search.query('');
    vi.advanceTimersByTime(500);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('answers', () => {
  it('shows only the answer to the latest search asked, as palette items', () => {
    search.query('proj');
    vi.advanceTimersByTime(250);
    search.query('proj-1');
    vi.advanceTimersByTime(250);
    search.receive({ type: 'conversationResults', query: 'proj', hits: [hit()] });
    expect(show).not.toHaveBeenCalled();
    search.receive({ type: 'conversationResults', query: 'proj-1', hits: [hit()] });
    expect(show).toHaveBeenCalledTimes(1);
    const [query, items] = show.mock.calls[0];
    expect(query).toBe('proj-1');
    expect(items).toMatchObject([{ kind: 'Claude', label: 'PROJ-123 is the login bug', match: [0, 8], hint: 'acme/app · 2d ago' }]);
  });

  it('drops an answer once the palette has closed', () => {
    search.query('proj');
    vi.advanceTimersByTime(250);
    search.query('');
    search.receive({ type: 'conversationResults', query: 'proj', hits: [hit()] });
    expect(show).not.toHaveBeenCalled();
  });

  it('says who said it, marks an archived workspace, and leaves out a time the transcript did not record', () => {
    search.query('proj');
    vi.advanceTimersByTime(250);
    search.receive({ type: 'conversationResults', query: 'proj', hits: [hit({ who: 'you', workspaceId: null, historyId: 'h-1', name: 'PROJ-9', at: '' })] });
    expect(show.mock.calls[0][1]).toMatchObject([{ kind: 'You', hint: 'PROJ-9 · archived' }]);
  });
});

describe('picking a result', () => {
  const pick = (found: ConversationHit) => {
    search.query('proj');
    vi.advanceTimersByTime(250);
    search.receive({ type: 'conversationResults', query: 'proj', hits: [found] });
    show.mock.calls.at(-1)?.[1][0].run();
  };

  it('opens a live workspace as picking the workspace does', () => {
    const ws = makeWorkspace({ id: 'ws-a', name: 'acme/app' });
    state.workspaces = [ws];
    pick(hit());
    expect(openWorkspace).toHaveBeenCalledWith(ws);
    expect(restore).not.toHaveBeenCalled();
  });

  it('restores an archived workspace as the Archived list does', () => {
    const entry = makeHistoryEntry({ id: 'h-1', name: 'PROJ-9' });
    state.history = [entry];
    pick(hit({ workspaceId: null, historyId: 'h-1' }));
    expect(restore).toHaveBeenCalledWith(entry);
    expect(openWorkspace).not.toHaveBeenCalled();
  });

  it('does nothing for a workspace that has gone since', () => {
    pick(hit());
    pick(hit({ workspaceId: null, historyId: 'h-gone' }));
    expect(openWorkspace).not.toHaveBeenCalled();
    expect(restore).not.toHaveBeenCalled();
  });
});
