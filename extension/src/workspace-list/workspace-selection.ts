export interface WorkspaceSelection {
  has(id: string): boolean;
  /** The selected workspaces, in the order the list shows them. */
  ids(): string[];
  /** Adds a workspace, or takes it out again. */
  toggle(id: string): void;
  /** Selects every workspace from the anchor to `id` in place of what was selected; with no anchor in view, from `fallback`. */
  extendTo(id: string, fallback?: string): void;
  /** Empties the selection; a range starts from `anchor` next, when given. */
  clear(anchor?: string): void;
  /** The workspaces the list shows now. One that left (archived, filtered out, folded away) is dropped, so an action never reaches what cannot be seen. */
  show(ids: readonly string[]): void;
}

/** Which workspaces of the list are picked for one action on them all. */
export function createWorkspaceSelection(): WorkspaceSelection {
  let shown: readonly string[] = [];
  let selected = new Set<string>();
  /** Where a range starts: the workspace last clicked or toggled. */
  let anchor: string | undefined;

  return {
    has: (id) => selected.has(id),
    ids: () => shown.filter((id) => selected.has(id)),
    toggle(id) {
      if (!selected.delete(id)) selected.add(id);
      anchor = id;
    },
    extendTo(id, fallback) {
      const from = [anchor, fallback, id].find((start) => start !== undefined && shown.includes(start));
      if (from === undefined) return;
      anchor = from;
      const [first, last] = [shown.indexOf(from), shown.indexOf(id)].sort((a, b) => a - b) as [number, number];
      if (first < 0) return;
      selected = new Set(shown.slice(first, last + 1));
    },
    clear(next) {
      selected.clear();
      anchor = next;
    },
    show(ids) {
      shown = ids;
      selected = new Set(ids.filter((id) => selected.has(id)));
    },
  };
}
