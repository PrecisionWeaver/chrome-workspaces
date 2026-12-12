export interface TreeNode {
  name: string;
  /** The path from the repository root, with `/` between folders. */
  path: string;
  kind: 'dir' | 'file';
  children: TreeNode[];
}

const byName = (a: TreeNode, b: TreeNode): number => {
  if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });
};

/** Folds a flat list of repository paths into a tree, folders first and sorted by name at every level. */
export function buildTree(paths: readonly string[]): TreeNode[] {
  const root: TreeNode = { name: '', path: '', kind: 'dir', children: [] };
  const dirs = new Map<string, TreeNode>([['', root]]);
  const seen = new Set<string>();
  for (const path of paths) {
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const parts = path.split('/');
    let parent = root;
    let prefix = '';
    for (let i = 0; i < parts.length - 1; i++) {
      prefix = prefix ? `${prefix}/${parts[i]}` : parts[i];
      let dir = dirs.get(prefix);
      if (!dir) {
        dir = { name: parts[i], path: prefix, kind: 'dir', children: [] };
        dirs.set(prefix, dir);
        parent.children.push(dir);
      }
      parent = dir;
    }
    parent.children.push({ name: parts[parts.length - 1], path, kind: 'file', children: [] });
  }
  for (const dir of dirs.values()) dir.children.sort(byName);
  return root.children;
}

/** The folders that lead to `path`, outermost first, for opening a tree down to a file. */
export function ancestors(path: string): string[] {
  const parts = path.split('/');
  const result: string[] = [];
  for (let i = 1; i < parts.length; i++) result.push(parts.slice(0, i).join('/'));
  return result;
}
