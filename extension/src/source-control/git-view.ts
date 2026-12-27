import type { ControlToClient, ControlToHelper } from '../../../shared/protocol/protocol';
import type { WaitingOn, Workspace, WorkspaceStatus } from '../../../shared/protocol/workspace';
import type { BranchPr, GitBranch, GitFile, GitState } from '../../../shared/protocol/git';
import type { PrDetails } from '../../../shared/protocol/pull-requests';
import { $, type Arming, createArming, el, wireBack } from '../ui/dom';
import { collapsible } from '../ui/collapsible';
import { carry } from '../ui/motion';
import { commit, renderChanges, renderSave, stagedFiles } from './git-changes';
import { renderCommits, showBranches } from './git-commits';
import { listDiffFiles, renderDiff } from './git-diff';
import { createDiffResizer } from './diff-resizer';
import { renderStatus } from './git-status';
import { emptyTabs, openTab, renderTabs, syncTabs, type TabKind, type TabSet } from './git-tabs';
import { renderFile } from './file-view';
import { wireSendToClaude } from './send-to-claude';
import { type GitGroup, loadFolded } from './git-groups';
import { openLink } from '../ui/open-link';
import { toast } from '../ui/toast';

export interface GitViewOptions {
  send(message: ControlToHelper): boolean;
  /** Called when the diff view opens or closes, so the panel can swap it with the terminal. */
  onToggle(): void;
  /** What the workspace's claude is doing, from its status hooks. */
  status(id: string): WorkspaceStatus;
  /** What its claude waits on, while the status is `needs_input`. */
  waiting?(id: string): WaitingOn | null;
  /** Archives the workspace, offered once its pull request has merged. */
  archive?(id: string): void;
  /** The files open in file tabs, and the one showing, whenever the tabs change; the Files tree marks them. */
  onTabs?(open: string[], active: string | null): void;
}

export interface GitView {
  /** Whether the diff view is showing. */
  readonly isOpen: boolean;
  close(): void;
  /** Points the accordion at the workspace in view; switching workspaces clears and reloads it. */
  setWorkspace(workspace: Workspace | undefined): void;
  refresh(): void;
  /** Redraws the line that says what claude is doing. */
  renderStatus(): void;
  setState(message: Extract<ControlToClient, { type: 'git' }>): void;
  setCommit(message: Extract<ControlToClient, { type: 'gitCommit' }>): void;
  setDiff(message: Extract<ControlToClient, { type: 'gitDiff' }>): void;
  setFile(message: Extract<ControlToClient, { type: 'fileRead' }>): void;
  /** Opens a file of the repository in a tab, as the Files tree does. */
  openFile(path: string, pin?: boolean): void;
  setResult(message: Extract<ControlToClient, { type: 'gitResult' }>): void;
  setBranches(message: Extract<ControlToClient, { type: 'gitBranches' }>): void;
  setChecks(message: Extract<ControlToClient, { type: 'gitChecks' }>): void;
  setCompare(message: Extract<ControlToClient, { type: 'gitCompare' }>): void;
}

/**
 * What the panes share: the section's elements, the view's state and the way back into the view. A pane
 * (`git-status`, `git-changes`, `git-commits`, `git-diff`) draws its part of the DOM from this and writes
 * state back through it; the view owns the polling, the notices and the workspace it points at.
 */
export interface GitViewContext extends GitViewOptions {
  readonly branchEl: HTMLDivElement;
  readonly changesEl: HTMLDivElement;
  readonly commitsEl: HTMLDivElement;
  readonly diffSection: HTMLElement;
  readonly diffTitle: HTMLHeadingElement;
  readonly diffMeta: HTMLDivElement;
  readonly diffFiles: HTMLDivElement;
  readonly diffTabs: HTMLDivElement;
  readonly diffBody: HTMLDivElement;
  readonly saveBox: HTMLDivElement;
  readonly messageInput: HTMLTextAreaElement;
  readonly saveButton: HTMLButtonElement;

  workspaceId: string | null;
  state: GitState | null;
  /** The working-tree files open in tabs for this workspace. */
  tabs: TabSet;
  /** What the pane's filter box holds: changed files and commits that do not match it are left out. */
  filter: string;
  /** The groups folded to their heading; kept across workspaces and sessions. */
  readonly folded: Set<GitGroup>;
  /** What the pane knows beyond status: the branch's pull request and its checks. */
  pr: { pr: BranchPr; checks: PrDetails['checks'] | null } | null;
  /** Whether the lookup answered that the branch has no pull request, so one can be made; not while it is out, nor when it failed. */
  noPr: boolean;
  /** The branch the last checks were asked for. */
  checksBranch: string | null;
  /** A push or pull request under way, so its button is not pressed twice. */
  pushing: boolean;
  branches: GitBranch[];
  /** Files whose status changed since the last answer, highlighted for a while. */
  readonly fresh: Set<string>;
  /** Discard and archive ask twice; the first click stays armed through the polls that redraw them. */
  readonly arming: Arming;
  /** A compare view is open: its files list, and each file's diff against the base. */
  comparing: boolean;
  isOpen: boolean;
  openSha: string | null;
  openPath: string | null;
  /** Whether `openPath` shows as a diff or as the file itself. */
  openKind: TabKind;
  /** The card listing every ref of the commit under the pointer; at most one, and gone when the list is redrawn. */
  refCard: HTMLElement | null;
  /** Redraws the whole section. */
  render(): void;
  /** Closes the diff view, telling the panel. */
  closeDiff(): void;
}

/** What tells one state of a changed file from the next. */
const stampOf = (file: GitFile): string => `${file.index}${file.worktree} ${file.changedAt ?? ''}`;

const POLL_MS = 5000;
// The longest the refresh button waits for a status answer before it frees itself.
const REFRESH_TIMEOUT_MS = 30_000;
// CI changes slowly and each check is a call to GitHub, so it is asked about less often than status.
const CHECKS_MS = 60_000;
// A discard button asks twice; it disarms after this long.
const ARM_MS = 3000;
// How long a file that just changed stays highlighted.
const FRESH_MS = 5000;

export function createGitView(options: GitViewOptions): GitView {
  const section = $<HTMLElement>('git');
  const errorEl = $<HTMLDivElement>('git-error');
  const refreshButton = $<HTMLButtonElement>('git-refresh');
  const searchInput = $<HTMLInputElement>('git-search');
  createDiffResizer($<HTMLElement>('diff-files-resizer'), $<HTMLElement>('diff-layout'));

  let error: string | null = null;
  let loaded = false;
  /** Whether the helper has answered for this workspace yet. */
  let answered = false;
  // A status request is out; the refresh button waits for its answer.
  let refreshing = false;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  // Path → its letters and when it last changed, from the previous answer, to spot what changed since.
  let previous = new Map<string, string>();
  let freshTimer: ReturnType<typeof setTimeout> | undefined;
  let checksAt = 0;

  const ctx: GitViewContext = {
    ...options,
    branchEl: $<HTMLDivElement>('git-branch'),
    changesEl: $<HTMLDivElement>('git-changes'),
    commitsEl: $<HTMLDivElement>('git-commits'),
    diffSection: $<HTMLElement>('diff'),
    diffTitle: $<HTMLHeadingElement>('diff-title'),
    diffMeta: $<HTMLDivElement>('diff-meta'),
    diffFiles: $<HTMLDivElement>('diff-files'),
    diffTabs: $<HTMLDivElement>('diff-tabs'),
    diffBody: $<HTMLDivElement>('diff-body'),
    saveBox: $<HTMLDivElement>('git-save'),
    messageInput: $<HTMLTextAreaElement>('git-message'),
    saveButton: $<HTMLButtonElement>('git-save-btn'),
    workspaceId: null,
    state: null,
    tabs: emptyTabs(),
    filter: '',
    folded: new Set(),
    pr: null,
    noPr: false,
    checksBranch: null,
    pushing: false,
    branches: [],
    fresh: new Set(),
    arming: createArming(() => render(), ARM_MS),
    comparing: false,
    isOpen: false,
    openSha: null,
    openPath: null,
    openKind: 'diff',
    refCard: null,
    render,
    closeDiff: close,
  };
  // Each workspace keeps its own tabs, and a commit message under way, while another is in view.
  const tabSets = new Map<string, TabSet>();
  const messages = new Map<string, string>();
  /** What the view's body was last drawn from, and the node that made, to tell a refresh of it from a file just opened. */
  let drawn: { content: string; node: Element | null } | null = null;

  /** Draws a file's diff or text. A refresh with nothing new leaves it alone, selection and all; one with something keeps its place. */
  function drawBody(content: string, draw: () => void): void {
    const body = ctx.diffBody;
    const refreshed = drawn?.node != null && drawn.node === body.firstElementChild;
    if (refreshed && drawn?.content === content) return;
    const { scrollTop, scrollLeft } = body;
    draw();
    if (refreshed) body.scrollTo(scrollLeft, scrollTop);
    drawn = { content, node: body.firstElementChild };
  }

  const collapsed = () => section.classList.contains('collapsed');

  function setRefreshing(on: boolean): void {
    refreshing = on;
    refreshButton.disabled = on;
    clearTimeout(refreshTimer);
    // If the answer never comes (the helper restarted mid-request), do not leave the button dead.
    if (on) refreshTimer = setTimeout(() => setRefreshing(false), REFRESH_TIMEOUT_MS);
  }

  function refresh(): void {
    if (!ctx.workspaceId || collapsed() || refreshing) return;
    setRefreshing(true);
    ctx.send({ type: 'git', id: ctx.workspaceId });
    if (Date.now() - checksAt > CHECKS_MS) {
      checksAt = Date.now();
      ctx.send({ type: 'gitChecks', id: ctx.workspaceId });
    }
  }

  function showNotice(text: string, ok: boolean): void {
    toast(text, { kind: ok ? 'ok' : 'bad' });
  }

  function closeQuietly(): void {
    ctx.isOpen = false;
    ctx.comparing = false;
    ctx.openSha = ctx.openPath = null;
    ctx.diffSection.hidden = true;
    renderTabs(ctx);
  }

  function close(): void {
    if (!ctx.isOpen) return;
    closeQuietly();
    ctx.onToggle();
  }

  function render(): void {
    carry(draw);
  }

  function draw(): void {
    errorEl.hidden = error === null;
    errorEl.textContent = error ?? '';
    renderStatus(ctx);
    renderChanges(ctx);
    // Before the first answer the pane would be blank, which reads as "nothing here".
    if (!answered && ctx.workspaceId !== null) ctx.changesEl.replaceChildren(el('div', 'Loading…', 'git-empty'));
    renderCommits(ctx);
  }

  ctx.saveButton.addEventListener('click', () => commit(ctx));
  ctx.messageInput.addEventListener('input', () => renderSave(ctx, stagedFiles(ctx.state).length));
  ctx.messageInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      commit(ctx);
    }
  });

  wireBack('diff-close', close, () => ctx.isOpen);
  wireSendToClaude(ctx);
  searchInput.addEventListener('input', () => {
    ctx.filter = searchInput.value.trim();
    render();
  });
  void loadFolded().then((folded) => {
    for (const group of folded) ctx.folded.add(group);
    render();
  });

  // ---- accordion ----

  refreshButton.addEventListener('click', refresh);
  collapsible({
    section,
    toggle: $<HTMLButtonElement>('git-toggle'),
    header: $<HTMLDivElement>('git-header'),
    storageKey: 'gitCollapsed',
    onChange: () => refresh(),
  });

  setInterval(() => {
    if (document.visibilityState === 'visible') refresh();
  }, POLL_MS);

  return {
    get isOpen() {
      return ctx.isOpen;
    },
    close,
    refresh,
    renderStatus: () => renderStatus(ctx),
    setWorkspace(workspace) {
      const id = workspace?.id ?? null;
      if (id === ctx.workspaceId) return;
      if (ctx.workspaceId) {
        tabSets.set(ctx.workspaceId, ctx.tabs);
        messages.set(ctx.workspaceId, ctx.messageInput.value);
      }
      ctx.workspaceId = id;
      ctx.tabs = (id && tabSets.get(id)) || emptyTabs();
      ctx.state = null;
      error = null;
      ctx.pr = null;
      ctx.noPr = false;
      checksAt = 0;
      ctx.checksBranch = null;
      ctx.pushing = false;
      ctx.arming.clear();
      ctx.branches = [];
      ctx.messageInput.value = (id && messages.get(id)) || '';
      ctx.filter = searchInput.value = '';
      loaded = false;
      answered = false;
      previous = new Map();
      ctx.fresh.clear();
      // The old workspace's answer will be ignored, so do not wait for it.
      setRefreshing(false);
      closeQuietly();
      renderTabs(ctx);
      render();
      refresh();
    },
    setState(message) {
      if (message.id !== ctx.workspaceId) return;
      setRefreshing(false);
      const { state } = message;
      answered = true;
      const before = previous;
      ctx.state = state;
      error = message.error;
      // A different branch has different checks, so ask again at once.
      if (state && state.branch !== ctx.checksBranch) {
        ctx.checksBranch = state.branch;
        ctx.pr = null;
        ctx.noPr = false;
        checksAt = 0;
        refresh();
      }
      if (state) {
        // After the first answer, a file that changed since the last answer is highlighted: it is what claude just touched.
        if (loaded) for (const f of state.files) if (previous.get(f.path) !== stampOf(f)) ctx.fresh.add(f.path);
        previous = new Map(state.files.map((f) => [f.path, stampOf(f)]));
        syncTabs(ctx, loaded ? before : previous, previous);
        loaded = true;
        if (ctx.fresh.size) {
          clearTimeout(freshTimer);
          freshTimer = setTimeout(() => {
            ctx.fresh.clear();
            renderChanges(ctx);
          }, FRESH_MS);
        }
      }
      render();
    },
    setCommit(message) {
      if (message.id !== ctx.workspaceId || message.sha !== ctx.openSha) return;
      if (message.error) {
        ctx.diffBody.replaceChildren(el('div', `Could not read the commit: ${message.error}`, 'git-empty'));
        return;
      }
      listDiffFiles(ctx, message.files, 'No files changed.');
    },
    setDiff(message) {
      if (message.id !== ctx.workspaceId || ctx.openKind !== 'diff' || message.sha !== ctx.openSha || message.path !== ctx.openPath) return;
      if (message.error) ctx.diffBody.replaceChildren(el('div', `Could not read the diff: ${message.error}`, 'git-empty'));
      else
        drawBody(JSON.stringify([message.diff, message.truncated, message.context]), () => renderDiff(ctx, message.diff, message.truncated, message.context));
    },
    setFile(message) {
      if (message.id !== ctx.workspaceId || !ctx.isOpen || ctx.openKind !== 'file' || message.path !== ctx.openPath) return;
      if (message.error) ctx.diffBody.replaceChildren(el('div', `Could not read the file: ${message.error}`, 'git-empty'));
      else drawBody(JSON.stringify([message.content, message.truncated, message.binary]), () => renderFile(ctx, message));
    },
    openFile: (path, pin = false) => openTab(ctx, path, pin, 'file'),
    setResult(message) {
      if (message.ok && message.action === 'commit') messages.delete(message.id);
      if (message.id !== ctx.workspaceId) return;
      showNotice(message.message, message.ok);
      if (message.ok && message.action === 'commit') ctx.messageInput.value = '';
      if (message.action === 'push' || message.action === 'pr') {
        ctx.pushing = false;
        if (message.ok && message.action === 'pr') ctx.noPr = false;
        if (message.ok && message.url) openLink(message.url);
        renderStatus(ctx);
      }
      // What changed on disk shows at once, instead of at the next poll.
      if (message.ok) {
        checksAt = 0;
        refresh();
      } else renderSave(ctx, stagedFiles(ctx.state).length);
    },
    setBranches(message) {
      if (message.id !== ctx.workspaceId) return;
      if (message.error) showNotice(`Could not list branches: ${message.error}`, false);
      ctx.branches = message.branches;
      showBranches(ctx);
    },
    setChecks(message) {
      if (message.id !== ctx.workspaceId) return;
      ctx.pr = message.pr ? { pr: message.pr, checks: message.checks } : null;
      ctx.noPr = !message.pr && !message.error;
      // A failed lookup (gh signed out, offline) just shows no chip; it is not worth a banner on every poll.
      renderStatus(ctx);
    },
    setCompare(message) {
      if (message.id !== ctx.workspaceId || !ctx.comparing) return;
      if (message.error || !message.compare) {
        ctx.diffBody.replaceChildren(el('div', message.error ?? 'Nothing to compare.', 'git-empty'));
        return;
      }
      const { compare } = message;
      ctx.diffMeta.textContent = `${compare.ahead} commit${compare.ahead === 1 ? '' : 's'} ahead of ${compare.base} (forked at ${compare.mergeBase})`;
      listDiffFiles(ctx, compare.files, 'No differences from the main branch.');
    },
  };
}
