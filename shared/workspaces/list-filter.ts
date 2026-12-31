import { waitingKind } from './attention';
import type { WaitingOn, Workspace, WorkspaceStatus } from '../protocol/workspace';

const STATUS_WORDS: Record<NonNullable<WorkspaceStatus>, string> = {
  needs_input: 'waiting needs input',
  working: 'working busy',
  idle: 'idle',
};

/** Every word of the query must appear in the workspace's name, ticket, directory, status, or what it is waiting on. */
export function workspaceMatches(ws: Workspace, status: WorkspaceStatus | undefined, query: string, waiting?: WaitingOn | null): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const wanted = status === 'needs_input' && waiting ? ` ${waitingKind(waiting)} ${waiting.message}` : '';
  const haystack = `${ws.name} ${ws.ticket ?? ''} ${ws.cwd} ${status ? STATUS_WORDS[status] : ''}${wanted}${ws.pinned ? ' pinned' : ''}`.toLowerCase();
  return words.every((word) => haystack.includes(word));
}

export interface ListRow {
  ws: Workspace;
  /** What the list counts the workspace by; null for one nested under its parent. */
  number: number | null;
  /** Shown under its parent, the workspace whose trigger made it. */
  nested: boolean;
  /** How many workspaces are nested under this one, shown or not. */
  children: number;
}

/**
 * The workspaces matching `query`, in order, each followed by those nested under it: a workspace whose parent is in the
 * list and not nested itself. Numbers count every workspace that is not nested, whatever the filter, so one keeps its
 * number while searching. A nested workspace whose parent the filter hides stands where it is; one in `folded` is
 * not shown under its parent unless the filter is in use.
 */
export function filterList(
  workspaces: readonly Workspace[],
  statuses: Readonly<Record<string, WorkspaceStatus>>,
  query: string,
  waiting: Readonly<Record<string, WaitingOn>> = {},
  folded: ReadonlySet<string> = new Set(),
): ListRow[] {
  const byId = new Map(workspaces.map((ws) => [ws.id, ws]));
  // A parent is in the list and has no parent there itself, so nesting goes one level deep.
  const hasParent = (ws: Workspace) => !!ws.parent && ws.parent !== ws.id && byId.has(ws.parent);
  const parentOf = new Map(workspaces.map((ws) => [ws.id, hasParent(ws) && !hasParent(byId.get(ws.parent as string) as Workspace) ? ws.parent : null]));
  const nestedUnder = (ws: Workspace) => parentOf.get(ws.id) ?? null;
  const numbers = new Map(workspaces.filter((ws) => !nestedUnder(ws)).map((ws, index) => [ws.id, index + 1]));
  const shown = new Set(workspaces.filter((ws) => workspaceMatches(ws, statuses[ws.id], query, waiting[ws.id])).map((ws) => ws.id));
  const searching = query.trim() !== '';
  // Gathered in one pass: the list is drawn on every state message, and looking them up per row was quadratic.
  const kidsOf = new Map<string, Workspace[]>();
  for (const ws of workspaces) {
    const parent = nestedUnder(ws);
    if (!parent) continue;
    const siblings = kidsOf.get(parent);
    if (siblings) siblings.push(ws);
    else kidsOf.set(parent, [ws]);
  }
  const kids = (parent: string) => kidsOf.get(parent) ?? [];
  const row = (ws: Workspace, nested: boolean): ListRow => ({ ws, number: numbers.get(ws.id) ?? null, nested, children: kids(ws.id).length });
  return workspaces.flatMap((ws) => {
    if (!shown.has(ws.id)) return [];
    const parent = nestedUnder(ws);
    // Drawn after its parent, below; alone here only when the parent is hidden.
    if (parent) return shown.has(parent) ? [] : [row(ws, false)];
    const under = folded.has(ws.id) && !searching ? [] : kids(ws.id).filter((kid) => shown.has(kid.id));
    return [row(ws, false), ...under.map((kid) => row(kid, true))];
  });
}

/** `items` in the order the list shows their workspaces, nested ones under their parent; any the list does not have go last, as they were. */
export function inListOrder<T extends { id: string }>(items: readonly T[], workspaces: readonly Workspace[]): T[] {
  const place = new Map(filterList(workspaces, {}, '').map(({ ws }, index) => [ws.id, index]));
  const at = (item: T) => place.get(item.id) ?? place.size;
  return [...items].sort((a, b) => at(a) - at(b));
}
