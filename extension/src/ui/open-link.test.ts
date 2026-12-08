import { afterEach, describe, expect, it, vi } from 'vitest';
import { openLink, setLinkOpener } from './open-link';

const create = vi.fn();
vi.stubGlobal('chrome', { tabs: { create } });

afterEach(() => {
  setLinkOpener(undefined);
  create.mockClear();
});

describe('openLink', () => {
  it('opens a tab of its own until a view says where links go', () => {
    openLink('https://github.com/acme/app/pull/1');
    expect(create).toHaveBeenCalledWith({ url: 'https://github.com/acme/app/pull/1' });
  });

  it('hands the link to the opener a view set, and opens no tab itself', () => {
    const opener = vi.fn();
    setLinkOpener(opener);
    openLink('https://github.com/acme/app/pull/1');
    expect(opener).toHaveBeenCalledWith('https://github.com/acme/app/pull/1');
    expect(create).not.toHaveBeenCalled();
  });
});
