import { describe, expect, it } from 'vitest';
import { fileIcon, folderIcon } from './file-icon';

describe('fileIcon', () => {
  it('picks the glyph and tint by language', () => {
    expect(fileIcon('src/app.ts')).toEqual({ icon: 'file-code', tone: 'blue' });
    expect(fileIcon('src/app.js')).toEqual({ icon: 'file-code', tone: 'yellow' });
    expect(fileIcon('package.json')).toEqual({ icon: 'braces', tone: 'yellow' });
    expect(fileIcon('styles/base.css')).toEqual({ icon: 'hash', tone: 'blue' });
    expect(fileIcon('index.html')).toEqual({ icon: 'code', tone: 'orange' });
    expect(fileIcon('README.md')).toEqual({ icon: 'file-text', tone: 'cyan' });
    expect(fileIcon('deploy/run.sh')).toEqual({ icon: 'terminal', tone: 'green' });
  });

  it('knows lock files, git files and images before the language', () => {
    expect(fileIcon('package-lock.json')).toEqual({ icon: 'lock', tone: 'muted' });
    expect(fileIcon('Cargo.lock')).toEqual({ icon: 'lock', tone: 'muted' });
    expect(fileIcon('.gitignore')).toEqual({ icon: 'git-branch', tone: 'orange' });
    expect(fileIcon('docs/images/panel.PNG')).toEqual({ icon: 'image', tone: 'pink' });
    expect(fileIcon('icons/icon.svg')).toEqual({ icon: 'image', tone: 'yellow' });
  });

  it('falls back to a plain file', () => {
    expect(fileIcon('LICENSE')).toEqual({ icon: 'file', tone: 'muted' });
    expect(fileIcon('notes.txt')).toEqual({ icon: 'file', tone: 'muted' });
  });
});

describe('folderIcon', () => {
  it('is a folder, open or closed', () => {
    expect(folderIcon(false)).toEqual({ icon: 'folder', tone: 'muted' });
    expect(folderIcon(true)).toEqual({ icon: 'folder-open', tone: 'muted' });
  });
});
