// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ControlToHelper } from '../../../shared/protocol/protocol';
import type { Workspace } from '../../../shared/protocol/workspace';
import { createCreateView, type CreateView } from './create-view';
import { noteReviewTab } from '../background/tabs';
import { installChrome } from '../../testing/chrome-mock';
import { isolateDocumentListeners, loadPanelHtml, makePrDetails, makeReview, makeWorkspace, lastToast } from '../../testing/fixtures';
import { flush } from '../../testing/flush';

isolateDocumentListeners();

const PR = 'https://github.com/acme/app/pull/12';

let fake: ReturnType<typeof installChrome>;
let view: CreateView;
let sent: ControlToHelper[];
let connected: boolean;
let toggled: number;
let here: { windowId: number | undefined; workspace: Workspace | undefined };
let ticketLink: (ticket: string | null) => string | null;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const sentOfType = <T extends ControlToHelper['type']>(type: T) =>
  sent.filter((message): message is Extract<ControlToHelper, { type: T }> => message.type === type);
const created = () => sentOfType('create')[0]!;

beforeEach(() => {
  fake = installChrome();
  loadPanelHtml();
  sent = [];
  connected = true;
  toggled = 0;
  here = { windowId: undefined, workspace: undefined };
  ticketLink = (ticket) => (ticket ? `https://jira.example.com/browse/${ticket}` : null);
  view = createCreateView({
    send: (message) => connected && (sent.push(message), true),
    onToggle: () => void toggled++,
    here: () => here,
    ticketLink: (ticket) => ticketLink(ticket),
  });
});
afterEach(() => vi.unstubAllGlobals());

/** Opens the view and lets its saved settings load. */
async function open(review?: Parameters<CreateView['show']>[0]) {
  view.show(review);
  await flush();
}
const click = (selector: string) => (document.querySelector(selector) as HTMLElement).click();
const choose = (value: string) => click(`#create-start button[data-value="${value}"]`);
const submit = () => $('create-form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
const type = (id: string, value: string) => (($(id) as HTMLInputElement).value = value);

describe('opening and closing', () => {
  it('opens blank, titled New workspace, and tells the panel', async () => {
    await open();
    expect(view.isOpen).toBe(true);
    expect($('create').hidden).toBe(false);
    expect($('create-title').textContent).toBe('New workspace');
    expect($<HTMLInputElement>('create-name').value).toBe('');
    expect(document.activeElement).toBe($('create-name'));
    expect(toggled).toBe(1);
    expect(view.review).toBeNull();
    expect($('create-details').hidden).toBe(true);
    expect($('create-github').hidden).toBe(true);
  });

  it('says which choice of each segmented control is on', async () => {
    await open();
    const pressed = (id: string) => [...document.querySelectorAll<HTMLButtonElement>(`#${id} button`)].map((b) => b.getAttribute('aria-pressed'));
    expect(pressed('create-start')).toContain('true');
    choose('text');
    expect(document.querySelector('#create-start button[data-value="text"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(pressed('create-start').filter((value) => value === 'true')).toHaveLength(1);
  });

  it('asks the helper for prompts, loops, team templates and repos each time it opens', async () => {
    await open();
    expect(sent).toEqual([{ type: 'listPrompts' }, { type: 'listLoops' }, { type: 'listTemplates' }, { type: 'listRepos' }]);
  });

  it('closes from the X button or Escape, but only when open, and tells the panel once', async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(toggled).toBe(0);

    await open();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(view.isOpen).toBe(false);
    expect($('create').hidden).toBe(true);
    expect(toggled).toBe(2);

    await open();
    click('#create-close');
    expect(view.isOpen).toBe(false);
    view.close();
    expect(toggled).toBe(4);
  });

  it('starts from the top and with nothing left from last time', async () => {
    await open();
    type('create-name', 'old');
    type('create-filter', 'old');
    $('create').scrollTop = 99;
    $('create-close').click();
    await open();
    expect($<HTMLInputElement>('create-name').value).toBe('');
    expect($<HTMLInputElement>('create-filter').value).toBe('');
    expect($('create').scrollTop).toBe(0);
  });

  it('keeps what was filled in when another view takes its place, and puts it back over the remembered choices', async () => {
    fake.storage.local.newWorktree = false;
    here = { windowId: 1, workspace: undefined };
    await open();
    type('create-name', 'PROJ-123 fix login');
    type('create-tabs', 'https://example.com/a');
    choose('text');
    type('create-message-text', 'Start with the failing test.');
    $<HTMLInputElement>('create-worktree').click();
    click('#create-color .swatch[data-group="blue"]');
    click('#create-window [data-value="new"]');
    view.close();
    await open();
    expect($<HTMLInputElement>('create-name').value).toBe('PROJ-123 fix login');
    expect($<HTMLTextAreaElement>('create-tabs').value).toBe('https://example.com/a');
    expect($('create-message').hidden).toBe(false);
    submit();
    expect(created()).toMatchObject({
      name: 'PROJ-123 fix login',
      windowId: null,
      prompt: 'Start with the failing test.',
      color: 'blue',
      worktree: expect.any(String),
    });
    // Made, so there is nothing left to come back to.
    await open();
    expect($<HTMLInputElement>('create-name').value).toBe('');
  });

  it('gives a draft back only to what it was for', async () => {
    await open();
    type('create-name', 'mine');
    view.close();
    await open(makeReview({ url: PR }));
    expect($<HTMLInputElement>('create-name').value).toBe('app#12');
  });
});

describe('for a review request', () => {
  const review = makeReview({ url: PR, ticket: 'PROJ-123', title: 'Add the thing' });

  it('is named for the PR, titled with its chip, and starts on Loop with the loop picker focused', async () => {
    await open(review);
    expect(view.review).toBe(review);
    expect($<HTMLInputElement>('create-name').value).toBe('app#12');
    expect($('create-title').querySelector('.ref-chip')?.textContent).toBe('app#12');
    expect($('create-title').textContent).toContain('Add the thing');
    expect($('create-title').title).toBe('Add the thing');
    expect($('create-loop').hidden).toBe(false);
    expect($('create-prompt').hidden).toBe(true);
    expect(document.activeElement).toBe($('create-loop-select'));
    expect($<HTMLTextAreaElement>('create-tabs').value).toBe(PR);
    expect($('create-templates').hidden).toBe(true);
  });

  it('asks for the details and comments, and shows loading until they arrive', async () => {
    await open(review);
    expect(sent).toContainEqual({ type: 'prDetails', url: PR });
    expect(sent).toContainEqual({ type: 'prThreads', url: PR });
    expect($('create-details').textContent).toContain('Loading PR details…');
    expect($('create-threads').textContent).toBe('Loading review comments…');
    expect($('create-details').hidden).toBe(false);
    expect($('create-github').hidden).toBe(false);
  });

  it('offers the ticket in Jira when a site is configured, and not otherwise', async () => {
    await open(review);
    expect($('create-ticket').hidden).toBe(false);
    expect($('create-ticket').textContent).toContain('PROJ-123 in Jira');
    click('#create-ticket');
    expect(fake.mock.tabs.create).toHaveBeenCalledWith({ url: 'https://jira.example.com/browse/PROJ-123' });

    ticketLink = () => null;
    await open(review);
    expect($('create-ticket').hidden).toBe(true);
    fake.mock.tabs.create.mockClear();
    click('#create-ticket');
    expect(fake.mock.tabs.create).not.toHaveBeenCalled();
  });

  it('starts in the repo the PR belongs to when that repo is listed, else the default directory', async () => {
    await open(review);
    view.setRepos([
      { name: 'web', path: '/Users/me/web', root: '/Users/me' },
      { name: 'app', path: '/Users/me/app', root: '/Users/me' },
    ]);
    expect($<HTMLSelectElement>('create-repo').value).toBe('/Users/me/app');

    await open(makeReview({ repo: 'acme/other', url: 'u2' }));
    expect($<HTMLSelectElement>('create-repo').value).toBe('');
  });

  it('starts from the last repo but never the tabs of an earlier workspace', async () => {
    fake.storage.local.newRepo = '/Users/me/web';
    fake.storage.local.newTabs = 'https://example.com/';
    await open();
    view.setRepos([{ name: 'web', path: '/Users/me/web', root: '/Users/me' }]);
    expect($<HTMLSelectElement>('create-repo').value).toBe('/Users/me/web');
    expect($<HTMLTextAreaElement>('create-tabs').value).toBe('');

    await open(review);
    expect($<HTMLSelectElement>('create-repo').value).toBe('');
    expect($<HTMLTextAreaElement>('create-tabs').value).toBe(review.url);
  });

  describe('details', () => {
    it('shows the details when they arrive, and the comments', async () => {
      await open(review);
      view.setPrDetails(PR, makePrDetails({ head: 'feature/x' }), null);
      expect($('create-details').querySelector('.branches code')?.textContent).toBe('feature/x');
      view.setPrThreads({ type: 'prThreads', url: PR, threads: [], total: 0, error: null });
      expect($('create-threads').textContent).toBe('No review comments.');
    });

    it('ignores details and comments for a different PR', async () => {
      await open(review);
      view.setPrDetails('https://github.com/acme/app/pull/99', makePrDetails(), null);
      view.setPrThreads({ type: 'prThreads', url: 'other', threads: [], total: 0, error: null });
      expect($('create-details').textContent).toContain('Loading PR details…');
      expect($('create-threads').textContent).toBe('Loading review comments…');
    });

    it('says why details could not load', async () => {
      await open(review);
      view.setPrDetails(PR, null, 'gh failed');
      expect($('create-details').textContent).toContain('Could not load PR details: gh failed');
      view.setPrThreads({ type: 'prThreads', url: PR, threads: [], total: 0, error: 'rate limited' });
      expect($('create-threads').textContent).toBe('Could not load review comments: rate limited');
    });

    it('shows earlier details at once when the PR is reopened, and keeps them if the refresh fails', async () => {
      await open(review);
      view.setPrDetails(PR, makePrDetails({ head: 'feature/x' }), null);
      view.close();

      await open(review);
      expect($('create-details').querySelector('.branches code')?.textContent).toBe('feature/x');
      expect($('create-details').classList.contains('refreshing')).toBe(true);

      view.setPrDetails(PR, null, 'offline');
      expect($('create-details').classList.contains('refreshing')).toBe(false);
      expect($('create-details').querySelector('.branches code')?.textContent).toBe('feature/x');
      expect($('create-details').textContent).toContain('Could not refresh PR details: offline');
    });

    it('remembers details that arrive after the view was closed, for next time', async () => {
      await open(review);
      view.close();
      view.setPrDetails(PR, makePrDetails({ head: 'late' }), null);
      await open(review);
      expect($('create-details').querySelector('.branches code')?.textContent).toBe('late');
    });
  });

  it('opens the PR in the workspace when the GitHub button is pressed, noting the tab so a new workspace takes it', async () => {
    const { windowId } = fake.addWindow();
    here = { windowId, workspace: makeWorkspace({ windowId, groupId: null }) };
    await open(review);
    click('#create-github');
    await flush();
    expect(fake.urls(windowId)).toContain(PR);
    expect(fake.storage.session.reviewTab).toMatchObject({ url: PR });
  });

  it('does not note the tab when the PR was already open', async () => {
    const { windowId } = fake.addWindow();
    fake.addTab(windowId, PR);
    here = { windowId, workspace: makeWorkspace({ windowId }) };
    await open(review);
    click('#create-github');
    await flush();
    expect(fake.storage.session.reviewTab).toBeUndefined();
    void noteReviewTab;
  });
});

describe('prompts', () => {
  const prompts = [
    { section: 'Review', text: '/review PR-URL' },
    { section: 'Review', text: 'Summarise PR-URL for PROJ-XXX' },
    { section: 'Plan', text: 'Plan the work' },
    { section: '', text: 'Anything' },
  ];
  const cards = () => [...document.querySelectorAll<HTMLElement>('#create-prompts .prompt')];

  const tabs = () => [...document.querySelectorAll<HTMLButtonElement>('#create-prompts .prompt-tabs button')];
  const filterBy = (query: string) => {
    type('create-filter', query);
    $('create-filter').dispatchEvent(new Event('input'));
  };

  it('puts each section in a tab with its count, showing the first, splitting a leading command from the text', async () => {
    await open();
    view.setPrompts(prompts, null);
    expect(tabs().map((tab) => tab.firstChild?.textContent)).toEqual(['Review', 'Plan', 'Prompts']);
    expect(tabs().map((tab) => tab.querySelector('.count')?.textContent)).toEqual(['2', '1', '1']);
    expect(tabs().map((tab) => tab.classList.contains('active'))).toEqual([true, false, false]);
    expect(document.querySelector('#create-prompts h3')).toBeNull();
    expect(cards().map((card) => card.title)).toEqual(['/review PR-URL', 'Summarise PR-URL for PROJ-XXX']);
    expect(cards()[0]!.querySelector('code')?.textContent).toBe('/review');
  });

  it('switches tab on a click, and keeps it when the view opens again', async () => {
    await open();
    view.setPrompts(prompts, null);
    tabs()[1]!.click();
    expect(tabs().map((tab) => tab.classList.contains('active'))).toEqual([false, true, false]);
    expect(cards().map((card) => card.title)).toEqual(['Plan the work']);
    view.close();
    await open();
    view.setPrompts(prompts, null);
    expect(cards().map((card) => card.title)).toEqual(['Plan the work']);
  });

  it('lists every match under section headings instead of tabs while filtering', async () => {
    await open();
    view.setPrompts(prompts, null);
    filterBy('pr-url');
    expect(tabs()).toEqual([]);
    expect([...document.querySelectorAll('#create-prompts h3')].map((h) => h.firstChild?.textContent)).toEqual(['Review']);
    filterBy('');
    expect(tabs()).toHaveLength(3);
  });

  it('skips the tabs when there is only one section', async () => {
    await open();
    view.setPrompts([{ section: 'S', text: 'Do it' }], null);
    expect(tabs()).toEqual([]);
    expect(document.querySelector('#create-prompts h3')?.firstChild?.textContent).toBe('S');
  });

  it('filters on section and text', async () => {
    await open();
    view.setPrompts(prompts, null);
    filterBy('plan');
    expect(cards().map((card) => card.title)).toEqual(['Plan the work']);
    filterBy('nothing like it');
    expect(cards()).toEqual([]);
  });

  it('shows an error from reading them, and clears it', async () => {
    await open();
    view.setPrompts([], 'no prompts file');
    expect($('create-error').hidden).toBe(false);
    expect($('create-error').textContent).toBe('Could not read prompts: no prompts file');
    view.setPrompts(prompts, null);
    expect($('create-error').hidden).toBe(true);
  });

  it('fills PR-URL and the ticket from the review when one is picked, and lets it be changed', async () => {
    await open(makeReview({ url: PR, ticket: 'PROJ-123' }));
    view.setPrompts(prompts, null);
    cards()[1]!.click();
    expect($('create-chosen').hidden).toBe(false);
    expect($('create-choose').hidden).toBe(true);
    expect($<HTMLTextAreaElement>('create-text').value).toBe(`Summarise ${PR} for PROJ-123`);
    expect(document.activeElement).toBe($('create-text'));

    click('#create-change');
    expect($('create-choose').hidden).toBe(false);
    expect($('create-chosen').hidden).toBe(true);
  });

  it('leaves the placeholders in a prompt when there is no review to fill them from', async () => {
    await open();
    choose('prompt');
    view.setPrompts(prompts, null);
    cards()[1]!.click();
    expect($<HTMLTextAreaElement>('create-text').value).toBe('Summarise PR-URL for PROJ-XXX');
  });
});

describe('the first message', () => {
  it('shows the prompt picker, the message box or nothing, as chosen', async () => {
    await open();
    // From prompt is the default.
    expect([$('create-prompt').hidden, $('create-message').hidden]).toEqual([false, true]);
    choose('text');
    expect([$('create-prompt').hidden, $('create-message').hidden]).toEqual([true, false]);
    expect(document.activeElement).toBe($('create-message-text'));
    choose('blank');
    expect([$('create-prompt').hidden, $('create-message').hidden]).toEqual([true, true]);
    choose('prompt');
    expect([$('create-prompt').hidden, $('create-message').hidden]).toEqual([false, true]);
    expect(document.activeElement).toBe($('create-filter'));
  });
});

describe('model, colour and window controls', () => {
  it('offers Default and each model alias, and restores the last pick', async () => {
    fake.storage.local.newModel = 'sonnet';
    await open();
    expect([...$<HTMLSelectElement>('create-model').options].map((option) => option.textContent)).toEqual(['Default', 'fable', 'opus', 'sonnet', 'haiku']);
    expect($<HTMLSelectElement>('create-model').value).toBe('sonnet');
  });

  it('offers Code Mode as claude has it, on, or off, restores the last pick and sends it', async () => {
    fake.storage.local.newCodeMode = 'off';
    await open();
    const select = $<HTMLSelectElement>('create-code-mode');
    expect([...select.options].map((option) => option.value)).toEqual(['', 'on', 'off']);
    expect(select.value).toBe('off');
    type('create-name', 'w');
    submit();
    expect(created()).toMatchObject({ name: 'w', codeMode: false });
    await flush();

    await open();
    type('create-name', 'x');
    type('create-code-mode', 'on');
    submit();
    expect(sentOfType('create').at(-1)).toMatchObject({ name: 'x', codeMode: true });
    await flush();
    expect(fake.storage.local).toMatchObject({ newCodeMode: 'on' });

    fake.storage.local.newCodeMode = 'sometimes';
    await open();
    expect(select.value).toBe('');
    type('create-name', 'y');
    submit();
    expect(sentOfType('create').at(-1)).toMatchObject({ name: 'y' });
    expect(sentOfType('create').at(-1)).not.toHaveProperty('codeMode');
  });

  it('ignores a saved model that is no longer offered', async () => {
    fake.storage.local.newModel = 'retired';
    await open();
    expect($<HTMLSelectElement>('create-model').value).toBe('');
  });

  it('has a swatch for each colour and one for none, picking one at a time, cleared on each open', async () => {
    await open();
    const swatches = [...document.querySelectorAll<HTMLButtonElement>('#create-color .swatch')];
    expect(swatches).toHaveLength(10);
    expect(swatches[0]!.title).toBe('No color');
    expect(swatches[0]!.classList.contains('selected')).toBe(true);
    swatches[2]!.click();
    expect(swatches.map((swatch) => swatch.classList.contains('selected'))).toEqual([false, false, true, false, false, false, false, false, false, false]);
    // A screen reader hears which one is chosen, and what each is called.
    expect(swatches.map((swatch) => swatch.getAttribute('aria-pressed'))).toEqual([
      'false',
      'false',
      'true',
      'false',
      'false',
      'false',
      'false',
      'false',
      'false',
      'false',
    ]);
    expect(swatches[0]!.getAttribute('aria-label')).toBe('No color');
    await open();
    expect(swatches[2]!.classList.contains('selected')).toBe(false);
    expect(swatches[0]!.classList.contains('selected')).toBe(true);
  });

  it('can only use this window when the panel is in one, and says it joins as a tab group', async () => {
    await open();
    const thisWindow = document.querySelector<HTMLButtonElement>('#create-window [data-value="here"]')!;
    expect(thisWindow.disabled).toBe(true);

    here = { windowId: 5, workspace: makeWorkspace() };
    await open();
    expect(thisWindow.disabled).toBe(false);
    expect(thisWindow.title).toBe('Joins this window as a tab group');
    here = { windowId: 5, workspace: undefined };
    await open();
    expect(thisWindow.title).toBe('');
  });

  it('starts in this window when it is possible, unless a new window was chosen last time', async () => {
    await open();
    expect(document.querySelector('#create-window .active')?.getAttribute('data-value')).toBe('new');
    // Nothing saved yet: a new window opens without the side panel, which looks like the extension closed.
    here = { windowId: 5, workspace: undefined };
    await open();
    expect(document.querySelector('#create-window .active')?.getAttribute('data-value')).toBe('here');
    here = { windowId: 5, workspace: makeWorkspace({ windowId: 5 }) };
    await open();
    expect(document.querySelector('#create-window .active')?.getAttribute('data-value')).toBe('here');
    fake.storage.local.useThisWindow = false;
    await open();
    expect(document.querySelector('#create-window .active')?.getAttribute('data-value')).toBe('new');
  });
});

describe('creating', () => {
  it('sends only what was filled in, and closes', async () => {
    await open();
    type('create-name', '  my workspace  ');
    submit();
    expect(created()).toEqual({ type: 'create', name: 'my workspace', windowId: null });
    expect(view.isOpen).toBe(false);
  });

  it('does nothing without a name', async () => {
    await open();
    type('create-name', '   ');
    submit();
    expect(sentOfType('create')).toEqual([]);
    expect(view.isOpen).toBe(true);
  });

  it('sends the model, colour, directory and tabs chosen', async () => {
    await open();
    view.setRepos([{ name: 'app', path: '/Users/me/app', root: '/Users/me' }]);
    type('create-name', 'w');
    type('create-model', 'haiku');
    type('create-repo', '/Users/me/app');
    type('create-tabs', 'example.com/a\nhttps://example.com/b');
    (document.querySelectorAll('#create-color .swatch')[3] as HTMLElement).click();
    submit();
    expect(created()).toEqual({
      type: 'create',
      name: 'w',
      windowId: null,
      urls: ['https://example.com/a', 'https://example.com/b'],
      model: 'haiku',
      color: 'red',
      cwd: '/Users/me/app',
    });
  });

  it('asks for a worktree named for the workspace, or for the branch typed, and remembers the choice', async () => {
    await open();
    view.setRepos([{ name: 'app', path: '/Users/me/app', root: '/Users/me' }]);
    type('create-repo', '/Users/me/app');
    expect($('create-branch').hidden).toBe(true);
    ($('create-worktree') as HTMLInputElement).click();
    expect($('create-branch').hidden).toBe(false);
    type('create-name', 'PROJ-9 fix');
    $('create-name').dispatchEvent(new Event('input', { bubbles: true }));
    expect(($('create-branch') as HTMLInputElement).value).toBe('PROJ-9-fix');
    submit();
    expect(created()).toMatchObject({ name: 'PROJ-9 fix', cwd: '/Users/me/app', worktree: 'PROJ-9-fix' });
    expect(fake.storage.local.newWorktree).toBe(true);

    sent.length = 0;
    await open();
    expect(($('create-worktree') as HTMLInputElement).checked).toBe(true);
    type('create-name', 'w');
    type('create-branch', 'feat/mine');
    $('create-branch').dispatchEvent(new Event('input', { bubbles: true }));
    type('create-name', 'other');
    $('create-name').dispatchEvent(new Event('input', { bubbles: true }));
    expect(($('create-branch') as HTMLInputElement).value).toBe('feat/mine');
    submit();
    expect(created()).toMatchObject({ name: 'other', worktree: 'feat/mine' });
  });

  it("offers the PR's branch for a review's worktree", async () => {
    await open(makeReview({ url: PR, branch: 'feat/pr-1' }));
    choose('blank');
    ($('create-worktree') as HTMLInputElement).click();
    expect(($('create-branch') as HTMLInputElement).value).toBe('feat/pr-1');
    submit();
    expect(created()).toMatchObject({ pr: PR, worktree: 'feat/pr-1' });
  });

  it('refuses a branch name git would, and sends no worktree when the box is off', async () => {
    await open();
    ($('create-worktree') as HTMLInputElement).click();
    type('create-name', 'w');
    type('create-branch', 'bad..name');
    submit();
    expect(sentOfType('create')).toHaveLength(0);
    expect(($('create-branch') as HTMLInputElement).validationMessage).toContain('branch');
    ($('create-worktree') as HTMLInputElement).click();
    submit();
    expect(created()).toEqual({ type: 'create', name: 'w', windowId: null });
  });

  it('sends a typed message with the same PR-URL and ticket fill-in', async () => {
    await open(makeReview({ url: PR, ticket: 'PROJ-123' }));
    choose('text');
    type('create-message-text', '  Look at PR-URL for PROJ-XXX  ');
    submit();
    expect(created()).toMatchObject({ prompt: `Look at ${PR} for PROJ-123`, pr: PR, urls: [PR] });
  });

  it('sends the prompt that was picked, as edited', async () => {
    await open();
    choose('prompt');
    view.setPrompts([{ section: 'S', text: 'Do it' }], null);
    (document.querySelector('#create-prompts .prompt') as HTMLElement).click();
    type('create-text', 'Do it, but better');
    type('create-name', 'w');
    submit();
    expect(created()).toMatchObject({ prompt: 'Do it, but better' });
  });

  it('will not create with the message box chosen but empty, and focuses it', async () => {
    await open();
    type('create-name', 'w');
    choose('text');
    submit();
    expect(sentOfType('create')).toEqual([]);
    expect(document.activeElement).toBe($('create-message-text'));
  });

  it('starts From prompt, and creates with no first message when none is picked', async () => {
    await open();
    expect($('create-start').querySelector('.active')!.getAttribute('data-value')).toBe('prompt');
    type('create-name', 'w');
    submit();
    expect(created()).toEqual({ type: 'create', name: 'w', windowId: null });
  });

  it('prefills a review workspace with its PR, and sends what is left in the box', async () => {
    await open(makeReview({ url: PR }));
    choose('blank');
    type('create-tabs', `${PR}\nexample.com/a`);
    submit();
    expect(created()).toMatchObject({ pr: PR, urls: [PR, 'https://example.com/a'] });
  });

  it('opens a review workspace without its PR when it is cleared from the box', async () => {
    await open(makeReview({ url: PR }));
    choose('blank');
    type('create-tabs', 'example.com/a');
    submit();
    expect(created()).toMatchObject({ pr: PR, urls: ['https://example.com/a'] });
  });

  it('starts a new workspace with empty tabs after a review', async () => {
    await open(makeReview({ url: PR }));
    await open();
    expect($<HTMLTextAreaElement>('create-tabs').value).toBe('');
  });

  it('refuses a tab that is not a web address, with the reason', async () => {
    await open();
    type('create-name', 'w');
    type('create-tabs', 'ftp://example.com/x');
    submit();
    expect($<HTMLTextAreaElement>('create-tabs').validationMessage).toBe('Not a web address: ftp://example.com/x');
    expect(sentOfType('create')).toEqual([]);
    expect(view.isOpen).toBe(true);
  });

  it('clears the tab refusal once the tabs are edited', async () => {
    await open();
    type('create-name', 'w');
    type('create-tabs', 'ftp://example.com/x');
    submit();
    const tabs = $<HTMLTextAreaElement>('create-tabs');
    expect(tabs.validity.valid).toBe(false);
    tabs.value = '';
    tabs.dispatchEvent(new Event('input'));
    expect(tabs.validity.valid).toBe(true);
  });

  it('refuses more than twenty tabs', async () => {
    await open();
    type('create-name', 'w');
    type('create-tabs', Array.from({ length: 21 }, (_, index) => `example.com/${index}`).join('\n'));
    submit();
    expect($<HTMLTextAreaElement>('create-tabs').validationMessage).toBe('At most 20 tabs');
    expect(sentOfType('create')).toEqual([]);
  });

  it('remembers the model, repo and window for next time, but not tabs or a review’s repo', async () => {
    await open();
    view.setRepos([{ name: 'app', path: '/Users/me/app', root: '/Users/me' }]);
    type('create-name', 'w');
    type('create-model', 'opus');
    type('create-repo', '/Users/me/app');
    type('create-tabs', ' example.com/a ');
    submit();
    await flush();
    expect(fake.storage.local).toMatchObject({ newModel: 'opus', newRepo: '/Users/me/app', useThisWindow: false });
    expect(fake.storage.local).not.toHaveProperty('newTabs');

    await open(makeReview({ url: PR }));
    choose('blank');
    type('create-model', 'haiku');
    type('create-repo', '');
    type('create-tabs', 'example.com/z');
    submit();
    await flush();
    expect(fake.storage.local).toMatchObject({ newModel: 'haiku', newRepo: '/Users/me/app' });
  });

  describe('in this window', () => {
    it('adopts a window that holds no workspace, opening the tabs it does not already have', async () => {
      const { windowId } = fake.addWindow('https://example.com/a');
      here = { windowId, workspace: undefined };
      await open();
      click('#create-window [data-value="here"]');
      type('create-name', 'w');
      type('create-tabs', 'example.com/a\nexample.com/b');
      submit();
      await flush();
      expect(created()).toMatchObject({ windowId, urls: ['https://example.com/a', 'https://example.com/b'] });
      expect(created()).not.toHaveProperty('group');
      expect(fake.urls(windowId)).toEqual(['https://example.com/a', 'https://example.com/b']);
    });

    it('asks for a tab group when the window already holds a workspace, and opens no tabs itself', async () => {
      const { windowId } = fake.addWindow();
      here = { windowId, workspace: makeWorkspace({ windowId }) };
      await open();
      click('#create-window [data-value="here"]');
      type('create-name', 'w');
      type('create-tabs', 'example.com/a');
      submit();
      await flush();
      expect(created()).toMatchObject({ windowId, group: true });
      expect(fake.mock.tabs.create).not.toHaveBeenCalled();
    });

    it('keeps the form and opens no tabs when the helper is not connected', async () => {
      connected = false;
      const { windowId } = fake.addWindow();
      here = { windowId, workspace: undefined };
      await open();
      click('#create-window [data-value="here"]');
      type('create-name', 'w');
      type('create-tabs', 'example.com/a');
      submit();
      await flush();
      expect(view.isOpen).toBe(true);
      expect($<HTMLInputElement>('create-name').value).toBe('w');
      expect(lastToast()?.kind).toBe('bad');
      expect(lastToast()?.text).toContain('not connected');
      expect(fake.mock.tabs.create).not.toHaveBeenCalled();
    });

    it('opens a new window when this one is not possible', async () => {
      await open();
      click('#create-window [data-value="here"]');
      type('create-name', 'w');
      submit();
      expect(created().windowId).toBeNull();
    });
  });
});

describe('starting a loop from ⌘K', () => {
  it('makes the workspace as the form last was, without opening it', async () => {
    here = { windowId: 7, workspace: makeWorkspace({ id: 'a', windowId: 7 }) };
    Object.assign(fake.storage.local, { useThisWindow: true, newRepo: '/Users/me/app', newModel: 'opus', newCodeMode: 'off', newWorktree: true });
    await view.startLoop('PROJ-123', 'Quest ticket');
    expect(created()).toEqual({
      type: 'create',
      name: 'PROJ-123',
      windowId: 7,
      group: true,
      model: 'opus',
      codeMode: false,
      cwd: '/Users/me/app',
      worktree: 'PROJ-123',
      loop: 'Quest ticket',
    });
    expect(view.isOpen).toBe(false);
  });

  it('leaves out the worktree when the name makes no branch, since the helper drops a message with an empty one', async () => {
    fake.storage.local.newWorktree = true;
    await view.startLoop('修复', 'Quest ticket');
    expect(created()).not.toHaveProperty('worktree');
  });

  it('opens a new window when that was the last choice, and says so when the helper is away', async () => {
    here = { windowId: 7, workspace: undefined };
    fake.storage.local.useThisWindow = false;
    await view.startLoop('PROJ-123', 'Quest ticket');
    expect(created()).toEqual({ type: 'create', name: 'PROJ-123', windowId: null, loop: 'Quest ticket' });
    connected = false;
    await view.startLoop('PROJ-124', 'Quest ticket');
    expect(lastToast()?.kind).toBe('bad');
  });
});

describe('templates', () => {
  const template = {
    id: 't1',
    name: 'Web',
    repo: '/Users/me/web',
    model: 'sonnet',
    tabs: 'https://example.com/',
    message: 'Start here',
    window: 'here' as const,
    worktree: false,
  };

  it('lists the saved templates, with None first, hiding the box for a review', async () => {
    fake.storage.local.templates = [template];
    await open();
    expect([...$<HTMLSelectElement>('create-template').options].map((option) => option.textContent)).toEqual(['None', 'Web']);
    expect($('create-templates').hidden).toBe(false);
    await open(makeReview());
    expect($('create-templates').hidden).toBe(true);
  });

  it('fills the form from a template, leaving the name alone', async () => {
    fake.storage.local.templates = [template];
    here = { windowId: 5, workspace: undefined };
    await open();
    view.setRepos([{ name: 'web', path: '/Users/me/web', root: '/Users/me' }]);
    type('create-name', 'mine');
    type('create-template', 't1');
    $('create-template').dispatchEvent(new Event('change'));
    expect($<HTMLInputElement>('create-name').value).toBe('mine');
    expect($<HTMLSelectElement>('create-repo').value).toBe('/Users/me/web');
    expect($<HTMLSelectElement>('create-model').value).toBe('sonnet');
    expect($<HTMLTextAreaElement>('create-tabs').value).toBe('https://example.com/');
    expect($<HTMLTextAreaElement>('create-message-text').value).toBe('Start here');
    expect(document.querySelector('#create-start .active')?.getAttribute('data-value')).toBe('text');
    expect(document.querySelector('#create-window .active')?.getAttribute('data-value')).toBe('here');
    expect($('template-delete').hidden).toBe(false);
  });

  it('falls back to a new window or the default repo when a template points at something unavailable', async () => {
    fake.storage.local.templates = [{ ...template, repo: '/gone', model: 'retired', message: '' }];
    await open();
    type('create-template', 't1');
    $('create-template').dispatchEvent(new Event('change'));
    expect($<HTMLSelectElement>('create-repo').value).toBe('');
    expect($<HTMLSelectElement>('create-model').value).toBe('');
    expect(document.querySelector('#create-window .active')?.getAttribute('data-value')).toBe('new');
    expect(document.querySelector('#create-start .active')?.getAttribute('data-value')).toBe('blank');
  });

  it('saves the form as a template under a name, and selects it', async () => {
    await open();
    choose('text');
    type('create-message-text', ' hello ');
    type('create-tabs', ' example.com/a ');
    click('#template-save');
    expect($('template-name-row').hidden).toBe(false);
    expect(document.activeElement).toBe($('template-name'));
    type('template-name', ' Mine ');
    click('#template-confirm');
    await flush();

    const [saved] = fake.storage.local.templates as { name: string; message: string; tabs: string; window: string }[];
    expect(saved).toMatchObject({ name: 'Mine', message: 'hello', tabs: 'example.com/a', window: 'new' });
    expect($('template-name-row').hidden).toBe(true);
    expect($<HTMLSelectElement>('create-template').selectedOptions[0]?.textContent).toBe('Mine');
    expect($('template-delete').hidden).toBe(false);
  });

  it("lists the team's templates under their own heading, applies one, and never offers to delete it", async () => {
    fake.storage.local.templates = [template];
    await open();
    expect(sentOfType('listTemplates')).toHaveLength(1);
    view.setTemplates([{ ...template, id: 'team:0', name: 'Team review', repo: '/Users/me/team', worktree: true }], null);
    view.setRepos([{ name: 'team', path: '/Users/me/team', root: '/Users/me' }]);
    const select = $<HTMLSelectElement>('create-template');
    expect([...select.options].map((option) => option.textContent)).toEqual(['None', 'Web', 'Team review']);
    expect(select.querySelector('optgroup')!.label).toBe('Team');
    type('create-template', 'team:0');
    select.dispatchEvent(new Event('change'));
    expect($<HTMLSelectElement>('create-repo').value).toBe('/Users/me/team');
    expect(($('create-worktree') as HTMLInputElement).checked).toBe(true);
    expect($('template-delete').hidden).toBe(true);
    view.setTemplates([], 'cannot read /team/templates.json');
    expect([...select.options].map((option) => option.textContent)).toEqual(['None', 'Web']);
    expect($('create-templates').title).toContain('cannot read');
  });

  it('keeps whether a template starts in a worktree', async () => {
    fake.storage.local.templates = [{ ...template, id: 't2', name: 'Tree', worktree: true }];
    await open();
    type('create-template', 't2');
    $('create-template').dispatchEvent(new Event('change'));
    expect(($('create-worktree') as HTMLInputElement).checked).toBe(true);
    expect($('create-branch').hidden).toBe(false);
    click('#template-save');
    type('template-name', 'Tree');
    click('#template-confirm');
    await flush();
    expect((fake.storage.local.templates as { worktree: boolean }[])[0]).toMatchObject({ name: 'Tree', worktree: true });
  });

  it('saves a picked prompt as it was edited, and no message for a blank start', async () => {
    await open();
    choose('prompt');
    view.setPrompts([{ section: 'S', text: 'Do it' }], null);
    (document.querySelector('#create-prompts .prompt') as HTMLElement).click();
    type('create-text', 'Edited');
    click('#template-save');
    type('template-name', 'P');
    click('#template-confirm');
    await flush();
    choose('blank');
    click('#template-save');
    type('template-name', 'B');
    click('#template-confirm');
    await flush();
    expect((fake.storage.local.templates as { name: string; message: string }[]).map((t) => [t.name, t.message])).toEqual([
      ['P', 'Edited'],
      ['B', ''],
    ]);
  });

  it('replaces a template of the same name, offering its name when saving over a selected one', async () => {
    fake.storage.local.templates = [template];
    await open();
    type('create-template', 't1');
    $('create-template').dispatchEvent(new Event('change'));
    click('#template-save');
    expect($<HTMLInputElement>('template-name').value).toBe('Web');
    type('template-name', 'web');
    click('#template-confirm');
    await flush();
    const saved = fake.storage.local.templates as { id: string; name: string }[];
    expect(saved).toHaveLength(1);
    expect(saved[0]!.id).toBe('t1');
  });

  it('does not save without a name, and Enter saves while Escape cancels without closing the view', async () => {
    await open();
    click('#template-save');
    type('template-name', '  ');
    click('#template-confirm');
    await flush();
    expect(fake.storage.local.templates).toBeUndefined();

    type('template-name', 'Quick');
    const enter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true, bubbles: true });
    $('template-name').dispatchEvent(enter);
    await flush();
    expect(enter.defaultPrevented).toBe(true);
    expect(fake.storage.local.templates).toHaveLength(1);

    click('#template-save');
    $('template-name').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect($('template-name-row').hidden).toBe(true);
    expect(view.isOpen).toBe(true);
  });

  it('deletes the selected template', async () => {
    fake.storage.local.templates = [template, { ...template, id: 't2', name: 'Other' }];
    await open();
    type('create-template', 't1');
    $('create-template').dispatchEvent(new Event('change'));
    click('#template-delete');
    await flush();
    expect((fake.storage.local.templates as { id: string }[]).map((t) => t.id)).toEqual(['t2']);
    expect($('template-delete').hidden).toBe(true);
    expect([...$<HTMLSelectElement>('create-template').options].map((option) => option.textContent)).toEqual(['None', 'Other']);
  });

  it('ignores stored templates that are malformed', async () => {
    fake.storage.local.templates = [{ id: 'x' }, null, 'junk', template];
    await open();
    expect([...$<HTMLSelectElement>('create-template').options].map((option) => option.textContent)).toEqual(['None', 'Web']);
  });
});

describe('repos', () => {
  it('lists each repo, telling apart ones that share a name by their folder', async () => {
    await open();
    view.setRepos([
      { name: 'app', path: '/Users/me/a/app', root: '/Users/me/a' },
      { name: 'app', path: '/Users/me/b/app', root: '/Users/me/b' },
      { name: 'web', path: '/Users/me/a/web', root: '/Users/me/a' },
    ]);
    expect([...$<HTMLSelectElement>('create-repo').options].map((option) => option.textContent)).toEqual([
      'Default directory',
      'app (/Users/me/a)',
      'app (/Users/me/b)',
      'web',
    ]);
  });

  it('keeps the repo picked while the list refreshes, and applies the saved one once it arrives', async () => {
    fake.storage.local.newRepo = '/Users/me/web';
    await open();
    const repos = [
      { name: 'app', path: '/Users/me/app', root: '/Users/me' },
      { name: 'web', path: '/Users/me/web', root: '/Users/me' },
    ];
    view.setRepos(repos);
    expect($<HTMLSelectElement>('create-repo').value).toBe('/Users/me/web');
    type('create-repo', '/Users/me/app');
    $('create-repo').dispatchEvent(new Event('change'));
    view.setRepos(repos);
    expect($<HTMLSelectElement>('create-repo').value).toBe('/Users/me/app');
  });

  it('keeps a deliberate choice of the default directory when the list arrives', async () => {
    fake.storage.local.newRepo = '/Users/me/web';
    await open();
    type('create-repo', '');
    $('create-repo').dispatchEvent(new Event('change'));
    view.setRepos([{ name: 'web', path: '/Users/me/web', root: '/Users/me' }]);
    expect($<HTMLSelectElement>('create-repo').value).toBe('');
  });
});

describe('starting with a loop', () => {
  const REVIEW = {
    name: 'Review PR',
    steps: [
      { prompt: '/code-review PR-URL', gate: false },
      { prompt: 'post it', gate: true },
    ],
  };

  it('asks for the loops, and lists each with its outline and the steps this workspace would be sent', async () => {
    await open(makeReview({ url: PR }));
    expect(sentOfType('listLoops')).toHaveLength(1);
    view.setLoops([REVIEW, { name: 'Ship', steps: [{ prompt: 'ship it', gate: false }] }], null);
    choose('loop');
    expect($('create-loop').hidden).toBe(false);
    expect($('create-prompt').hidden).toBe(true);
    expect([...$<HTMLSelectElement>('create-loop-select').options].map((option) => option.textContent)).toEqual([
      'Review PR (2 steps, gate at 2)',
      'Ship (1 step, no gate)',
    ]);
    expect([...$('create-loop-steps').children].map((li) => [li.textContent, li.className])).toEqual([
      [`/code-review ${PR}`, ''],
      ['post it', 'gate'],
    ]);
  });

  it('creates the workspace with the loop, and no first message of its own', async () => {
    await open();
    view.setLoops([REVIEW], null);
    type('create-name', 'PROJ-1');
    choose('loop');
    submit();
    expect(created()).toMatchObject({ name: 'PROJ-1', loop: 'Review PR' });
    expect(created().prompt).toBeUndefined();
  });

  it('starts a review on Loop, and falls back to From prompt when there are no loops', async () => {
    await open(makeReview({ url: PR }));
    view.setLoops([REVIEW], null);
    expect($('create-start').querySelector('.active')!.getAttribute('data-value')).toBe('loop');
    expect($('create-loop').hidden).toBe(false);
    type('create-name', 'acme/app#1');
    submit();
    expect(created()).toMatchObject({ pr: PR, loop: 'Review PR' });

    await open(makeReview({ url: PR }));
    view.setLoops([], null);
    expect($('create-start').querySelector('.active')!.getAttribute('data-value')).toBe('prompt');
    expect($('create-loop').hidden).toBe(true);
  });

  it('creates nothing when Loop is chosen and there is none, and says where loops come from', async () => {
    await open();
    view.setLoops([], null);
    type('create-name', 'PROJ-1');
    choose('loop');
    expect($('create-loop-empty').hidden).toBe(false);
    expect($('create-loop-empty').textContent).toContain('No loops yet');
    submit();
    expect(sentOfType('create')).toEqual([]);
    view.setLoops([], 'cannot read /team/loops.json');
    expect($('create-loop-empty').textContent).toBe('Could not read loops: cannot read /team/loops.json');
  });
});
