import { type ControlToHelper, MAX_TAB_URLS } from '../protocol/protocol';
import type { Workspace } from '../protocol/workspace';

export type CreateRequest = Extract<ControlToHelper, { type: 'create' }>;

/** The longest name the helper accepts. */
const MAX_NAME = 80;

/** A name for a copy: "<name> 2", or one more than the number the name already ends in, then the next free one, cut short enough for the helper to take. */
export function duplicateName(name: string, existing: Iterable<string>): string {
  const taken = new Set(existing);
  const trimmed = name.trim();
  const numbered = /^(.*\S)\s+(\d+)$/.exec(trimmed);
  const base = numbered ? numbered[1] : trimmed;
  for (let n = numbered ? Number(numbered[2]) + 1 : 2; ; n++) {
    const suffix = ` ${n}`;
    const candidate = `${base.slice(0, MAX_NAME - suffix.length).trimEnd()}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * The request that makes a copy of a workspace: its directory, model, Code Mode, color and open tabs, as a new claude session
 * (not a fork of the conversation). It joins the source's window as a tab group beside it; a source with no window
 * gives the copy a window of its own.
 */
export function duplicateRequest(source: Workspace, name: string): CreateRequest {
  // Only web pages can be reopened (not chrome:// pages, say), and the helper takes a limited number.
  const urls = source.lastTabUrls.filter((url) => /^https?:\/\//i.test(url)).slice(0, MAX_TAB_URLS);
  return {
    type: 'create',
    name,
    windowId: source.windowId,
    ...(source.windowId === null ? {} : { group: true }),
    cwd: source.cwd,
    ...(urls.length ? { urls } : {}),
    ...(source.model ? { model: source.model } : {}),
    ...(source.codeMode === null ? {} : { codeMode: source.codeMode }),
    ...(source.remote ? { remote: true } : {}),
    ...(source.color ? { color: source.color } : {}),
  };
}

/** A copy that was asked for and has not appeared yet. */
export interface PendingDuplicate {
  sourceId: string;
  name: string;
  /** Where the copy goes once it exists: beside the original in the layout the request came from, or into the grid window. */
  target: 'here' | 'grid';
  /** The workspaces there were when it was asked for, so only a newer one can be the copy. */
  known: ReadonlySet<string>;
}

/** The workspace that is the copy asked for, once the helper lists it; undefined until then. */
export function findDuplicate(pending: PendingDuplicate, workspaces: readonly Workspace[]): Workspace | undefined {
  return workspaces.find((ws) => !pending.known.has(ws.id) && ws.name === pending.name);
}
