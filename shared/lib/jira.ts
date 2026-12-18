const TICKET_KEY = /^[A-Z][A-Z0-9]*-\d+$/;

/** A Jira site's address as configured, kept only if it is a plain https origin; anything else is null. */
export function normalizeJiraBase(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

/** The first ticket key in `text`, upper-cased, so `quest proj-123` finds `PROJ-123`; null when there is none. */
export function findTicketKey(text: string): string | null {
  const found = /(?:^|[^\w./-])([a-z][a-z0-9]*-\d+)(?![\w-])/i.exec(text);
  return found ? found[1].toUpperCase() : null;
}

/** The ticket key a workspace's name starts with, as `PROJ-123` or `PROJ-123 fix login`; null otherwise. Upper case only, so `app-2` is not one. */
export function nameTicket(name: string): string | null {
  return /^([A-Z][A-Z0-9]*-\d+)(?![\w-])/.exec(name.trim())?.[1] ?? null;
}

/** The address of a ticket on the configured site, or null with no site or a key that is not a ticket key. */
export function ticketUrl(base: string | null, ticket: string | null): string | null {
  if (!base || !ticket || !TICKET_KEY.test(ticket)) return null;
  return `${base}/browse/${ticket}`;
}
