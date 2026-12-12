import { describe, expect, it } from 'vitest';
import { languageFor } from './language';

describe('languageFor', () => {
  it('reads the extension, whatever its case and wherever the file sits', () => {
    expect(languageFor('src/app.ts')).toBe('typescript');
    expect(languageFor('src/App.TSX')).toBe('typescript');
    expect(languageFor('index.html')).toBe('xml');
    expect(languageFor('deploy/run.sh')).toBe('bash');
    expect(languageFor('README.md')).toBe('markdown');
  });

  it('knows files by name', () => {
    expect(languageFor('Dockerfile')).toBe('dockerfile');
    expect(languageFor('tools/Makefile')).toBe('makefile');
    expect(languageFor('.gitignore')).toBe('bash');
  });

  it('gives null for plain text, no extension or an unknown one', () => {
    expect(languageFor('notes.txt')).toBeNull();
    expect(languageFor('LICENSE')).toBeNull();
    expect(languageFor('data.xyz')).toBeNull();
    expect(languageFor('.hidden')).toBeNull();
  });
});
