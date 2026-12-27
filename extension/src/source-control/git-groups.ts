import { fuzzyScore } from '../../../shared/lib/fuzzy';
import { caret, el } from '../ui/dom';
import { slideFold } from '../ui/motion';
import type { GitViewContext } from './git-view';

/** The blocks of the Source control pane that fold, as an editor's source control view folds its groups. */
export type GitGroup = 'staged' | 'changes' | 'commits';

const STORAGE_KEY = 'gitFolded';

/** Which groups were folded last time, from storage. */
export async function loadFolded(): Promise<Set<GitGroup>> {
  const saved = (await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY];
  return new Set(Array.isArray(saved) ? (saved as GitGroup[]) : []);
}

/** Folds or unfolds a group, remembers it, and redraws. */
export function toggleFold(ctx: GitViewContext, group: GitGroup): void {
  if (ctx.folded.has(group)) ctx.folded.delete(group);
  else ctx.folded.add(group);
  void chrome.storage.local.set({ [STORAGE_KEY]: [...ctx.folded] });
  slideFold(ctx.render);
}

/**
 * A group's heading: a caret, the title and a count, which folds and unfolds the group on click or Enter. Whatever is
 * appended after (bulk actions) keeps its clicks to itself. `shown` is the count after the filter, `total` before it.
 */
export function groupHeading(ctx: GitViewContext, group: GitGroup, title: string, shown: number, total: number): HTMLHeadingElement {
  const folded = ctx.folded.has(group);
  const heading = el('h3', '', folded ? 'folded' : '');
  heading.dataset.flip = `git:${group}`;
  heading.tabIndex = 0;
  heading.setAttribute('role', 'button');
  heading.setAttribute('aria-expanded', String(!folded));
  heading.append(caret(!folded), el('span', title, 'group-title'), el('span', shown === total ? String(total) : `${shown} of ${total}`, 'count'));
  heading.addEventListener('click', (event) => {
    if ((event.target as Element).closest('.git-bulk')) return;
    toggleFold(ctx, group);
  });
  heading.addEventListener('keydown', (event) => {
    if (event.target !== heading || (event.key !== 'Enter' && event.key !== ' ')) return;
    event.preventDefault();
    toggleFold(ctx, group);
  });
  return heading;
}

/** Whether `text` matches the pane's filter; everything does when there is none. */
export const matchesFilter = (ctx: GitViewContext, text: string): boolean => !ctx.filter || fuzzyScore(ctx.filter, text) !== null;
