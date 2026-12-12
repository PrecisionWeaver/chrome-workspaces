import { languageFor } from './language';

/** The sprite icon a file or folder shows, and the group colour it is tinted with (`muted` for none). */
export interface FileIcon {
  icon: string;
  tone: string;
}

const LOCK_FILES = new Set(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'cargo.lock', 'gemfile.lock', 'composer.lock', 'poetry.lock']);
const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'avif', 'heic']);

// Icon and tint by language, in the spirit of an editor's icon theme: one glyph per kind of file, a colour per language.
const BY_LANGUAGE: Record<string, FileIcon> = {
  typescript: { icon: 'file-code', tone: 'blue' },
  javascript: { icon: 'file-code', tone: 'yellow' },
  json: { icon: 'braces', tone: 'yellow' },
  yaml: { icon: 'braces', tone: 'purple' },
  ini: { icon: 'braces', tone: 'purple' },
  css: { icon: 'hash', tone: 'blue' },
  scss: { icon: 'hash', tone: 'pink' },
  xml: { icon: 'code', tone: 'orange' },
  markdown: { icon: 'file-text', tone: 'cyan' },
  bash: { icon: 'terminal', tone: 'green' },
  dockerfile: { icon: 'terminal', tone: 'cyan' },
  makefile: { icon: 'terminal', tone: 'orange' },
  python: { icon: 'file-code', tone: 'green' },
  go: { icon: 'file-code', tone: 'cyan' },
  rust: { icon: 'file-code', tone: 'orange' },
  sql: { icon: 'file-code', tone: 'yellow' },
  php: { icon: 'file-code', tone: 'purple' },
  ruby: { icon: 'file-code', tone: 'red' },
  java: { icon: 'file-code', tone: 'red' },
  kotlin: { icon: 'file-code', tone: 'purple' },
  swift: { icon: 'file-code', tone: 'orange' },
  c: { icon: 'file-code', tone: 'blue' },
  cpp: { icon: 'file-code', tone: 'blue' },
  csharp: { icon: 'file-code', tone: 'purple' },
  graphql: { icon: 'file-code', tone: 'pink' },
  diff: { icon: 'file-code', tone: 'green' },
};

/** The icon for a file, by what it is: a lock file, a git file, an image, else its language, else a plain file. */
export function fileIcon(path: string): FileIcon {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  if (LOCK_FILES.has(name)) return { icon: 'lock', tone: 'muted' };
  if (name === '.gitignore' || name === '.gitattributes' || name === '.gitmodules') return { icon: 'git-branch', tone: 'orange' };
  const extension = name.slice(name.lastIndexOf('.') + 1);
  if (IMAGE.has(extension)) return { icon: 'image', tone: 'pink' };
  if (extension === 'svg') return { icon: 'image', tone: 'yellow' };
  const language = languageFor(path);
  return (language && BY_LANGUAGE[language]) || { icon: 'file', tone: 'muted' };
}

/** The icon for a folder, closed or open. */
export const folderIcon = (open: boolean): FileIcon => ({ icon: open ? 'folder-open' : 'folder', tone: 'muted' });
