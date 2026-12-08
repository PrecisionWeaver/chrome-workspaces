import { describe, expect, it } from 'vitest';
import { makeWorkspace } from '../../extension/testing/fixtures';
import { MAX_TAB_URLS } from '../protocol/protocol';
import { duplicateName, duplicateRequest, findDuplicate } from './duplicate';

describe('duplicateName', () => {
  it('adds 2, then the next number that is free', () => {
    expect(duplicateName('acme/app', ['acme/app'])).toBe('acme/app 2');
    expect(duplicateName('acme/app', ['acme/app', 'acme/app 2'])).toBe('acme/app 3');
  });

  it('counts up from a number the name already ends in', () => {
    expect(duplicateName('acme/app 2', ['acme/app', 'acme/app 2'])).toBe('acme/app 3');
    expect(duplicateName('acme/app 2', ['acme/app 2', 'acme/app 3'])).toBe('acme/app 4');
    expect(duplicateName('acme/app 9', ['acme/app 9'])).toBe('acme/app 10');
  });

  it('leaves a number that is part of a word alone', () => {
    expect(duplicateName('PROJ-123', ['PROJ-123'])).toBe('PROJ-123 2');
    expect(duplicateName('2', ['2'])).toBe('2 2');
  });

  it('cuts a long name short so the whole fits what the helper accepts', () => {
    const name = duplicateName('x'.repeat(80), []);
    expect(name).toHaveLength(80);
    expect(name.endsWith(' 2')).toBe(true);
    expect(duplicateName('x'.repeat(80), [name])).toBe(`${'x'.repeat(78)} 3`);
  });
});

describe('duplicateRequest', () => {
  it('copies the directory, model, Code Mode and color, and joins the source window as a group', () => {
    const source = makeWorkspace({ windowId: 7, cwd: '/Users/me/acme', model: 'opus', codeMode: false, color: 'blue' });
    expect(duplicateRequest(source, 'acme/app 2')).toEqual({
      type: 'create',
      name: 'acme/app 2',
      windowId: 7,
      group: true,
      cwd: '/Users/me/acme',
      model: 'opus',
      codeMode: false,
      color: 'blue',
    });
  });

  it('reopens the source tabs that are web pages, up to the most the helper takes', () => {
    const web = Array.from({ length: MAX_TAB_URLS + 2 }, (_, i) => `https://example.com/${i}`);
    const source = makeWorkspace({ lastTabUrls: ['chrome://extensions', ...web] });
    expect(duplicateRequest(source, 'acme/app 2').urls).toEqual(web.slice(0, MAX_TAB_URLS));
  });

  it('leaves out what the source never set, and asks for a window of its own when the source has none', () => {
    expect(duplicateRequest(makeWorkspace({ windowId: null }), 'acme/app 2')).toEqual({
      type: 'create',
      name: 'acme/app 2',
      windowId: null,
      cwd: '/Users/me/acme',
    });
  });
});

describe('findDuplicate', () => {
  const pending = { sourceId: 'ws-00000001', name: 'acme/app 2', target: 'here' as const, known: new Set(['ws-00000001']) };

  it('is the new workspace with the name asked for', () => {
    const copy = makeWorkspace({ id: 'ws-00000002', name: 'acme/app 2' });
    expect(findDuplicate(pending, [makeWorkspace(), copy])).toBe(copy);
  });

  it('is nothing until it appears, and never a workspace that was already there', () => {
    expect(findDuplicate(pending, [makeWorkspace()])).toBeUndefined();
    expect(findDuplicate(pending, [makeWorkspace({ id: 'ws-00000001', name: 'acme/app 2' })])).toBeUndefined();
  });
});
