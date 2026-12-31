import { SearchAddon } from '@xterm/addon-search';
import { onFocusCommand } from './panel/focus-command';
import { ticketUrl } from '../../shared/lib/jira';
import type { ControlToClient } from '../../shared/protocol/protocol';
import type { Workspace } from '../../shared/protocol/workspace';
import { statusLabel } from '../../shared/workspaces/attention';
import type { ReviewRequest } from '../../shared/protocol/pull-requests';
import { createActivitySection } from './activity/activity-section';
import { followAppearance } from './app/appearance';
import { connectControl } from './app/helper-client';
import { loadSelection, onSelectionChange, select } from './background/selection';
import { noteReviewTab, openInWorkspace } from './background/tabs';
import { switchTo } from './background/windows';
import { createCreateView } from './create/create-view';
import { createLoopStrip } from './loops/loop-strip';
import { createLoopsView } from './loops/loops-view';
import { attachFileDrop } from './create/file-drop';
import { createSessionAttachment } from './panel/attach';
import { createConversationSearch } from './panel/conversation-search';
import { createMessageHandler } from './panel/messages';
import { createNotices } from './panel/notices';
import { createNotificationsToggle } from './panel/notifications-toggle';
import { attachWorkspaceDrop, createPanelTiling } from './panel/panel-tiling';
import { createPaletteItems, ticketLoopItems } from './panel/palette-items';
import { createPicker } from './panel/picker';
import { createPanelState } from './panel/state';
import { openPopout } from './popout/popout-window';
import { createReplyRow } from './replies/reply-row';
import { createSettingsView } from './settings/settings-view';
import { createFileTree } from './source-control/file-tree-view';
import { createGitView } from './source-control/git-view';
import { createLauncher } from './source-control/launcher';
import { followFootHeight } from './terminal/foot-height';
import { followInputBox, readInputBox } from './terminal/input-box';
import { createTerminalSearch } from './terminal/terminal-search';
import { createSessionTerminal, shiftEnterNewline } from './terminal/terminal-session';
import { terminalTheme } from './terminal/terminal-theme';
import { createToolView } from './terminal/tool-view';
import { followTabZoom } from './terminal/zoom';
import { $, installHoverTips, isShortcut } from './ui/dom';
import { collapsible } from './ui/collapsible';
import { createPalette } from './ui/palette';
import { makeSectionsReorderable } from './ui/section-order';
import { makeSectionsResizable } from './ui/sections';
import { toast } from './ui/toast';
import { createListResizer } from './workspace-list/list-resizer';
import { installRailPeek } from './workspace-list/rail-peek';
import { createWorkspaceList } from './workspace-list/workspace-list';
import { setLinkOpener } from './ui/open-link';

const newButton = $<HTMLButtonElement>('new');
const pickerEl = $<HTMLElement>('picker');
const terminalEl = $<HTMLDivElement>('terminal');

const state = createPanelState();
const notices = createNotices(() => control.reconnect());
// Something the panel was asked to do that did not happen: a message not sent, a workspace not made, a file not added.
const failed = (text: string) => toast(text, { kind: 'bad' });

const terminal = createSessionTerminal((message) => session.send(message));
const { term } = terminal;
const search = new SearchAddon();
term.loadAddon(search);
terminal.open(terminalEl);
followFootHeight(term);
const finder = createTerminalSearch(search, () => term.focus());
const session = createSessionAttachment({ terminal, terminalEl, windowId: () => state.windowId, showNotice: failed });

followAppearance((theme) => {
  term.options.theme = terminalTheme(theme);
  tools.setTheme(terminalTheme(theme));
  tiling.setTheme(terminalTheme(theme));
});

// The views the handler routes to are built below, with the connection's own send.
let handleMessage: (message: ControlToClient) => void = () => {};
const control = connectControl(
  (message) => handleMessage(message),
  (connected) => {
    loopsView.setConnected(connected);
    replyRow.setConnected(connected);
    if (!connected) return notices.showOffline();
    notices.clear();
    // The system snapshot fills the usage in the list header and the gear's warning; asked for here, on every connect,
    // because a request sent before the socket opens, or while the helper restarts, is dropped.
    control.send({ type: 'system' });
    // The palette offers the saved prompts, so they are wanted before New workspace first asks for them.
    control.send({ type: 'listPrompts' });
    control.send({ type: 'listLoops' });
    const shown = state.current();
    if (shown) control.send({ type: 'listCommands', id: shown.id });
    activity.reconnected();
  },
);
const send = control.send.bind(control);
const replyRow = createReplyRow({ send, readBox: () => readInputBox(term), focusTerminal: () => term.focus(), showNotice: failed });
followInputBox(term, replyRow.setBox);
const here = () => ({ windowId: state.windowId, workspace: state.current() });
// Links from the panel (terminal, PR chip, ticket) open in the workspace in view, in its tab group, rather than in a tab of their own.
setLinkOpener((url) => void openInWorkspace(here().workspace, here().windowId, url));

// ---- tiled workspaces ----

const tilesEl = $<HTMLDivElement>('tiles');
const { tiling, duplicateWorkspace, showBeside, showShell, openInGrid } = createPanelTiling({
  container: tilesEl,
  main: $<HTMLElement>('main'),
  state,
  send,
  notice: (text) => toast(text),
  render,
  showShellAlone: (ws) => tools.showShell(ws),
});
// Review requests start a workspace through the same new-workspace view as the + button.
/** Opens the new-workspace view for a review request, and its PR in a normal tab outside the current workspace's group. */
function startReview(review: ReviewRequest): void {
  creator.show(review);
  // The PR is what you came to look at, so it opens once, as a plain tab beside the current workspace's group rather than in it.
  // A tab opened here moves to the PR's workspace when one is made from this view.
  const { windowId, workspace } = here();
  void openInWorkspace(workspace?.groupId == null ? workspace : undefined, windowId, review.url).then((tabId) => {
    if (tabId !== undefined) void noteReviewTab(review.url, tabId);
  });
}

const launcher = createLauncher({
  send,
  create: startReview,
  closeCreate: () => creator.close(),
  selectedUrl: () => creator.review?.url ?? null,
  openWorkspace,
});
const creator = createCreateView({
  send,
  onToggle() {
    if (creator.isOpen) closeOthers(creator);
    render();
  },
  here,
  ticketLink: (ticket) => ticketUrl(state.jiraBase, ticket),
});
const git = createGitView({
  send,
  status: (id) => state.statuses[id] ?? null,
  waiting: (id) => state.waiting[id] ?? null,
  archive: (id) => send({ type: 'remove', id }),
  onToggle() {
    if (git.isOpen) closeOthers(git);
    render();
  },
  onTabs: (open, active) => files.setOpen(open, active),
});
const files = createFileTree({ send, open: (path, pin) => git.openFile(path, pin) });
installHoverTips();

const settings = createSettingsView({
  send,
  onToggle() {
    if (settings.isOpen) closeOthers(settings);
    render();
  },
});
const loopsView = createLoopsView({
  send,
  prompts: () => state.prompts,
  runs: () => state.loopRuns,
  workspaceName: (id) => state.workspaces.find((ws) => ws.id === id)?.name ?? null,
  workspaces: () => state.workspaces,
  statusOf: (id) => statusLabel(state.statuses[id], state.waiting[id]),
  open: (id) => {
    const ws = state.workspaces.find((other) => other.id === id);
    if (!ws) return;
    loopsView.close();
    openWorkspace(ws);
  },
  archived: (id) => state.history.find((entry) => entry.workspaceId === id) ?? null,
  restore: (entry, sessionId) => {
    loopsView.close();
    workspaceList.restore(entry, sessionId);
  },
  onToggle() {
    if (loopsView.isOpen) closeOthers(loopsView);
    render();
  },
});
const tools = createToolView({
  onToggle() {
    if (tools.isOpen) closeOthers(tools);
    render();
  },
});
// The views that cover the terminal; one is open at a time.
const overlays = [creator, git, settings, tools, loopsView];
function closeOthers(open: (typeof overlays)[number]): void {
  for (const view of overlays) if (view !== open) view.close();
}
const activity = createActivitySection({ send });
const loopStrip = createLoopStrip({ send, run: (id) => state.loopRuns[id] });
for (const [id, tool] of [
  ['monitor-open', 'monitor'],
  ['shell-open', 'shell'],
] as const) {
  $<HTMLButtonElement>(id).addEventListener('click', () => (tools.current === tool ? tools.close() : tools.show(tool)));
}
$<HTMLButtonElement>('settings-open').addEventListener('click', () => (settings.isOpen ? settings.close() : settings.show()));
$<HTMLButtonElement>('loops-open').addEventListener('click', () => (loopsView.isOpen ? loopsView.close() : loopsView.show()));

void loadSelection().then((loaded) => {
  state.selection = loaded;
  render();
});
onSelectionChange((changed) => {
  state.selection = changed;
  render();
});
chrome.tabs.onActivated.addListener(({ windowId }) => windowId === state.windowId && void state.followActiveTab());

// ---- list ----

// The workspace the last render showed; the views over the terminal belong to it.
let shownId: string | undefined;
// Whether a view covered the terminal at the last render.
let overlayShown = false;

function render(): void {
  workspaceList.render();
  settings.setWorkspaces(state.workspaces);
  launcher.renderReviews(state.reviews, state.workspaces);
  const workspace = state.current();
  // The panes shown are those of the group the workspace in view is in.
  if (workspace) tiling.activate(workspace.id);
  // Picking a workspace that has a pane moves focus to it. Only a new selection does, so a pane focused for a workspace in another window keeps it.
  if (workspace && workspace.id !== shownId && tiling.tiled) tiling.select(workspace.id);
  // The panes show while the workspace in view has one; picking another shows that workspace on its own, and the panes return with their next pick.
  const tiled = tiling.tiled && workspace !== undefined && tiling.has(workspace.id);
  // The palette reads them when it opens, so they are fetched as soon as a workspace is shown.
  if (workspace && workspace.id !== shownId) send({ type: 'listCommands', id: workspace.id });
  // Switching workspaces returns to the terminal: the new-workspace, review and diff views are left behind.
  if (shownId !== undefined && workspace?.id !== shownId) {
    shownId = workspace?.id;
    for (const view of overlays) view.close();
  }
  shownId = workspace?.id;
  git.setWorkspace(workspace);
  git.renderStatus();
  files.setWorkspace(workspace);
  activity.setWorkspace(workspace);
  const overlay = creator.isOpen || git.isOpen || settings.isOpen || tools.isOpen || loopsView.isOpen;
  // The button that opened a view stays lit while it is open.
  for (const [id, open] of [
    ['new', creator.isOpen],
    ['shell-open', tools.current === 'shell'],
    ['monitor-open', tools.current === 'monitor'],
    ['loops-open', loopsView.isOpen],
    ['settings-open', settings.isOpen],
  ] as const) {
    $<HTMLButtonElement>(id).setAttribute('aria-pressed', String(open));
  }
  // Closing a view over the terminal hands the keyboard back to claude.
  const closed = overlayShown && !overlay;
  overlayShown = overlay;
  pickerEl.hidden = overlay || workspace !== undefined || tiled;
  terminalEl.hidden = overlay || workspace === undefined || tiled;
  tilesEl.hidden = overlay || !tiled;
  // The strip belongs to the one terminal: it shows the run of the workspace that terminal is on.
  loopStrip.render(terminalEl.hidden ? undefined : workspace);
  const replying = terminalEl.hidden ? undefined : workspace;
  replyRow.render(replying, replying && state.statuses[replying.id], replying && state.waiting[replying.id]);
  if (closed && !terminalEl.hidden) term.focus();
  if (closed && !tilesEl.hidden) tiling.focusTerminal();
  // Panes attach to their own sessions, so the panel's single terminal lets go of its: two views of one session would fight over its size.
  if (tiled) session.detach();
  else if (workspace) session.attach(workspace);
  else {
    session.detach();
    if (!overlay) void picker.render();
  }
  tiling.render(tiled);
}

// Beside its claude in a split, as another workspace would be; one in another window opens in the tool view.
const openShell = (ws: Workspace): void => void (showShell(ws) || tools.showShell(ws));

const workspaceList = createWorkspaceList({
  send,
  state: () => state,
  current: () => state.current(),
  windowId: () => state.windowId,
  ticketLink: (ticket) => ticketUrl(state.jiraBase, ticket),
  open: openWorkspace,
  openShell,
  popOut: (ws) => void openPopout(ws.id),
  duplicate: duplicateWorkspace,
  showBeside,
  onReselect: () => {
    creator.close();
    git.close();
  },
  reorder: (next) => {
    state.workspaces = next;
  },
});

function openWorkspace(ws: Workspace): void {
  // Opening a panel needs a user gesture, so do it before anything awaits.
  if (ws.windowId !== null) chrome.sidePanel.open({ windowId: ws.windowId }).catch(() => {});
  void select(ws);
  void switchTo(ws, send, state.workspaces);
}

newButton.addEventListener('click', () => (creator.isOpen ? creator.close() : creator.show()));

collapsible({
  section: document.body,
  toggle: $<HTMLButtonElement>('collapse'),
  storageKey: 'listCollapsed',
  onChange: session.fit,
  animate: installRailPeek($<HTMLElement>('list')),
});

const listResizer = createListResizer($<HTMLDivElement>('list-resizer'), session.fit);

void chrome.storage.local.get('listWidth').then(({ listWidth }) => {
  if (typeof listWidth === 'number') listResizer.setWidth(listWidth);
  session.fit();
});

// ---- unpaired window ----

const picker = createPicker({ state, send });

// ---- terminal ----

attachFileDrop(terminalEl, {
  send: (name, data) => session.send({ type: 'file', name, data }),
  notice: failed,
});

// Dragging a workspace from the list onto the terminal shows it beside the one in view.
attachWorkspaceDrop(terminalEl, () => state.workspaces, showBeside);

term.attachCustomKeyEventHandler((event) => {
  // ⌘K / Ctrl+K is the palette's, even while the terminal has focus: the terminal ignores it, and the
  // same keypress then reaches the page-level handler below, which opens the palette. Opening it here as
  // well would open and immediately close it, so this only declines the key.
  if (isShortcut(event, 'k')) return false;
  // ⌘F / Ctrl+F likewise belongs to the find box.
  if (isShortcut(event, 'f')) return false;
  // ⌘I / Ctrl+I focuses the terminal, which the terminal would otherwise read as a Tab.
  if (isShortcut(event, 'i')) return false;
  return shiftEnterNewline(event, session.send);
});

new ResizeObserver(session.fit).observe(terminalEl);
// A pop-out can show the same session at another size; the last view in use sets the terminal's.
window.addEventListener('focus', session.fit);

// The palette is made below; its answers arrive only after it has been opened and typed in.
const conversations = createConversationSearch({
  send,
  show: (query, found) => palette.showGroup('Conversations', query, found),
  state,
  openWorkspace,
  restore: workspaceList.restore,
});

handleMessage = createMessageHandler({
  state,
  views: { creator, git, files, settings, activity, workspaceList, loopsView, conversations, replyRow },
  session,
  tiling,
  showNotice: failed,
  render,
});

// Usage and resource warnings are checked every 15 seconds while the panel is open, so the header and the
// gear stay current; Settings itself polls faster while it is showing.
setInterval(() => {
  if (document.visibilityState === 'visible' && !settings.isOpen) send({ type: 'system' });
}, 15_000);

const notifications = createNotificationsToggle($<HTMLButtonElement>('notifications-toggle'));
const palette = createPalette(
  createPaletteItems({
    state,
    send,
    creator,
    tools,
    activity,
    settings,
    notifications,
    loopsView,
    git,
    workspaceList,
    openWorkspace,
    duplicate: duplicateWorkspace,
    openGrid: openInGrid,
    openShell,
    startReview,
  }),
  () => (tilesEl.hidden ? (terminalEl.hidden ? undefined : term.focus()) : tiling.focusTerminal()),
  conversations.query,
  (query) => ticketLoopItems(state, creator, query),
);
// Outside the terminal the same shortcut works anywhere in the panel.
document.addEventListener('keydown', (event) => {
  if (isShortcut(event, 'k')) {
    event.preventDefault();
    if (palette.isOpen) palette.close();
    else palette.open();
  }
  if (isShortcut(event, 'f') && !terminalEl.hidden) {
    event.preventDefault();
    finder.open();
  }
  // Back to typing to claude, from wherever in the panel focus has wandered.
  if (isShortcut(event, 'i') && !terminalEl.hidden) {
    event.preventDefault();
    term.focus();
  }
  if (isShortcut(event, 'i') && !tilesEl.hidden) {
    event.preventDefault();
    tiling.focusTerminal();
  }
});

// From the page, straight after switching to Chrome, or after a switch shortcut: the terminal when it is showing, else the workspace list.
onFocusCommand(
  () => state.windowId,
  () => {
    if (!tilesEl.hidden) tiling.focusTerminal();
    else if (terminalEl.hidden) document.querySelector<HTMLElement>('.ws[tabindex="0"], .ws')?.focus();
    else term.focus();
  },
);

makeSectionsResizable(session.fit);
makeSectionsReorderable();

void chrome.windows.getCurrent().then((win) => {
  state.windowId = win.id;
  if (win.id !== undefined) followTabZoom(win.id);
  void tiling.load();
  render();
});
