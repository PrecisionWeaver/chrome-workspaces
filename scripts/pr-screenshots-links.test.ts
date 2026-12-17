import { describe, expect, it } from 'vitest';
import { markdownFor, parseArgs, pathOnBranch } from './pr-screenshots-links';

describe('the arguments', () => {
  it('takes a pull request number and one or more images', () => {
    expect(parseArgs(['12', 'shots/loops-dark.png', 'loops-light.JPG'])).toEqual({ pr: 12, files: ['shots/loops-dark.png', 'loops-light.JPG'] });
  });

  it('wants a number and at least one image', () => {
    for (const args of [[], ['12'], ['twelve', 'a.png'], ['0', 'a.png'], ['1.5', 'a.png']]) {
      expect(parseArgs(args)).toEqual({ error: 'usage: npm run pr-screenshots -- <pr-number> <image>...' });
    }
  });

  it('refuses a file that is not an image', () => {
    expect(parseArgs(['12', 'a.png', 'notes.md'])).toEqual({ error: 'Not an image: notes.md' });
  });

  it('refuses two files that would land on the same name', () => {
    expect(parseArgs(['12', 'before/panel.png', 'after/panel.png'])).toEqual({ error: 'Two files are named panel.png; rename one.' });
  });
});

describe('where they go and how they are linked', () => {
  it('puts each image in its pull request folder, by its own name', () => {
    expect(pathOnBranch(12, '/tmp/shots/loops-dark.png')).toBe('12/loops-dark.png');
  });

  it('links each image by commit, with its name as the alt text', () => {
    expect(markdownFor('acme/app', 'abc123', ['12/loops-dark.png', '12/toast_stack.webp'])).toBe(
      '![loops dark](https://raw.githubusercontent.com/acme/app/abc123/12/loops-dark.png)\n' +
        '![toast stack](https://raw.githubusercontent.com/acme/app/abc123/12/toast_stack.webp)',
    );
  });
});
