import { describe, expect, it } from 'vitest';
import { makeWorkspace } from '../../extension/testing/fixtures';
import { duplicateName, duplicateRequest, findDuplicate } from './duplicate';

describe('duplicateName', () => {
  it('adds copy, then a number when that is taken', () => {
    expect(duplicateName('acme/app', ['acme/app'])).toBe('acme/app copy');
    expect(duplicateName('acme/app', ['acme/app', 'acme/app copy'])).toBe('acme/app copy 2');
    expect(duplicateName('acme/app', ['acme/app copy', 'acme/app copy 2'])).toBe('acme/app copy 3');
  });

  it('cuts a long name short so the whole fits what the helper accepts', () => {
    const name = duplicateName('x'.repeat(80), []);
    expect(name).toHaveLength(80);
    expect(name.endsWith(' copy')).toBe(true);
    expect(duplicateName('x'.repeat(80), [name])).toHaveLength(80);
  });
});

describe('duplicateRequest', () => {
  it('copies the directory, model, Code Mode and color, and joins the source window as a group', () => {
    const source = makeWorkspace({ windowId: 7, cwd: '/Users/me/acme', model: 'opus', codeMode: false, color: 'blue' });
    expect(duplicateRequest(source, 'acme/app copy')).toEqual({
      type: 'create',
      name: 'acme/app copy',
      windowId: 7,
      group: true,
      cwd: '/Users/me/acme',
      model: 'opus',
      codeMode: false,
      color: 'blue',
    });
  });

  it('leaves out what the source never set, and asks for a window of its own when the source has none', () => {
    expect(duplicateRequest(makeWorkspace({ windowId: null }), 'acme/app copy')).toEqual({
      type: 'create',
      name: 'acme/app copy',
      windowId: null,
      cwd: '/Users/me/acme',
    });
  });
});

describe('findDuplicate', () => {
  const pending = { sourceId: 'ws-00000001', name: 'acme/app copy', target: 'here' as const, known: new Set(['ws-00000001']) };

  it('is the new workspace with the name asked for', () => {
    const copy = makeWorkspace({ id: 'ws-00000002', name: 'acme/app copy' });
    expect(findDuplicate(pending, [makeWorkspace(), copy])).toBe(copy);
  });

  it('is nothing until it appears, and never a workspace that was already there', () => {
    expect(findDuplicate(pending, [makeWorkspace()])).toBeUndefined();
    expect(findDuplicate(pending, [makeWorkspace({ id: 'ws-00000001', name: 'acme/app copy' })])).toBeUndefined();
  });
});
