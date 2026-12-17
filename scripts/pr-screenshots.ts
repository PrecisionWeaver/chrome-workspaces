import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { markdownFor, parseArgs, pathOnBranch, SCREENSHOTS_BRANCH } from './pr-screenshots-links';

// Puts screenshots where a pull request body can show them: a commit on the pr-screenshots branch, in a folder for the
// pull request, made with git's plumbing so the working tree, the index and the branch checked out are left alone.
// Prints the Markdown to paste under the description's Screenshots heading (see docs/development.md).

const parsed = parseArgs(process.argv.slice(2));
if ('error' in parsed) {
  console.error(parsed.error);
  process.exit(1);
}
const { pr, files } = parsed;

const scratch = mkdtempSync(join(tmpdir(), 'pr-screenshots-'));
// A throwaway index, so the commit is built beside the checkout rather than in it.
const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index') };
const git = (args: string[]): string => execFileSync('git', args, { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'inherit'] }).trim();

try {
  const repo = execFileSync('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], { encoding: 'utf8' }).trim();
  let parent = '';
  try {
    git(['fetch', '--quiet', 'origin', SCREENSHOTS_BRANCH]);
    parent = git(['rev-parse', 'FETCH_HEAD']);
  } catch {
    // The first upload makes the branch.
  }
  git(parent ? ['read-tree', parent] : ['read-tree', '--empty']);
  const paths = files.map((file) => {
    const path = pathOnBranch(pr, file);
    git(['update-index', '--add', '--cacheinfo', `100644,${git(['hash-object', '-w', file])},${path}`]);
    return path;
  });
  const tree = git(['write-tree']);
  const commit = git(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', `Screenshots for #${pr}`]);
  git(['push', '--quiet', 'origin', `${commit}:refs/heads/${SCREENSHOTS_BRANCH}`]);
  console.log(markdownFor(repo, commit, paths));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
