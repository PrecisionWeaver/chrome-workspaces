import { describe, expect, it } from 'vitest';
import { findGrid, findPopout, gridUrl, popoutUrl, popoutWorkspaceId } from './popout';

const BASE = 'chrome-extension://abc/';

describe('popoutUrl and popoutWorkspaceId', () => {
  it('round-trips a workspace id', () => {
    expect(popoutWorkspaceId(popoutUrl(BASE, 'acme-app_1'))).toBe('acme-app_1');
  });

  it('rejects other pages, a missing id, an invalid id and a non-URL', () => {
    expect(popoutWorkspaceId(`${BASE}panel.html?ws=abc`)).toBeNull();
    expect(popoutWorkspaceId(`${BASE}popout.html`)).toBeNull();
    expect(popoutWorkspaceId(`${BASE}popout.html?ws=a%2Fb`)).toBeNull();
    expect(popoutWorkspaceId(`${BASE}popout.html?ws=${'a'.repeat(65)}`)).toBeNull();
    expect(popoutWorkspaceId('not a url')).toBeNull();
  });
});

describe('findPopout', () => {
  const windows = [
    { id: 1, tabs: [{ url: 'https://example.com/' }] },
    { id: 2, tabs: [{ url: popoutUrl(BASE, 'one') }] },
    { id: 3, tabs: [{ url: popoutUrl(BASE, 'two') }] },
    { id: 4 },
  ];

  it('finds the window showing that workspace', () => {
    expect(findPopout(windows, BASE, 'two')?.id).toBe(3);
  });

  it('returns undefined when none shows it', () => {
    expect(findPopout(windows, BASE, 'three')).toBeUndefined();
  });
});

describe('gridUrl and findGrid', () => {
  it('addresses the grid page under the extension’s root', () => {
    expect(gridUrl(BASE)).toBe(`${BASE}grid.html`);
  });

  it('finds the window showing the grid, and no other', () => {
    const windows = [{ id: 1, tabs: [{ url: popoutUrl(BASE, 'one') }] }, { id: 2, tabs: [{ url: gridUrl(BASE) }] }, { id: 3 }];
    expect(findGrid(windows, BASE)?.id).toBe(2);
    expect(findGrid(windows.slice(0, 1), BASE)).toBeUndefined();
  });
});
