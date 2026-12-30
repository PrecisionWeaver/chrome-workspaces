import { beforeEach, describe, expect, it } from 'vitest';
import { createWorkspaceSelection, type WorkspaceSelection } from './workspace-selection';

describe('the workspace selection', () => {
  let selection: WorkspaceSelection;
  beforeEach(() => {
    selection = createWorkspaceSelection();
    selection.show(['a', 'b', 'c', 'd']);
  });

  it('adds and takes out one at a time, and lists them in the order shown', () => {
    selection.toggle('c');
    selection.toggle('a');
    expect(selection.ids()).toEqual(['a', 'c']);
    selection.toggle('c');
    expect(selection.ids()).toEqual(['a']);
    expect(selection.has('c')).toBe(false);
  });

  it('selects a range either way from the last one toggled, and moves its far end', () => {
    selection.toggle('b');
    selection.extendTo('d');
    expect(selection.ids()).toEqual(['b', 'c', 'd']);
    selection.extendTo('a');
    expect(selection.ids()).toEqual(['a', 'b']);
  });

  it('starts a range from the one last clicked, else the fallback, else the one picked', () => {
    selection.extendTo('c', 'b');
    expect(selection.ids()).toEqual(['b', 'c']);
    selection.clear('d');
    expect(selection.ids()).toEqual([]);
    selection.extendTo('c', 'a');
    expect(selection.ids()).toEqual(['c', 'd']);
    selection.clear();
    selection.extendTo('b', 'gone');
    expect(selection.ids()).toEqual(['b']);
  });

  it('ignores a range to one that is not shown', () => {
    selection.toggle('a');
    selection.extendTo('gone');
    expect(selection.ids()).toEqual(['a']);
    selection.clear();
    selection.extendTo('gone');
    expect(selection.ids()).toEqual([]);
  });

  it('drops one that is no longer shown, for good', () => {
    selection.toggle('a');
    selection.toggle('b');
    selection.show(['a', 'c']);
    selection.show(['a', 'b', 'c']);
    expect(selection.ids()).toEqual(['a']);
  });
});
