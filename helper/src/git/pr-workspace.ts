import type { ReviewRequest } from '../../../shared/protocol/pull-requests';
import { isDirectory } from '../platform/config';
import type { NewWorkspace } from '../store/workspace-store';

const PR_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)$/;

export function isPullRequestUrl(url: string): boolean {
  return PR_URL.test(url);
}

export interface PrWorkspaceOptions {
  reviews: readonly ReviewRequest[];
  repoDirs: Record<string, string>;
  defaultCwd: string;
}

/**
 * The workspace a loop run for a PR gets: as `prWorkspace`, but only for a repo with a folder in `repoDirs`, since a
 * trigger can come from anyone who posts a link where a watcher reads.
 */
export function prRunWorkspace(url: string, options: PrWorkspaceOptions): { name: string; cwd: string; pr: string; url: string; ticket: string | null } {
  const match = url.match(PR_URL);
  if (!match) throw new Error(`${url} is not a GitHub pull request link.`);
  const repo = `${match[1]}/${match[2]}`;
  const dir = options.repoDirs[repo];
  if (!dir || !isDirectory(dir)) throw new Error(`${repo} has no folder in repoDirs, so a run for its pull requests has nowhere to start.`);
  const base = prWorkspace(url, options);
  return { name: base.name, cwd: dir, pr: url, url, ticket: base.ticket ?? null };
}

/** A PR's workspace is named `repo#number`, opens at the PR, and starts in the repo's mapped directory. */
export function prWorkspace(url: string, { reviews, repoDirs, defaultCwd }: PrWorkspaceOptions): NewWorkspace {
  const match = url.match(PR_URL);
  if (!match) throw new Error(`not a GitHub pull request url: ${url}`);
  const [, owner, repo, number] = match;
  const dir = repoDirs[`${owner}/${repo}`];
  return {
    name: `${repo}#${number}`,
    ticket: reviews.find((r) => r.url === url)?.ticket ?? null,
    cwd: dir && isDirectory(dir) ? dir : defaultCwd,
    url,
    pr: url,
  };
}
