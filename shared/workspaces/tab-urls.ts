import { MAX_URL_LENGTH } from '../protocol/protocol';

/** The pages among some tabs that can be opened again: web pages (not chrome:// ones, say), with an address the helper takes. */
export const webPages = (urls: readonly (string | undefined)[]): string[] =>
  urls.filter((url): url is string => url !== undefined && url.length <= MAX_URL_LENGTH && /^https?:\/\//i.test(url));

/** One URL per line (or space); a bare domain gets https://. Returns the bad entries, if any, instead of urls. */
export function parseTabUrls(text: string): { urls: string[]; invalid: string[] } {
  const urls: string[] = [];
  const invalid: string[] = [];
  for (const entry of text.split(/\s+/).filter(Boolean)) {
    const candidate = /^[a-z][a-z\d+.-]*:\/\//i.test(entry) ? entry : `https://${entry}`;
    try {
      const url = new URL(candidate);
      if (webPages([url.href]).length > 0) urls.push(url.href);
      else invalid.push(entry);
    } catch {
      invalid.push(entry);
    }
  }
  return { urls, invalid };
}

/** Origin and path, so a trailing slash, query or fragment does not make the same page look new. */
function normalize(url: string): string {
  try {
    const { origin, pathname } = new URL(url);
    return origin + pathname.replace(/\/$/, '');
  } catch {
    return url;
  }
}

/** A tab on the page, or on a page beneath it: a PR's `/files` tab counts as the PR. */
export function showsPage(tabUrl: string | undefined, url: string): boolean {
  if (!tabUrl) return false;
  const tab = normalize(tabUrl);
  const page = normalize(url);
  return tab === page || tab.startsWith(`${page}/`);
}
