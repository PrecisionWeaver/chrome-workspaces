import { fillPrompt } from '../../../shared/workspaces/prompts';
import { MAX_TAB_URLS, MODEL_ALIASES } from '../../../shared/protocol/protocol';
import { WORKSPACE_COLORS } from '../../../shared/protocol/workspace';
import { parseTabUrls } from '../../../shared/workspaces/tab-urls';
import { isBranchName, slugBranch } from '../../../shared/workspaces/branch-name';
import type { Template } from '../../../shared/workspaces/templates';
import { type Loop, loopOutline } from '../../../shared/workspaces/loops';
import type { ControlToClient, ControlToHelper } from '../../../shared/protocol/protocol';
import type { Prompt, Repo, Workspace, WorkspaceColor } from '../../../shared/protocol/workspace';
import type { PrDetails, ReviewRequest } from '../../../shared/protocol/pull-requests';
import { $, el, icon, wireBack } from '../ui/dom';
import { ref, renderDetails, renderThreads, repoName } from '../source-control/pr-view';
import { findTab, noteReviewTab, openInWorkspace } from '../background/tabs';
import { createPromptPicker } from './prompt-picker';
import { createTemplatePicker } from './template-picker';
import { openLink } from '../ui/open-link';
import { toast } from '../ui/toast';

export interface CreateViewOptions {
  send(message: ControlToHelper): boolean;
  /** Called when the view opens or closes, so the panel can swap it with the terminal. */
  onToggle(): void;
  /** The window this panel is in, and the workspace it holds, if any. */
  here(): { windowId: number | undefined; workspace: Workspace | undefined };
  /** The Jira address of a ticket key, or null when no Jira site is configured. */
  ticketLink(ticket: string | null): string | null;
}

export interface CreateView {
  readonly isOpen: boolean;
  /** Opens the view blank, or for a review request: named for it, with its details, prompts filled in, and the PR as a tab. */
  show(review?: ReviewRequest): void;
  /** Leaves the view for another one. What was filled in is kept, and shown when it is opened again for the same thing; its own Back discards it. */
  close(): void;
  /** The review request being created a workspace for, if any. */
  readonly review: ReviewRequest | null;
  /** Makes a workspace called `name` running `loop`, as the form would with the choices it last remembered, without showing it. */
  startLoop(name: string, loop: string): Promise<void>;
  setPrompts(prompts: Prompt[], error: string | null): void;
  /** The loops from the loops file, offered as a way to start. */
  setLoops(loops: Loop[], error: string | null): void;
  /** The team's templates from the helper, listed read-only under their own heading. */
  setTemplates(templates: Template[], error: string | null): void;
  setRepos(repos: Repo[]): void;
  setPrDetails(url: string, details: PrDetails | null, error: string | null): void;
  setPrThreads(message: Extract<ControlToClient, { type: 'prThreads' }>): void;
}

type CreateMessage = Extract<ControlToHelper, { type: 'create' }>;

/** What the form remembers between workspaces, each empty when it was left alone. */
interface Choices {
  model: string;
  /** `on` or `off`. */
  codeMode: string;
  repo: string;
  /** The branch to make a worktree for. */
  worktree: string;
}

/** A form left part-way: what it is for (a review's link, or '' from scratch) and what puts its fields back. */
interface Draft {
  about: string;
  restore(): void;
}

/** Marks one button of a segmented control active and returns a getter for its value. */
function segmented(container: HTMLElement, onChange: () => void) {
  const buttons = [...container.querySelectorAll<HTMLButtonElement>('button')];
  const select = (value: string) => {
    for (const button of buttons) {
      button.classList.toggle('active', button.dataset.value === value);
      button.setAttribute('aria-pressed', String(button.dataset.value === value));
    }
  };
  for (const button of buttons) {
    button.addEventListener('click', () => {
      select(button.dataset.value ?? '');
      onChange();
    });
  }
  select(container.querySelector<HTMLButtonElement>('.active')?.dataset.value ?? '');
  return { select, value: () => container.querySelector<HTMLButtonElement>('.active')?.dataset.value ?? '' };
}

export function createCreateView({ send, onToggle, here, ticketLink }: CreateViewOptions): CreateView {
  const section = $<HTMLElement>('create');
  const form = $<HTMLFormElement>('create-form');
  const nameInput = $<HTMLInputElement>('create-name');
  const repoSelect = $<HTMLSelectElement>('create-repo');
  const modelSelect = $<HTMLSelectElement>('create-model');
  const codeModeSelect = $<HTMLSelectElement>('create-code-mode');
  const colorRow = $<HTMLDivElement>('create-color');
  const tabsInput = $<HTMLTextAreaElement>('create-tabs');
  const promptSection = $<HTMLDivElement>('create-prompt');
  const messageSection = $<HTMLDivElement>('create-message');
  const messageInput = $<HTMLTextAreaElement>('create-message-text');
  const loopSection = $<HTMLDivElement>('create-loop');
  const loopSelect = $<HTMLSelectElement>('create-loop-select');
  const loopSteps = $<HTMLOListElement>('create-loop-steps');
  const loopEmpty = $<HTMLDivElement>('create-loop-empty');
  const choose = $<HTMLDivElement>('create-choose');
  const filter = $<HTMLInputElement>('create-filter');
  const errorEl = $<HTMLDivElement>('create-error');
  const promptsEl = $<HTMLDivElement>('create-prompts');
  const chosen = $<HTMLDivElement>('create-chosen');
  const textInput = $<HTMLTextAreaElement>('create-text');
  const windowButtons = $<HTMLDivElement>('create-window');
  const title = $<HTMLHeadingElement>('create-title');
  const detailsEl = $<HTMLDivElement>('create-details');
  const githubButton = $<HTMLButtonElement>('create-github');
  const ticketButton = $<HTMLButtonElement>('create-ticket');
  // Review comments sit last inside the details card, so every repaint of the card has to put them back.
  const threadsEl = el('div', '', 'create-threads');
  threadsEl.id = 'create-threads';
  const paintDetails = (...nodes: Node[]): void => detailsEl.replaceChildren(...nodes, threadsEl);
  const worktreeBox = $<HTMLInputElement>('create-worktree');
  const branchInput = $<HTMLInputElement>('create-branch');
  // Whether the branch was typed since the view opened; until then it follows the name.
  let branchEdited = false;
  function syncBranch(): void {
    branchInput.hidden = !worktreeBox.checked;
    if (!branchEdited) branchInput.value = slugBranch(nameInput.value);
  }
  worktreeBox.addEventListener('change', syncBranch);
  nameInput.addEventListener('input', syncBranch);
  branchInput.addEventListener('input', () => {
    branchEdited = true;
    branchInput.setCustomValidity('');
  });

  let isOpen = false;
  const picker = createPromptPicker({ container: promptsEl, filter, onChoose: (prompt) => choosePrompt(prompt) });
  let repos: Repo[] = [];
  let loops: Loop[] = [];
  let review: ReviewRequest | null = null;
  let draft: Draft | null = null;
  // Shown straight away when a PR is reopened, while its fresh details load behind it.
  const detailsCache = new Map<string, PrDetails>();
  // Picked in an earlier session; applied once the repo list arrives.
  let savedRepo = '';
  // Whether the repo was picked by hand (or by a template) since the view opened; if not, the list arriving picks one.
  let repoPicked = false;

  const defaultModel = el('option', 'Default');
  defaultModel.value = '';
  modelSelect.replaceChildren(defaultModel, ...MODEL_ALIASES.map((alias) => Object.assign(el('option', alias), { value: alias })));

  // Not remembered between workspaces: a color says which one this is.
  let color: WorkspaceColor | null = null;
  const swatches = new Map<WorkspaceColor | null, HTMLButtonElement>();
  for (const option of [null, ...WORKSPACE_COLORS]) {
    const swatch = el('button', option ? '' : '×');
    swatch.type = 'button';
    swatch.className = 'swatch';
    swatch.title = option ?? 'No color';
    swatch.setAttribute('aria-label', option ?? 'No color');
    if (option) swatch.dataset.group = option;
    swatch.addEventListener('click', () => pickColor(option));
    swatches.set(option, swatch);
    colorRow.append(swatch);
  }
  function pickColor(next: WorkspaceColor | null): void {
    color = next;
    for (const [option, swatch] of swatches) {
      swatch.classList.toggle('selected', option === color);
      swatch.setAttribute('aria-pressed', String(option === color));
    }
  }
  pickColor(null);

  const start = segmented($<HTMLDivElement>('create-start'), syncStart);
  const target = segmented(windowButtons, () => {});

  function syncStart(): void {
    const mode = start.value();
    promptSection.hidden = mode !== 'prompt';
    messageSection.hidden = mode !== 'text';
    loopSection.hidden = mode !== 'loop';
    if (mode === 'loop') loopSelect.focus();
    if (mode === 'prompt' && chosen.hidden) filter.focus();
    if (mode === 'text') messageInput.focus();
  }

  /** The steps of the loop picked, with what this workspace will fill in, so what is about to be sent can be read first. */
  function renderLoop(): void {
    const loop = loops.find((candidate) => candidate.name === loopSelect.value);
    loopSteps.replaceChildren(
      ...(loop?.steps ?? []).map((step) =>
        el('li', fillPrompt(step.prompt, { prUrl: review?.url ?? null, ticket: review?.ticket ?? null }), step.gate ? 'gate' : ''),
      ),
    );
  }
  loopSelect.addEventListener('change', renderLoop);

  // ---- templates ----

  const templatePicker = createTemplatePicker({
    apply: (template) => applyTemplate(template),
    // The first message is whichever is showing: typed text, or the prompt that was picked and edited.
    current: () => {
      const mode = start.value();
      return {
        repo: repoSelect.value,
        model: modelSelect.value,
        tabs: tabsInput.value.trim(),
        message: mode === 'text' ? messageInput.value.trim() : mode === 'prompt' ? textInput.value.trim() : '',
        window: target.value() === 'here' ? 'here' : 'new',
        worktree: worktreeBox.checked,
      };
    },
  });

  /** Fills the form from a template; the name is left alone, since each workspace has its own. */
  function applyTemplate(template: Template): void {
    repoSelect.value = template.repo;
    if (repoSelect.value !== template.repo) repoSelect.value = '';
    repoPicked = true;
    modelSelect.value = template.model;
    if (modelSelect.value !== template.model) modelSelect.value = '';
    tabsInput.value = template.tabs;
    tabsInput.setCustomValidity('');
    messageInput.value = template.message;
    start.select(template.message ? 'text' : 'blank');
    syncStart();
    const { windowId } = here();
    target.select(template.window === 'here' && windowId !== undefined ? 'here' : 'new');
    worktreeBox.checked = template.worktree;
    syncBranch();
  }

  /** What is in the form now, to put back after `show` has emptied it; null when nothing was typed or picked that is worth keeping. */
  function takeDraft(): Draft | null {
    const untouched =
      nameInput.value === (review ? ref(review) : '') && tabsInput.value === (review?.url ?? '') && !messageInput.value.trim() && !textInput.value.trim();
    if (untouched) return null;
    const fields = [nameInput, branchInput, tabsInput, messageInput, textInput, filter, repoSelect, modelSelect, codeModeSelect, loopSelect];
    const values = fields.map((field) => field.value);
    const kept = { branchEdited, repoPicked, color, worktree: worktreeBox.checked, start: start.value(), target: target.value(), choosing: chosen.hidden };
    return {
      about: review?.url ?? '',
      restore() {
        for (const [index, field] of fields.entries()) field.value = values[index];
        ({ branchEdited, repoPicked } = kept);
        savedRepo = repoSelect.value;
        pickColor(kept.color);
        worktreeBox.checked = kept.worktree;
        choose.hidden = !kept.choosing;
        chosen.hidden = kept.choosing;
        start.select(kept.start);
        syncStart();
        target.select(kept.target === 'here' && here().windowId === undefined ? 'new' : kept.target);
        syncBranch();
        renderLoop();
        filter.dispatchEvent(new Event('input'));
      },
    };
  }

  function show(request: ReviewRequest | null = null): void {
    // Showing it again while it is open (another review picked, say) leaves what was in it as closing it would.
    if (isOpen) draft = takeDraft();
    const left = draft?.about === (request?.url ?? '') ? draft : null;
    draft = null;
    isOpen = true;
    review = request;
    repoPicked = false;
    pickColor(null);
    // A review starts from its PR, so templates are for workspaces made from scratch.
    templatePicker.show(request !== null);
    nameInput.value = request ? ref(request) : '';
    // A review's worktree is for the PR's branch, which git checks out from the remote.
    branchEdited = Boolean(request?.branch);
    branchInput.value = request?.branch ?? '';
    branchInput.setCustomValidity('');
    filter.value = '';
    textInput.value = '';
    messageInput.value = '';
    choose.hidden = false;
    chosen.hidden = true;
    // A review is usually worked through with a loop; one from scratch starts from a prompt.
    start.select(request ? 'loop' : 'prompt');
    syncStart();
    section.hidden = false;
    // Opening for another review, or from scratch, starts at the top rather than wherever the last one was scrolled.
    section.scrollTop = 0;
    githubButton.hidden = detailsEl.hidden = request === null;
    const ticket = ticketLink(request?.ticket ?? null);
    ticketButton.hidden = ticket === null;
    ticketButton.replaceChildren(...(request?.ticket ? [icon('ticket'), `${request.ticket} in Jira`] : []));
    ticketButton.dataset.url = ticket ?? '';
    threadsEl.replaceChildren();
    if (request) {
      title.replaceChildren(el('code', ref(request), 'ref-chip'), el('span', request.title));
      // The bar cuts a long title short, so the whole of it is on hover.
      title.title = request.title;
      const cached = detailsCache.get(request.url);
      paintDetails(...(cached ? renderDetails(cached) : [el('div', 'Loading PR details…', 'loading')]));
      detailsEl.classList.toggle('refreshing', cached !== undefined);
      send({ type: 'prDetails', url: request.url });
      send({ type: 'prThreads', url: request.url });
      threadsEl.replaceChildren(el('div', 'Loading review comments…', 'threads-empty'));
    } else {
      title.textContent = 'New workspace';
      title.title = '';
    }

    const { windowId, workspace } = here();
    const thisWindow = windowButtons.querySelector<HTMLButtonElement>('[data-value="here"]')!;
    thisWindow.disabled = windowId === undefined;
    thisWindow.title = workspace ? 'Joins this window as a tab group' : '';

    send({ type: 'listPrompts' });
    send({ type: 'listLoops' });
    send({ type: 'listTemplates' });
    send({ type: 'listRepos' });
    // Tabs belong to one ticket, so unlike the repo and model they start empty every time, bar a review's PR.
    tabsInput.value = request?.url ?? '';
    tabsInput.setCustomValidity('');
    void chrome.storage.local
      .get(['useThisWindow', 'newRepo', 'newModel', 'newCodeMode', 'newWorktree'])
      .then(({ useThisWindow, newRepo, newModel, newCodeMode, newWorktree }) => {
        // This window unless a new one was chosen last time: a new window opens without the side panel, which looks like it closed.
        target.select(useThisWindow !== false && windowId !== undefined ? 'here' : 'new');
        worktreeBox.checked = newWorktree === true;
        syncBranch();
        modelSelect.value = typeof newModel === 'string' ? newModel : '';
        if (modelSelect.value !== newModel) modelSelect.value = '';
        codeModeSelect.value = newCodeMode === 'on' || newCodeMode === 'off' ? newCodeMode : '';
        savedRepo = typeof newRepo === 'string' ? newRepo : '';
        selectRepo();
        // Last, over the choices remembered from the last workspace made.
        if (isOpen && review === request && left) {
          left.restore();
          nameInput.focus();
        }
      });
    onToggle();
    (request ? loopSelect : nameInput).focus();
  }

  /** A review starts in the repo its PR belongs to, when that repo is listed; otherwise the last pick. */
  function selectRepo(): void {
    const own = review ? repos.find((repo) => repo.name === repoName(review!)) : undefined;
    repoSelect.value = own?.path ?? (review ? '' : savedRepo);
    if (repoSelect.value !== (own?.path ?? (review ? '' : savedRepo))) repoSelect.value = '';
  }

  function close(): void {
    if (!isOpen) return;
    draft = takeDraft();
    leave();
  }

  function discard(): void {
    if (!isOpen) return;
    draft = null;
    leave();
  }

  function leave(): void {
    isOpen = false;
    review = null;
    section.hidden = true;
    onToggle();
  }

  function renderRepos(): void {
    const repeated = new Set(repos.map((r) => r.name).filter((name, i, all) => all.indexOf(name) !== i));
    const options = repos.map((repo) => {
      const option = el('option', repeated.has(repo.name) ? `${repo.name} (${repo.root})` : repo.name);
      option.value = repo.path;
      option.title = repo.path;
      return option;
    });
    const standard = el('option', 'Default directory');
    standard.value = '';
    const picked = repoSelect.value;
    repoSelect.replaceChildren(standard, ...options);
    repoSelect.value = picked;
    // An empty select reads '' before and after, so only a pick made by hand is kept over the default.
    if (!repoPicked || repoSelect.value !== picked) selectRepo();
  }

  function choosePrompt(prompt: Prompt): void {
    choose.hidden = true;
    chosen.hidden = false;
    textInput.value = fillPrompt(prompt.text, { prUrl: review?.url ?? null, ticket: review?.ticket ?? null });
    textInput.focus();
  }

  // A message set on a failed submit would otherwise outlive the text that caused it.
  tabsInput.addEventListener('input', () => tabsInput.setCustomValidity(''));
  repoSelect.addEventListener('change', () => (repoPicked = true));

  $<HTMLButtonElement>('create-change').addEventListener('click', () => {
    chosen.hidden = true;
    choose.hidden = false;
    filter.focus();
  });

  wireBack('create-close', discard, () => isOpen);

  ticketButton.addEventListener('click', () => {
    if (ticketButton.dataset.url) openLink(ticketButton.dataset.url);
  });

  githubButton.addEventListener('click', () => {
    if (!review) return;
    const { url } = review;
    void openInWorkspace(here().workspace, here().windowId, url).then((tabId) => {
      if (tabId !== undefined) void noteReviewTab(url, tabId);
    });
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const name = nameInput.value.trim();
    if (!name) return;
    const mode = start.value();
    // Typed text gets the same PR-URL and ticket fill-in as a saved prompt, so a review can refer to its PR.
    const message = fillPrompt(messageInput.value.trim(), { prUrl: review?.url ?? null, ticket: review?.ticket ?? null });
    const prompt = mode === 'prompt' ? textInput.value.trim() : mode === 'text' ? message : '';
    // From prompt is the default, so leaving it unpicked starts the workspace blank; typed text must be there.
    if (mode === 'text' && !prompt) {
      messageInput.focus();
      return;
    }
    // A loop picked with none to pick would start the workspace blank, which is not what was asked for.
    const loop = mode === 'loop' ? loopSelect.value : '';
    if (mode === 'loop' && !loop) {
      loopSelect.focus();
      return;
    }
    const typed = parseTabUrls(tabsInput.value);
    const urls = typed.urls;
    tabsInput.setCustomValidity(
      typed.invalid.length ? `Not a web address: ${typed.invalid[0]}` : urls.length > MAX_TAB_URLS ? `At most ${MAX_TAB_URLS} tabs` : '',
    );
    if (!tabsInput.reportValidity()) return;
    let worktree: string | undefined;
    if (worktreeBox.checked) {
      worktree = branchInput.value.trim() || slugBranch(name);
      branchInput.setCustomValidity(isBranchName(worktree) ? '' : 'Not a branch name git accepts');
      if (!branchInput.reportValidity()) return;
    }
    const { windowId, workspace } = here();
    const useHere = target.value() === 'here' && windowId !== undefined;
    void chrome.storage.local.set({
      useThisWindow: target.value() === 'here',
      newModel: modelSelect.value,
      newCodeMode: codeModeSelect.value,
      newWorktree: worktreeBox.checked,
      // A review's repo and tabs belong to that PR, not to the next workspace.
      ...(review ? {} : { newRepo: repoSelect.value }),
    });
    const created = createWorkspace(
      name,
      useHere,
      { model: modelSelect.value, codeMode: codeModeSelect.value, repo: repoSelect.value, worktree: worktree ?? '' },
      {
        ...(urls.length ? { urls } : {}),
        ...(color ? { color } : {}),
        ...(prompt ? { prompt } : {}),
        ...(loop ? { loop } : {}),
        ...(review ? { pr: review.url } : {}),
      },
    );
    // Nothing was created, so the form stays as it was for another try.
    if (!created) return;
    // A window with no workspace is adopted as it is; one that holds a workspace gets the tabs in its new group instead.
    if (useHere && !workspace) {
      void (async () => {
        for (const url of urls) if (!(await findTab(windowId!, null, url))) await chrome.tabs.create({ windowId, url, active: false });
      })();
    }
    discard();
  });

  /** Asks the helper for a workspace, in this window or one of its own; says so and returns false when it could not be asked. */
  function createWorkspace(name: string, useHere: boolean, choices: Choices, rest: Partial<CreateMessage>): boolean {
    const { windowId, workspace } = here();
    const sent = send({
      type: 'create',
      name,
      windowId: useHere && windowId !== undefined ? windowId : null,
      // Joining a window that already holds a workspace gives the new one a tab group beside it.
      ...(useHere && workspace ? { group: true } : {}),
      ...(choices.model ? { model: choices.model } : {}),
      ...(choices.codeMode ? { codeMode: choices.codeMode === 'on' } : {}),
      ...(choices.repo ? { cwd: choices.repo } : {}),
      ...(choices.worktree ? { worktree: choices.worktree } : {}),
      ...rest,
    });
    if (!sent) toast('The helper is not connected, so the workspace was not created. Try again once it is.', { kind: 'bad' });
    return sent;
  }

  async function startLoop(name: string, loop: string): Promise<void> {
    const stored = await chrome.storage.local.get(['useThisWindow', 'newRepo', 'newModel', 'newCodeMode', 'newWorktree']);
    const text = (value: unknown) => (typeof value === 'string' ? value : '');
    const useHere = stored.useThisWindow !== false && here().windowId !== undefined;
    const worktree = stored.newWorktree === true ? slugBranch(name) : '';
    createWorkspace(name, useHere, { model: text(stored.newModel), codeMode: text(stored.newCodeMode), repo: text(stored.newRepo), worktree }, { loop });
  }

  return {
    get isOpen() {
      return isOpen;
    },
    show: (request) => show(request ?? null),
    startLoop,
    close,
    setPrompts(next, error) {
      errorEl.hidden = error === null;
      errorEl.textContent = error ? `Could not read prompts: ${error}` : '';
      picker.set(next);
    },
    setLoops(next, error) {
      loops = next;
      const picked = loopSelect.value;
      loopSelect.replaceChildren(
        ...next.map((loop) => {
          const option = el('option', `${loop.name} (${loopOutline(loop)})`);
          option.value = loop.name;
          return option;
        }),
      );
      // Kept across a reload of the file; otherwise the first, so Loop always has one picked when there is one.
      loopSelect.value = next.some((loop) => loop.name === picked) ? picked : (next[0]?.name ?? '');
      loopSelect.hidden = next.length === 0;
      loopEmpty.hidden = next.length > 0;
      loopEmpty.textContent = error ? `Could not read loops: ${error}` : 'No loops yet. Add one to the loops file named in Settings, under Configuration.';
      renderLoop();
      // With no loop to pick, a review falls back to From prompt rather than a Loop that cannot start.
      if (review && next.length === 0 && start.value() === 'loop') {
        start.select('prompt');
        syncStart();
      }
    },
    setTemplates(next, error) {
      templatePicker.setTeam(next, error);
    },
    setRepos(next) {
      repos = next;
      renderRepos();
    },
    setPrThreads(message) {
      if (message.url !== review?.url) return;
      if (message.error) threadsEl.replaceChildren(el('div', `Could not load review comments: ${message.error}`, 'threads-empty'));
      else threadsEl.replaceChildren(...renderThreads(message.threads, message.total));
    },
    get review() {
      return review;
    },
    setPrDetails(url, details, error) {
      if (details) detailsCache.set(url, details);
      if (url !== review?.url) return;
      detailsEl.classList.remove('refreshing');
      const cached = detailsCache.get(url);
      if (details) paintDetails(...renderDetails(details));
      else if (cached) paintDetails(...renderDetails(cached), el('div', `Could not refresh PR details: ${error}`, 'failing'));
      else paintDetails(el('div', `Could not load PR details: ${error}`, 'failing'));
    },
  };
}
