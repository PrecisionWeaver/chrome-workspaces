// Used by the extension bundle — keep this free of Node imports.

export interface PromptValues {
  prUrl: string | null;
  ticket: string | null;
}

/** A pull request link whose number is still a placeholder, e.g. `https://github.com/acme/web-app/pull/XXXX`. */
const PLACEHOLDER_PR_LINK = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/X{2,}(?![\w-])/g;

/** Fills standalone `PR-URL`, a PR link ending `/pull/XXXX`, and `<PROJECT>-XXX` (e.g. `PROJ-XXX`) when known; every other placeholder is left for the user to edit. */
export function fillPrompt(text: string, { prUrl, ticket }: PromptValues): string {
  let filled = text;
  if (prUrl) filled = filled.replace(PLACEHOLDER_PR_LINK, () => prUrl).replace(/PR-URL(?![\w-])/g, () => prUrl);
  if (ticket) filled = filled.replace(/\b[A-Z][A-Z0-9]*-XXX(?![\w-])/g, () => ticket);
  return filled;
}

/**
 * A slash command as it is pasted: `/name ` and, when its first argument asks for a ticket (`<TICKET>`) or a pull request
 * link (`<PR#|URL>`) and the workspace has one, that, so `/quest` arrives as `/quest PROJ-123`.
 */
export function commandText(name: string, argumentHint: string, { prUrl, ticket }: PromptValues): string {
  const first = argumentHint.match(/^\s*<([^>]*)>/)?.[1] ?? '';
  const value = /TICKET/i.test(first) ? ticket : /URL/i.test(first) ? prUrl : null;
  return value ? `/${name} ${value}` : `/${name} `;
}
