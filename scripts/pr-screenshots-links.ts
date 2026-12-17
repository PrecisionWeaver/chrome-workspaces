import { basename } from 'node:path';

/** The branch that holds every pull request's screenshots, one folder per pull request; nothing merges it. */
export const SCREENSHOTS_BRANCH = 'pr-screenshots';

const IMAGE = /\.(png|jpe?g|gif|webp)$/i;

/** The pull request number and the images from `npm run pr-screenshots -- <pr> <image>...`, or why they will not do. */
export function parseArgs(args: readonly string[]): { pr: number; files: string[] } | { error: string } {
  const [first, ...files] = args;
  const pr = Number(first);
  if (!Number.isInteger(pr) || pr <= 0 || files.length === 0) return { error: 'usage: npm run pr-screenshots -- <pr-number> <image>...' };
  const odd = files.filter((file) => !IMAGE.test(file));
  if (odd.length) return { error: `Not an image: ${odd.join(', ')}` };
  const names = files.map((file) => basename(file));
  const twice = names.filter((name, i) => names.indexOf(name) !== i);
  if (twice.length) return { error: `Two files are named ${twice[0]}; rename one.` };
  return { pr, files };
}

/** Where an image goes on the screenshots branch: its pull request's folder, by its own name. */
export const pathOnBranch = (pr: number, file: string): string => `${pr}/${basename(file)}`;

/**
 * The Markdown that shows each image in a pull request body. Each link names the commit, not the branch, so a later
 * upload for the same pull request never changes what an older description shows. The alt text is the file's name
 * without its extension, with dashes as spaces.
 */
export function markdownFor(repo: string, commit: string, paths: readonly string[]): string {
  return paths
    .map((path) => {
      const alt = basename(path).replace(IMAGE, '').replace(/[-_]+/g, ' ');
      return `![${alt}](https://raw.githubusercontent.com/${repo}/${commit}/${path})`;
    })
    .join('\n');
}
