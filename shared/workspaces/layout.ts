// A tiling layout: which workspaces are shown together, and how the screen is divided between them.
// Panes form a tree of splits; every operation here is pure and returns a new layout (or the same
// object when nothing changed). The side panel and the grid page both draw this one tree.

/** `row` lays children out left to right, `column` top to bottom. */
export type Direction = 'row' | 'column';
export type Edge = 'left' | 'right' | 'top' | 'bottom';

export interface Leaf {
  kind: 'leaf';
  /** The workspace shown in this pane. */
  id: string;
}

export interface Split {
  kind: 'split';
  direction: Direction;
  /** Each child's share of the split, in order; they sum to 1. */
  sizes: number[];
  children: Node[];
}

export type Node = Leaf | Split;

export interface Layout {
  root: Node | null;
  /** The pane that has focus, or null when there are no panes. */
  focused: string | null;
}

/** The least share of a split that a divider drag leaves a pane. */
export const MIN_SIZE = 0.1;

export const emptyLayout = (): Layout => ({ root: null, focused: null });

export const singleLayout = (id: string): Layout => ({ root: { kind: 'leaf', id }, focused: id });

function leavesOf(node: Node): string[] {
  return node.kind === 'leaf' ? [node.id] : node.children.flatMap(leavesOf);
}

/** The workspaces in the layout, left to right and top to bottom. */
export function layoutIds(layout: Layout): string[] {
  return layout.root ? leavesOf(layout.root) : [];
}

export const hasPane = (layout: Layout, id: string): boolean => layoutIds(layout).includes(id);

function validNode(node: Node, seen: Set<string>, parent: Direction | null): boolean {
  if (node.kind === 'leaf') {
    if (seen.has(node.id)) return false;
    seen.add(node.id);
    return true;
  }
  if (node.direction === parent) return false;
  if (node.children.length < 2 || node.sizes.length !== node.children.length) return false;
  if (node.sizes.some((size) => !(size > 0))) return false;
  if (Math.abs(node.sizes.reduce((sum, size) => sum + size, 0) - 1) > 1e-6) return false;
  return node.children.every((child) => validNode(child, seen, node.direction));
}

/**
 * Whether a layout keeps the engine's invariants: each workspace in one pane at most, every split with
 * two or more children and positive sizes that sum to 1, no split inside one running the same way, and
 * a focus that is a pane (or null when there are none). The operations keep these; this is for tests
 * and for checking a layout that was stored.
 */
export function isValidLayout(layout: Layout): boolean {
  if (layout.root === null) return layout.focused === null;
  const seen = new Set<string>();
  return validNode(layout.root, seen, null) && layout.focused !== null && seen.has(layout.focused);
}

/** The layout with `id`'s pane focused; the same layout when it is not open or already focused. */
export function focus(layout: Layout, id: string): Layout {
  return layout.focused === id || !hasPane(layout, id) ? layout : { ...layout, focused: id };
}

const DIRECTION_OF: Record<Edge, Direction> = { left: 'row', right: 'row', top: 'column', bottom: 'column' };
const placedBefore = (edge: Edge): boolean => edge === 'left' || edge === 'top';

function insertBeside(node: Node, targetId: string, newId: string, edge: Edge): Node {
  const direction = DIRECTION_OF[edge];
  const added: Leaf = { kind: 'leaf', id: newId };
  if (node.kind === 'leaf') {
    if (node.id !== targetId) return node;
    return { kind: 'split', direction, sizes: [0.5, 0.5], children: placedBefore(edge) ? [added, node] : [node, added] };
  }
  const index = node.children.findIndex((child) => child.kind === 'leaf' && child.id === targetId);
  if (index !== -1 && node.direction === direction) {
    // The new pane takes half of the target's share, so every other pane keeps its size.
    const at = placedBefore(edge) ? index : index + 1;
    const half = node.sizes[index] / 2;
    const children = [...node.children];
    children.splice(at, 0, added);
    const sizes = [...node.sizes];
    sizes[index] = half;
    sizes.splice(at, 0, half);
    return { ...node, sizes, children };
  }
  return { ...node, children: node.children.map((child) => insertBeside(child, targetId, newId, edge)) };
}

/**
 * Puts `newId` in a new pane on `edge` of `targetId`'s and focuses it. A split that runs the same way as
 * the target's parent joins that parent, so splits stay flat. A workspace that is already open is only
 * focused (it has one pane at most, since two views of one session would fight over its size). With no
 * panes the new one is the only pane; a target that is not open changes nothing.
 */
export function split(layout: Layout, targetId: string, newId: string, edge: Edge): Layout {
  if (hasPane(layout, newId)) return focus(layout, newId);
  if (layout.root === null) return singleLayout(newId);
  if (!hasPane(layout, targetId)) return layout;
  return { root: insertBeside(layout.root, targetId, newId, edge), focused: newId };
}

/** Folds a child split that runs the same way as its parent into the parent, so splits stay flat. */
function flatten(node: Split): Split {
  if (!node.children.some((child) => child.kind === 'split' && child.direction === node.direction)) return node;
  const children: Node[] = [];
  const sizes: number[] = [];
  node.children.forEach((child, i) => {
    if (child.kind === 'split' && child.direction === node.direction) {
      // A child split is already flat, so its own children cannot run the parent's way again.
      child.children.forEach((grandchild, j) => {
        children.push(grandchild);
        sizes.push(node.sizes[i] * child.sizes[j]);
      });
    } else {
      children.push(child);
      sizes.push(node.sizes[i]);
    }
  });
  return { ...node, sizes, children };
}

function removeLeaf(node: Node, id: string): Node | null {
  if (node.kind === 'leaf') return node.id === id ? null : node;
  const results = node.children.map((child) => removeLeaf(child, id));
  const gone = results.indexOf(null);
  // A nested split that lost a pane may now be one pane, or a split that runs the parent's way.
  if (gone === -1) return flatten({ ...node, children: results as Node[] });
  const children = results.filter((child): child is Node => child !== null);
  const sizes = node.sizes.filter((_, i) => i !== gone);
  sizes[gone > 0 ? gone - 1 : 0] += node.sizes[gone];
  return children.length === 1 ? children[0] : flatten({ ...node, sizes, children });
}

/**
 * Removes `id`'s pane, giving its space to the pane before it (or after it, for the first). A split left
 * with one child becomes that child. Focus moves to the previous pane when the focused one closes, to
 * the next when it was first, and to nothing when it was the last. Closing a pane never stops a workspace.
 */
export function close(layout: Layout, id: string): Layout {
  if (layout.root === null || !hasPane(layout, id)) return layout;
  const order = layoutIds(layout);
  const root = removeLeaf(layout.root, id);
  if (layout.focused !== id) return { root, focused: layout.focused };
  const remaining = order.filter((other) => other !== id);
  return { root, focused: remaining[Math.max(0, order.indexOf(id) - 1)] ?? null };
}

/** Moves `id`'s pane onto `edge` of `targetId`'s (drag to rearrange) and focuses it. */
export function move(layout: Layout, id: string, targetId: string, edge: Edge): Layout {
  if (id === targetId || !hasPane(layout, id) || !hasPane(layout, targetId)) return layout;
  return split(close(layout, id), targetId, id, edge);
}

/** Closes every pane whose workspace is not in `liveIds`; the same layout when none is gone. */
export function prune(layout: Layout, liveIds: Iterable<string>): Layout {
  const live = new Set(liveIds);
  return layoutIds(layout)
    .filter((id) => !live.has(id))
    .reduce((acc, id) => close(acc, id), layout);
}

/** The tree with `change` applied to the split at `path`; the same node when there is no split there or nothing changed. */
function updateSplit(node: Node, path: readonly number[], change: (split: Split) => Split): Node {
  if (node.kind === 'leaf') return node;
  if (path.length > 0) {
    const [head, ...rest] = path;
    const child = node.children[head];
    if (!child) return node;
    const next = updateSplit(child, rest, change);
    return next === child ? node : { ...node, children: node.children.map((c, i) => (i === head ? next : c)) };
  }
  return change(node);
}

function resizeSplit(node: Split, index: number, delta: number): Split {
  if (index < 0 || index + 1 >= node.children.length) return node;
  const before = node.sizes[index];
  const total = before + node.sizes[index + 1];
  // A pane already under the minimum may not shrink further, but is not forced up to it either.
  const lower = Math.min(MIN_SIZE, before);
  const upper = total - Math.min(MIN_SIZE, node.sizes[index + 1]);
  const next = Math.min(upper, Math.max(lower, before + delta));
  if (next === before) return node;
  const sizes = [...node.sizes];
  sizes[index] = next;
  sizes[index + 1] = total - next;
  return { ...node, sizes };
}

/**
 * Moves the divider between children `index` and `index + 1` of the split at `path` (child indices from
 * the root; `[]` is the root) by `delta`, a fraction of that split: positive grows the first of the two.
 * Only those two panes change, and neither goes under `MIN_SIZE`.
 */
export function resize(layout: Layout, path: readonly number[], index: number, delta: number): Layout {
  if (layout.root === null) return layout;
  const root = updateSplit(layout.root, path, (node) => resizeSplit(node, index, delta));
  return root === layout.root ? layout : { ...layout, root };
}

/** Gives every child of the split at `path` the same share; splits inside or around it keep their sizes. */
export function equalize(layout: Layout, path: readonly number[]): Layout {
  if (layout.root === null) return layout;
  const root = updateSplit(layout.root, path, (node) => {
    const share = 1 / node.children.length;
    return node.sizes.every((size) => size === share) ? node : { ...node, sizes: node.sizes.map(() => share) };
  });
  return root === layout.root ? layout : { ...layout, root };
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const EPSILON = 1e-9;

/** Where each pane sits in the unit square, from the split sizes. */
function boxes(node: Node, box: Box, into: Map<string, Box>): Map<string, Box> {
  if (node.kind === 'leaf') return into.set(node.id, box);
  let offset = 0;
  node.children.forEach((child, i) => {
    const share = node.sizes[i];
    boxes(
      child,
      node.direction === 'row'
        ? { x: box.x + offset * box.w, y: box.y, w: share * box.w, h: box.h }
        : { x: box.x, y: box.y + offset * box.h, w: box.w, h: share * box.h },
      into,
    );
    offset += share;
  });
  return into;
}

/** How far two spans, each `start` and `length`, overlap (negative when they do not). */
const overlap = (aStart: number, aLength: number, bStart: number, bLength: number): number =>
  Math.min(aStart + aLength, bStart + bLength) - Math.max(aStart, bStart);

/**
 * Focuses the pane next to the focused one on `edge`: the closest that touches it, and of those the one
 * sharing the most of the edge. The same layout when there is none (the focus is already at the edge).
 */
export function focusNeighbour(layout: Layout, edge: Edge): Layout {
  if (layout.root === null || layout.focused === null) return layout;
  const all = boxes(layout.root, { x: 0, y: 0, w: 1, h: 1 }, new Map());
  const from = all.get(layout.focused) as Box;
  const horizontal = edge === 'left' || edge === 'right';
  let best: { id: string; gap: number; shared: number } | null = null;
  for (const [id, box] of all) {
    if (id === layout.focused) continue;
    const gap =
      edge === 'left'
        ? from.x - (box.x + box.w)
        : edge === 'right'
          ? box.x - (from.x + from.w)
          : edge === 'top'
            ? from.y - (box.y + box.h)
            : box.y - (from.y + from.h);
    const shared = horizontal ? overlap(from.y, from.h, box.y, box.h) : overlap(from.x, from.w, box.x, box.w);
    // A pane behind or beside the focused one, or one that only touches at a corner, is not in that direction.
    if (gap < -EPSILON || shared <= EPSILON) continue;
    if (!best || gap < best.gap - EPSILON || (gap <= best.gap + EPSILON && shared > best.shared + EPSILON)) best = { id, gap, shared };
  }
  return best ? focus(layout, best.id) : layout;
}

function parseNode(value: unknown): Node | null {
  if (typeof value !== 'object' || value === null) return null;
  const node = value as Record<string, unknown>;
  if (node.kind === 'leaf') return typeof node.id === 'string' && node.id !== '' ? { kind: 'leaf', id: node.id } : null;
  if (node.kind !== 'split' || (node.direction !== 'row' && node.direction !== 'column')) return null;
  if (!Array.isArray(node.children) || !Array.isArray(node.sizes) || !node.sizes.every((size) => typeof size === 'number')) return null;
  const children = node.children.map(parseNode);
  if (children.some((child) => child === null)) return null;
  return { kind: 'split', direction: node.direction, sizes: node.sizes as number[], children: children as Node[] };
}

/** A layout read back from storage, or null when what was stored is not a layout that keeps the invariants. */
export function parseLayout(value: unknown): Layout | null {
  if (typeof value !== 'object' || value === null) return null;
  const stored = value as Record<string, unknown>;
  if (stored.focused !== null && typeof stored.focused !== 'string') return null;
  const root = stored.root === null ? null : parseNode(stored.root);
  if (stored.root !== null && root === null) return null;
  const layout: Layout = { root, focused: stored.focused };
  return isValidLayout(layout) ? layout : null;
}

/**
 * The edge of a pane that a point inside it is nearest, for dropping a dragged pane or workspace on it;
 * `allowed` limits the choice (the side panel only stacks, so it allows top and bottom), and a tie goes to the first.
 */
export function edgeAt(x: number, y: number, width: number, height: number, allowed: readonly Edge[] = ['left', 'right', 'top', 'bottom']): Edge {
  const distance: Record<Edge, number> = { left: x / width, right: (width - x) / width, top: y / height, bottom: (height - y) / height };
  return allowed.reduce((best, edge) => (distance[edge] < distance[best] ? edge : best));
}
