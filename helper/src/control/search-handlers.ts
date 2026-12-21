import type { WebSocket } from 'ws';
import type { ConversationHit } from '../../../shared/protocol/workspace';
import { errorMessage } from '../../../shared/protocol/errors';
import type { HubContext } from './hub';
import { type Guarded, requestGuard } from './requests';

export const isSearchRequest = requestGuard('searchConversations');

export type SearchRequest = Guarded<typeof isSearchRequest>;

/** Answers the command palette's search of what was said in the conversations, to the panel that asked. */
export async function handleSearch(hub: HubContext, message: SearchRequest, ws: WebSocket): Promise<void> {
  let hits: ConversationHit[] = [];
  try {
    hits = await hub.options.searchConversations(message.query);
  } catch (error) {
    // The palette shows its other results either way; an answer still lets it stop waiting.
    console.error(`control: conversation search failed: ${errorMessage(error)}`);
  }
  hub.sendTo(ws, { type: 'conversationResults', query: message.query, hits });
}
