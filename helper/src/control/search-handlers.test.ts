import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ControlToClient } from '../../../shared/protocol/protocol';
import type { ConversationHit } from '../../../shared/protocol/workspace';
import { connectControl, opened, startHarness, type Harness } from '../../testing/harness';
import { waitFor } from '../../testing/wait-for';

let h: Harness;

beforeEach(async () => {
  h = await startHarness();
});

afterEach(async () => {
  await h.close();
});

const HIT: ConversationHit = {
  workspaceId: 'ws-0123abcd',
  historyId: null,
  name: 'acme/app',
  who: 'claude',
  at: '2026-10-01T10:00:00Z',
  snippet: 'PROJ-123 is the login bug',
  start: 0,
  end: 8,
};

describe('conversation search', () => {
  it('answers the asking client only, with the query it asked, and an empty answer when the search fails', async () => {
    const asker = connectControl(h);
    const other = connectControl(h);
    await Promise.all([opened(asker.ws), opened(other.ws)]);
    const replies = (messages: ControlToClient[]) => messages.filter((m) => m.type === 'conversationResults');

    h.conversationHits = [HIT];
    asker.ws.send(JSON.stringify({ type: 'searchConversations', query: 'proj-123' }));
    await waitFor(() => replies(asker.messages).length === 1);
    expect(replies(asker.messages)[0]).toEqual({ type: 'conversationResults', query: 'proj-123', hits: [HIT] });
    expect(h.conversationQueries).toEqual(['proj-123']);

    h.conversationHits = null;
    asker.ws.send(JSON.stringify({ type: 'searchConversations', query: 'acme' }));
    await waitFor(() => replies(asker.messages).length === 2);
    expect(replies(asker.messages)[1]).toEqual({ type: 'conversationResults', query: 'acme', hits: [] });

    other.ws.send(JSON.stringify({ type: 'system' }));
    await waitFor(() => other.messages.some((m) => m.type === 'system'));
    expect(replies(other.messages)).toEqual([]);
    asker.ws.close();
    other.ws.close();
  });
});
