import type { GitFile } from '../../../shared/protocol/git';

/** The status letter a changed file shows: the working-tree change, else the staged one. */
export function statusLetter(file: GitFile): string {
  if (file.index === '?') return 'U';
  return file.worktree !== ' ' ? file.worktree : file.index;
}
