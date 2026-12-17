import { MIN_CONVERSATION_QUERY, type ControlToClient, type ControlToHelper } from '../../../shared/protocol/protocol';
import type { ConversationHit, HistoryEntry, Workspace } from '../../../shared/protocol/workspace';
import { relative } from '../source-control/pr-view';
import type { PaletteItem } from '../ui/palette';
import type { PanelState } from './state';

const DEBOUNCE_MS = 250;

export interface ConversationSearchOptions {
  send: (message: ControlToHelper) => void;
  /** Hands the palette what was found for `query`. */
  show: (query: string, items: PaletteItem[]) => void;
  state: Pick<PanelState, 'workspaces' | 'history'>;
  openWorkspace: (workspace: Workspace) => void;
  /** Brings an archived workspace back, as its row in the Archived list does. */
  restore: (entry: HistoryEntry) => void;
}

export interface ConversationSearch {
  /** The palette's search changed; '' when it opened or closed. */
  query(text: string): void;
  receive(message: Extract<ControlToClient, { type: 'conversationResults' }>): void;
}

/**
 * The palette's search of what was said in the conversations: asked of the helper once typing pauses, and shown only
 * when the answer is for the search last asked, so a slow answer to an earlier one is dropped.
 */
export function createConversationSearch({ send, show, state, openWorkspace, restore }: ConversationSearchOptions): ConversationSearch {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let asked: string | null = null;

  function item(hit: ConversationHit): PaletteItem {
    const where = hit.workspaceId ? hit.name : `${hit.name} · archived`;
    return {
      kind: hit.who === 'you' ? 'You' : 'Claude',
      label: hit.snippet,
      match: [hit.start, hit.end],
      hint: hit.at ? `${where} · ${relative(hit.at)}` : where,
      run: () => {
        // Opening the workspace is enough: an earlier session is in its list of conversations, and the terminal is not restarted to reach it.
        const workspace = hit.workspaceId ? state.workspaces.find((ws) => ws.id === hit.workspaceId) : undefined;
        if (workspace) return openWorkspace(workspace);
        const entry = hit.historyId ? state.history.find((e) => e.id === hit.historyId) : undefined;
        if (entry) restore(entry);
      },
    };
  }

  return {
    query(text) {
      clearTimeout(timer);
      const query = text.trim();
      asked = null;
      if (query.length < MIN_CONVERSATION_QUERY) return;
      timer = setTimeout(() => {
        asked = query;
        send({ type: 'searchConversations', query });
      }, DEBOUNCE_MS);
    },
    receive(message) {
      if (message.query !== asked) return;
      show(message.query, message.hits.map(item));
    },
  };
}
