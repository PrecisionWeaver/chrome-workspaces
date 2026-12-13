import type { ControlToHelper } from '../../../shared/protocol/protocol';
import type { Workspace } from '../../../shared/protocol/workspace';
import { similarity } from '../../../shared/workspaces/pairing';
import { showsPage } from '../../../shared/workspaces/tab-urls';
import { takeReviewTab } from './tabs';

type Bounds = Pick<chrome.windows.Window, 'left' | 'top' | 'width' | 'height'>;
/** How much of a workspace's tabs a group must share for the workspace to take it; the same bar as re-pairing after a restart. */
const ADOPT_THRESHOLD = 0.5;

type SharedSize = { maximized: true } | Bounds;

/** Whichever workspace window was last moved, resized or maximized sets the size new windows open at. */
export function recordSharedSize(window: chrome.windows.Window): void {
  if (window.type !== 'normal') return;
  let sharedSize: SharedSize;
  if (window.state === 'maximized') sharedSize = { maximized: true };
  else if (window.state === 'normal') sharedSize = { left: window.left, top: window.top, width: window.width, height: window.height };
  else return;
  // Stored rather than held in memory because the service worker can be stopped at any time.
  void chrome.storage.local.set({ sharedSize });
}

async function sizeOptions(): Promise<chrome.windows.UpdateInfo> {
  const { sharedSize } = (await chrome.storage.local.get('sharedSize')) as { sharedSize?: SharedSize };
  if (!sharedSize) return {};
  return 'maximized' in sharedSize ? { state: 'maximized' } : { state: 'normal', ...sharedSize };
}

/**
 * Chrome rejects bounds that are mostly off screen, e.g. a shared position recorded on a display
 * that has since been disconnected. Then the size alone is kept, and failing that, nothing.
 */
async function updateWindow(windowId: number, options: chrome.windows.UpdateInfo): Promise<void> {
  const { left, top, ...sizeOnly } = options;
  const { width, height, state, ...rest } = sizeOnly;
  for (const attempt of [options, sizeOnly, rest]) {
    try {
      await chrome.windows.update(windowId, attempt);
      return;
    } catch {
      // Falls through to the next, smaller attempt.
    }
  }
}

async function windowExists(windowId: number): Promise<boolean> {
  try {
    await chrome.windows.get(windowId);
    return true;
  } catch {
    return false;
  }
}

/** A workspace the helper made, from a loop, a trigger or the API, that nobody has opened yet: no window, and no tabs seen. */
const neverOpened = (workspace: Workspace): boolean => workspace.windowId === null && workspace.lastTabUrls.length === 0;

/**
 * Brings the workspace's window forward as sized, and its tab group if it has one. One with no window reopens as a
 * window of its own if that is what it was; one that was a tab group joins the window other groups share, else the
 * focused one; one that has never been opened joins the focused window, the one it was clicked from. Returns its window id.
 */
export async function switchTo(
  workspace: Workspace,
  send: (message: ControlToHelper) => boolean,
  all: readonly Workspace[] = [workspace],
): Promise<number | undefined> {
  if (workspace.windowId !== null && (await windowExists(workspace.windowId))) {
    await chrome.windows.update(workspace.windowId, { focused: true });
    const groupId = workspace.groupId ?? (await adoptGroup(workspace, send, all));
    if (groupId !== null) await focusGroup(groupId);
    if (all.some((other) => other.id !== workspace.id && other.windowId === workspace.windowId)) await showOnly(workspace.windowId, groupId);
    return workspace.windowId;
  }
  const host = workspace.grouped ? await groupHost(all) : neverOpened(workspace) ? await focusedWindow() : undefined;
  if (host === undefined) return openWindow(workspace, send);
  send({ type: 'pair', id: workspace.id, windowId: host });
  await createGroup({ ...workspace, windowId: host }, send);
  return host;
}

/**
 * Where a workspace that was a tab group goes once its window is gone, e.g. after a Chrome restart:
 * the window another workspace already shares as groups, else the focused one.
 */
async function groupHost(all: readonly Workspace[]): Promise<number | undefined> {
  for (const other of all) if (other.groupId !== null && other.windowId !== null && (await windowExists(other.windowId))) return other.windowId;
  return focusedWindow();
}

/** The window in front, where a click in the panel came from. */
async function focusedWindow(): Promise<number | undefined> {
  try {
    const focused = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
    return focused.id;
  } catch {
    return undefined;
  }
}

/**
 * A workspace sharing a window without a group of its own, e.g. one restored or merged in, takes
 * the group there that no workspace claims and that holds its tabs. Returns the group, if any.
 */
async function adoptGroup(workspace: Workspace, send: (message: ControlToHelper) => boolean, all: readonly Workspace[]): Promise<number | null> {
  if (workspace.windowId === null || workspace.lastTabUrls.length === 0) return null;
  if (!all.some((other) => other.id !== workspace.id && other.windowId === workspace.windowId)) return null;
  try {
    const claimed = new Set(all.flatMap((other) => (other.groupId === null ? [] : [other.groupId])));
    const tabs = await chrome.tabs.query({ windowId: workspace.windowId });
    let best: { id: number; score: number } | null = null;
    for (const group of await chrome.tabGroups.query({ windowId: workspace.windowId })) {
      if (claimed.has(group.id)) continue;
      const urls = tabs.flatMap((tab) => (tab.groupId === group.id && tab.url ? [tab.url] : []));
      const score = similarity(workspace.lastTabUrls, urls);
      if (score >= ADOPT_THRESHOLD && score > (best?.score ?? 0)) best = { id: group.id, score };
    }
    if (!best) return null;
    send({ type: 'pair', id: workspace.id, windowId: workspace.windowId, groupId: best.id });
    return best.id;
  } catch {
    return null;
  }
}

export async function openWindow(workspace: Workspace, send: (message: ControlToHelper) => boolean): Promise<number | undefined> {
  const size = await sizeOptions();
  const urls = workspace.lastTabUrls.length ? workspace.lastTabUrls : workspace.url ? [workspace.url] : [];
  // The PR tab its review request opened leads the new window, in place of a second copy.
  const taken = await takeReviewTab(workspace.pr);
  const rest = taken ? urls.filter((url) => !showsPage(url, workspace.pr!)) : urls;
  const created = await chrome.windows.create(taken ? { tabId: taken.id, focused: true } : { url: urls.length ? urls : undefined, focused: true });
  if (created?.id === undefined) return undefined;
  if (taken) for (const url of rest) await chrome.tabs.create({ windowId: created.id, url, active: false });
  await updateWindow(created.id, size);
  send({ type: 'pair', id: workspace.id, windowId: created.id });
  return created.id;
}

/** Expands the group and activates the tab last used in it. */
async function focusGroup(groupId: number): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({ groupId });
    const tab = tabs.find((t) => t.active) ?? [...tabs].sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0];
    await chrome.tabGroups.update(groupId, { collapsed: false });
    if (tab?.id !== undefined) await chrome.tabs.update(tab.id, { active: true });
  } catch {
    // The group closed; its removal unpairs it.
  }
}

/** Opens the workspace's tabs as a titled tab group in its window. */
export async function createGroup(workspace: Workspace, send: (message: ControlToHelper) => boolean): Promise<void> {
  if (workspace.windowId === null || !(await windowExists(workspace.windowId))) return;
  const urls: (string | undefined)[] = workspace.lastTabUrls.length ? workspace.lastTabUrls : [workspace.url ?? undefined];
  // The PR tab its review request opened, often in the group next door, moves in rather than staying behind as a duplicate.
  let taken = await takeReviewTab(workspace.pr);
  const tabIds: number[] = [];
  for (const [index, url] of urls.entries()) {
    if (taken?.id !== undefined && url && showsPage(url, workspace.pr!)) {
      await chrome.tabs.move(taken.id, { windowId: workspace.windowId, index: -1 });
      if (index === 0) await chrome.tabs.update(taken.id, { active: true });
      tabIds.push(taken.id);
      taken = undefined;
      continue;
    }
    const tab = await chrome.tabs.create({ windowId: workspace.windowId, url, active: index === 0 });
    if (tab.id !== undefined) tabIds.push(tab.id);
  }
  if (tabIds.length === 0) return;
  const groupId = await chrome.tabs.group({ tabIds: tabIds as [number, ...number[]] });
  await chrome.tabGroups.update(groupId, {
    title: workspace.name,
    collapsed: false,
    ...(workspace.color ? { color: workspace.color as chrome.tabGroups.Color } : {}),
  });
  send({ type: 'pair', id: workspace.id, windowId: workspace.windowId, groupId });
  await showOnly(workspace.windowId, groupId);
}

/**
 * Collapses every tab group in the window but the workspace's own, so a shared window shows one
 * workspace at a time. Groups can be expanded again by hand; this runs when the workspace changes.
 * A workspace with no group stays on a tab outside the groups, and nothing collapses if there is none.
 */
export async function showOnly(windowId: number, groupId: number | null): Promise<void> {
  try {
    if (groupId === null) {
      const tabs = await chrome.tabs.query({ windowId });
      if (tabs.some((tab) => tab.active && tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE)) {
        const ungrouped = tabs
          .filter((tab) => tab.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE)
          .sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0];
        if (ungrouped?.id === undefined) return;
        await chrome.tabs.update(ungrouped.id, { active: true });
      }
    }
    for (const group of await chrome.tabGroups.query({ windowId })) {
      if (group.id !== groupId && !group.collapsed) await chrome.tabGroups.update(group.id, { collapsed: true });
    }
  } catch {
    // A group or tab closed mid-way; the next switch tidies up.
  }
}
