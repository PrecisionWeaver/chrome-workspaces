import { describe, expect, it } from 'vitest';
import { ancestors, buildTree, type TreeNode } from './file-tree';

const shape = (nodes: TreeNode[]): unknown[] => nodes.map((node) => (node.kind === 'dir' ? { [node.name]: shape(node.children) } : node.name));

describe('buildTree', () => {
  it('nests paths into folders, folders first and sorted by name at every level', () => {
    const tree = buildTree(['src/z.ts', 'README.md', 'src/lib/b.ts', 'src/a.ts', 'src/lib/a.ts', 'package.json', 'Docs/x.md']);
    expect(shape(tree)).toEqual([{ Docs: ['x.md'] }, { src: [{ lib: ['a.ts', 'b.ts'] }, 'a.ts', 'z.ts'] }, 'package.json', 'README.md']);
  });

  it('keeps the full path on every node', () => {
    const [src] = buildTree(['src/lib/a.ts']);
    expect(src).toMatchObject({ path: 'src', kind: 'dir' });
    expect(src!.children[0]).toMatchObject({ path: 'src/lib', kind: 'dir' });
    expect(src!.children[0]!.children[0]).toMatchObject({ path: 'src/lib/a.ts', kind: 'file', children: [] });
  });

  it('sorts numbered names naturally and ignores case, and skips duplicates and empty paths', () => {
    expect(shape(buildTree(['b10.ts', 'B2.ts', 'a.ts', 'a.ts', '']))).toEqual(['a.ts', 'B2.ts', 'b10.ts']);
  });

  it('gives nothing for no paths', () => {
    expect(buildTree([])).toEqual([]);
  });
});

describe('ancestors', () => {
  it('lists the folders above a path, outermost first', () => {
    expect(ancestors('src/lib/a.ts')).toEqual(['src', 'src/lib']);
    expect(ancestors('a.ts')).toEqual([]);
  });
});
