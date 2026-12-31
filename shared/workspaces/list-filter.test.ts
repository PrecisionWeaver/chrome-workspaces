import { describe, expect, it } from 'vitest';
import type { Workspace } from '../protocol/workspace';
import { filterList, inListOrder, workspaceMatches } from './list-filter';

const ws = (id: string, name: string, extra: Partial<Workspace> = {}): Workspace => ({
  id,
  name,
  ticket: null,
  cwd: '/code/web-app',
  url: null,
  windowId: null,
  groupId: null,
  grouped: false,
  resume: null,
  pinned: false,
  color: null,
  model: null,
  codeMode: null,
  remote: false,
  lastTabUrls: [],
  pr: null,
  prompt: null,
  parent: null,
  loop: null,
  createdAt: '2026-01-01T00:00:00Z',
  ...extra,
});

describe('workspaceMatches', () => {
  it('needs every word in the name, ticket, directory or status', () => {
    const w = ws('a', 'Email table', { ticket: 'PROJ-12' });
    expect(workspaceMatches(w, 'working', 'email proj-12')).toBe(true);
    expect(workspaceMatches(w, 'working', 'web-app busy')).toBe(true);
    expect(workspaceMatches(w, 'needs_input', 'waiting')).toBe(true);
    expect(workspaceMatches(w, 'idle', 'email working')).toBe(false);
    expect(workspaceMatches(w, undefined, '   ')).toBe(true);
  });

  it('finds a waiting workspace by what it is waiting on', () => {
    const w = ws('a', 'Email table');
    const permission = { type: 'permission_prompt', message: 'Claude needs your permission to use Bash' };
    expect(workspaceMatches(w, 'needs_input', 'permission', permission)).toBe(true);
    expect(workspaceMatches(w, 'needs_input', 'bash', permission)).toBe(true);
    expect(workspaceMatches(w, 'needs_input', 'permission')).toBe(false);
    expect(workspaceMatches(w, 'needs_input', 'question', { type: 'idle_prompt', message: 'Claude is waiting for your input' })).toBe(true);
  });
});

describe('filterList', () => {
  const list = [ws('a', 'Alpha'), ws('b', 'Beta'), ws('c', 'Gamma')];

  it('numbers the workspaces in list order', () => {
    expect(filterList(list, {}, '').map((x) => [x.ws.name, x.number])).toEqual([
      ['Alpha', 1],
      ['Beta', 2],
      ['Gamma', 3],
    ]);
  });

  it("keeps a workspace's number while the filter hides the ones before it", () => {
    expect(filterList(list, {}, 'gamma').map((x) => [x.ws.name, x.number])).toEqual([['Gamma', 3]]);
  });

  describe('nesting', () => {
    const family = [
      ws('w', 'Watch'),
      ws('a', 'Alpha'),
      ws('r1', 'shop#1', { parent: 'w' }),
      ws('r2', 'shop#2', { parent: 'w' }),
      ws('g', 'shop#3', { parent: 'r1' }),
      ws('o', 'Orphan', { parent: 'ws-gone' }),
    ];
    const shape = (rows: ReturnType<typeof filterList>) => rows.map((x) => [x.ws.name, x.number, x.nested, x.children]);

    it('puts what a workspace started under it, unnumbered, and numbers the rest in order', () => {
      expect(shape(filterList(family, {}, ''))).toEqual([
        ['Watch', 1, false, 2],
        ['shop#1', null, true, 0],
        ['shop#2', null, true, 0],
        ['Alpha', 2, false, 0],
        ['shop#3', 3, false, 0],
        ['Orphan', 4, false, 0],
      ]);
    });

    it('hides the nested ones of a folded parent, unless the filter is in use', () => {
      expect(shape(filterList(family, {}, '', {}, new Set(['w']))).slice(0, 2)).toEqual([
        ['Watch', 1, false, 2],
        ['Alpha', 2, false, 0],
      ]);
      expect(shape(filterList(family, {}, 'watch shop', {}, new Set(['w'])))).toEqual([]);
      expect(shape(filterList(family, {}, 'shop#2', {}, new Set(['w'])))).toEqual([['shop#2', null, false, 0]]);
    });
  });
});

describe('inListOrder', () => {
  const items = ['a', 'b', 'c', 'gone', 'lost'].map((id) => ({ id }));
  const ids = (list: { id: string }[]) => list.map((item) => item.id);

  it('follows the list, with nested workspaces under their parent and unknown ones last', () => {
    const list = [ws('c', 'Gamma'), ws('a', 'Alpha'), ws('b', 'Beta', { parent: 'c' })];
    expect(ids(inListOrder(items, list))).toEqual(['c', 'b', 'a', 'gone', 'lost']);
  });

  it('keeps the order given when the list is not known yet', () => {
    expect(ids(inListOrder(items, []))).toEqual(['a', 'b', 'c', 'gone', 'lost']);
  });
});
