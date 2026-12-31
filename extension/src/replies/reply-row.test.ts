// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ControlToHelper } from '../../../shared/protocol/protocol';
import { installChrome } from '../../testing/chrome-mock';
import { isolateDocumentListeners, loadPanelHtml, makeWorkspace } from '../../testing/fixtures';
import { createReplyRow, type ReplyRow } from './reply-row';

isolateDocumentListeners();

const workspace = makeWorkspace({ id: 'ws-0000000a' });
const TURN_OVER = { type: 'turn_over', message: '' };
/** Claude's input box: what is pasted shows in it, unless `echo` is off, and Enter empties it. */
let box: string | null;
let echo: boolean;
const send = vi.fn((message: ControlToHelper) => {
  if (message.type === 'sendText' && echo) box += message.text.replace(/\s/g, '');
  if (message.type === 'pressEnter') box = '';
});
const showNotice = vi.fn();
const focusTerminal = vi.fn();
let fake: ReturnType<typeof installChrome>;
let row: ReplyRow;

const el = () => document.getElementById('replies') as HTMLDivElement;
const replies = () => [...el().querySelectorAll<HTMLButtonElement>('.reply')];
const texts = () => replies().map((node) => node.querySelector('.reply-text')!.textContent);
const settle = () => vi.advanceTimersByTimeAsync(0);
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** What was pasted, and where Enter was pressed, in order. */
const acts = () => send.mock.calls.flatMap(([m]) => (m.type === 'sendText' ? [m.text] : m.type === 'pressEnter' ? ['⏎'] : []));
const press = (code: string, init: KeyboardEventInit = {}, target: EventTarget = document.body) => {
  const event = new KeyboardEvent('keydown', { code, altKey: true, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
};
const choose = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.popup-menu button')].find((b) => b.textContent === label)!.click();
const rightClick = (node: HTMLElement) => node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));

async function start(prefs: object = {}): Promise<void> {
  fake.storage.local.prefs = prefs;
  row = createReplyRow({ send, readBox: () => box, focusTerminal, showNotice });
  await settle();
  row.setConnected(true);
  row.setBox(true);
}
const ready = () => row.render(workspace, 'idle', TURN_OVER);

/** The row lives as long as its page and never lets go of the window, so one test's row would answer another's focus. */
let onWindow: [string, EventListenerOrEventListenerObject][];

beforeEach(() => {
  onWindow = [];
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation((type: string, listener: EventListenerOrEventListenerObject, options?: unknown) => {
    onWindow.push([type, listener]);
    add(type, listener, options as AddEventListenerOptions);
  });
  vi.useFakeTimers();
  fake = installChrome();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
    },
  );
  loadPanelHtml();
  send.mockClear();
  focusTerminal.mockClear();
  showNotice.mockClear();
  box = '';
  echo = true;
});
afterEach(() => {
  for (const [type, listener] of onWindow) window.removeEventListener(type, listener);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the reply row', () => {
  it('shows the pins, then what is usually said next, asked for once a turn', async () => {
    await start();
    ready();
    ready();
    expect(send.mock.calls).toEqual([[{ type: 'listReplies', id: workspace.id }]]);
    row.setSuggestions({ type: 'replies', id: workspace.id, mode: 'ready', suggestions: ['post it', 'Yes'] });
    expect(texts()).toEqual(['yes', 'keep going', 'post it']);
    row.render(workspace, 'working', undefined);
    expect(texts()).toEqual(['yes', 'keep going']);
    expect(el().classList.contains('working')).toBe(true);
    ready();
    // Once for each: waiting, at work, waiting again.
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('is hidden with no terminal showing, and when it is turned off', async () => {
    await start({ quickReplies: false });
    ready();
    expect(el().hidden).toBe(true);
    expect(press('Digit1').defaultPrevented).toBe(false);
    await chrome.storage.local.set({ prefs: { quickReplies: true } });
    expect(el().hidden).toBe(false);
    row.render(undefined, undefined, undefined);
    expect(el().hidden).toBe(true);
  });

  it('ignores suggestions for another workspace, or that come once claude is working', async () => {
    await start();
    ready();
    row.setSuggestions({ type: 'replies', id: 'ws-0000000b', mode: 'ready', suggestions: ['post it'] });
    row.render(workspace, 'working', undefined);
    row.setSuggestions({ type: 'replies', id: workspace.id, mode: 'ready', suggestions: ['post it'] });
    expect(texts()).toEqual(['yes', 'keep going']);
  });
});

describe('suggestions as things change', () => {
  const offer = (mode: 'ready' | 'working', ...suggestions: string[]) => row.setSuggestions({ type: 'replies', id: workspace.id, mode, suggestions });
  const asks = () => send.mock.calls.flatMap(([m]) => (m.type === 'listReplies' ? [m.again === true] : []));

  it('asks again each minute, and on coming back to the panel, but not while it is hidden', async () => {
    await start();
    ready();
    expect(asks()).toEqual([false]);
    await pass(5000);
    window.dispatchEvent(new Event('focus'));
    expect(asks()).toEqual([false]);
    await pass(10_000);
    window.dispatchEvent(new Event('focus'));
    expect(asks()).toEqual([false, true]);
    await pass(70_000);
    expect(asks()).toEqual([false, true, true]);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await pass(200_000);
    expect(asks()).toHaveLength(3);
  });

  it('does not ask for a row that is off', async () => {
    await start({ quickReplies: false });
    ready();
    await pass(200_000);
    expect(asks()).toEqual([]);
  });

  it('offers to ask after a claude at work, and drops it as the turn ends', async () => {
    await start();
    row.render(workspace, 'working', undefined);
    offer('working', 'hows it going');
    expect(texts()).toEqual(['yes', 'keep going', 'hows it going']);
    ready();
    expect(texts()).toEqual(['yes', 'keep going']);
    // Worked out while it was still at work.
    offer('working', 'hows it going');
    expect(texts()).toEqual(['yes', 'keep going']);
  });

  it('changes nothing under the pointer until it leaves the row', async () => {
    await start();
    ready();
    el().dispatchEvent(new MouseEvent('mouseenter'));
    offer('ready', 'mark it ready');
    expect(texts()).toEqual(['yes', 'keep going', 'mark it ready']);
    offer('ready', 'merged');
    expect(texts()).toEqual(['yes', 'keep going', 'mark it ready']);
    el().dispatchEvent(new MouseEvent('mouseleave'));
    expect(texts()).toEqual(['yes', 'keep going', 'merged']);
  });

  it('takes no click or key for a moment after one gave way to another, the pins excepted', async () => {
    await start();
    ready();
    offer('ready', 'mark it ready');
    offer('ready', 'merged');
    press('Digit3');
    replies()[2]!.click();
    expect(acts()).toEqual([]);
    press('Digit1');
    await pass(1000);
    press('Digit3');
    await pass(1000);
    expect(acts()).toEqual(['yes', '⏎', 'merged', '⏎']);
  });

  it('does so too when the one before went as the turn ended', async () => {
    await start();
    row.render(workspace, 'working', undefined);
    offer('working', 'hows it going');
    ready();
    // However long GitHub took.
    await pass(2000);
    offer('ready', 'post it');
    replies()[2]!.click();
    expect(acts()).toEqual([]);
    await pass(500);
    replies()[2]!.click();
    expect(acts()).toEqual(['post it']);
  });
});

describe('sending', () => {
  it('pastes, presses Enter once the box holds the reply, and hands the keyboard to the terminal', async () => {
    await start();
    ready();
    replies()[1]!.click();
    expect(focusTerminal).toHaveBeenCalled();
    await pass(299);
    expect(acts()).toEqual(['keep going']);
    await pass(1);
    expect(acts()).toEqual(['keep going', '⏎']);
    expect(send).toHaveBeenLastCalledWith({ type: 'pressEnter', id: workspace.id });
    expect(showNotice).not.toHaveBeenCalled();
  });

  it('sends once for a double click, also when the first has reached the box by the second', async () => {
    await start();
    ready();
    replies()[0]!.click();
    replies()[0]!.click();
    await pass(200);
    replies()[0]!.click();
    press('Digit2', { shiftKey: true });
    await pass(1000);
    expect(acts()).toEqual(['yes', '⏎']);
    replies()[0]!.click();
    await pass(1000);
    expect(acts()).toEqual(['yes', '⏎', 'yes', '⏎']);
  });

  it('waits for a slow screen', async () => {
    await start();
    ready();
    echo = false;
    replies()[0]!.click();
    await pass(900);
    expect(acts()).toEqual(['yes']);
    box = 'yes';
    await pass(50);
    expect(acts()).toEqual(['yes', '⏎']);
  });

  it.each([
    ['a dialog opened', () => void (box = null)],
    ['more was typed', () => void (box = 'yesbut')],
    ['claude came to a prompt', () => row.render(workspace, 'needs_input', { type: 'permission_prompt', message: '' })],
    ['another workspace was picked', () => row.render(makeWorkspace({ id: 'ws-0000000b' }), 'idle', TURN_OVER)],
  ])('presses no Enter when %s after the paste, and says so', async (_what, change) => {
    await start();
    ready();
    replies()[0]!.click();
    change();
    await pass(3000);
    expect(acts()).toEqual(['yes']);
    expect(showNotice).toHaveBeenCalledTimes(1);
    expect(showNotice).toHaveBeenCalledWith(expect.stringContaining('“yes” was not sent'));
  });

  it('only fills on an ⌥-click, once for a double one, and when something is typed already', async () => {
    await start();
    ready();
    const alt = () => replies()[0]!.dispatchEvent(new MouseEvent('click', { altKey: true, bubbles: true }));
    alt();
    alt();
    await pass(3000);
    replies()[1]!.click();
    await pass(3000);
    expect(acts()).toEqual(['yes', 'keep going']);
    expect(showNotice).not.toHaveBeenCalled();
  });

  it('sends while claude works, and after an error', async () => {
    await start();
    row.render(workspace, 'working', undefined);
    replies()[0]!.click();
    await pass(1000);
    row.render(workspace, 'needs_input', { type: 'api_error', message: '' });
    replies()[1]!.click();
    await pass(1000);
    expect(acts()).toEqual(['yes', '⏎', 'keep going', '⏎']);
  });

  it('sends nothing at a prompt, behind a dialog, with no claude, or offline', async () => {
    await start();
    const tryIt = () => {
      expect(replies()[0]!.getAttribute('aria-disabled')).toBe('true');
      replies()[0]!.click();
      press('Digit1');
    };
    row.render(workspace, 'needs_input', { type: 'permission_prompt', message: '' });
    tryIt();
    row.render(workspace, null, undefined);
    tryIt();
    ready();
    row.setBox(false);
    tryIt();
    row.setBox(true);
    row.setConnected(false);
    tryIt();
    row.setConnected(true);
    // A dialog that opened since the screen was last read.
    box = null;
    replies()[0]!.click();
    expect(acts()).toEqual([]);
  });
});

describe('the keys', () => {
  it('sends with ⌥ and fills with ⌥⇧, and keeps the key from the terminal', async () => {
    await start();
    ready();
    const terminal = document.createElement('textarea');
    terminal.className = 'xterm-helper-textarea';
    document.body.append(terminal);
    const seen = vi.fn();
    terminal.addEventListener('keydown', seen);
    expect(press('Digit1', { key: '¡' }, terminal).defaultPrevented).toBe(true);
    await pass(1000);
    press('Digit2', { key: '€', shiftKey: true }, terminal);
    await pass(1000);
    press('Digit2', { repeat: true }, terminal);
    expect(seen).not.toHaveBeenCalled();
    expect(acts()).toEqual(['yes', '⏎', 'keep going']);
  });

  it('leaves the key alone in a text field, for an empty slot, and with ⌘ or Ctrl', async () => {
    await start();
    ready();
    const field = document.createElement('input');
    document.body.append(field);
    expect(press('Digit1', {}, field).defaultPrevented).toBe(false);
    expect(press('Digit6').defaultPrevented).toBe(false);
    expect(press('Digit1', { metaKey: true }).defaultPrevented).toBe(false);
    expect(press('Digit1', { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(acts()).toEqual([]);
  });

  it('leaves the characters a layout types with them, such as @', async () => {
    await start();
    ready();
    expect(press('Digit2', { key: '@' }).defaultPrevented).toBe(false);
    expect(acts()).toEqual([]);
  });

  it('keeps the key of a suggestion that has just gone from typing into the terminal', async () => {
    await start();
    ready();
    row.setSuggestions({ type: 'replies', id: workspace.id, mode: 'ready', suggestions: ['post it'] });
    row.render(workspace, 'working', undefined);
    expect(press('Digit3', { key: '£' }).defaultPrevented).toBe(true);
    await pass(1000);
    expect(press('Digit3', { key: '£' }).defaultPrevented).toBe(false);
    expect(acts()).toEqual([]);
  });
});

describe('the drawing', () => {
  it('keeps keyboard focus on a reply as claude starts to work', async () => {
    await start();
    ready();
    replies()[1]!.focus();
    row.render(workspace, 'working', undefined);
    expect(document.activeElement).toBe(replies()[1]);
  });

  it('gives up the words on the + before a suggestion', async () => {
    await start();
    vi.spyOn(el(), 'clientWidth', 'get').mockReturnValue(300);
    vi.spyOn(el(), 'scrollWidth', 'get').mockImplementation(() => replies().length * 100 + (el().classList.contains('short') ? 0 : 60));
    ready();
    expect(el().querySelector('.reply-add')!.textContent).toBe('+Add a reply');
    expect(el().classList.contains('short')).toBe(false);
    row.setSuggestions({ type: 'replies', id: workspace.id, mode: 'ready', suggestions: ['post it'] });
    expect(el().classList.contains('short')).toBe(true);
    expect(texts()).toEqual(['yes', 'keep going', 'post it']);
  });

  it('drops suggestions from the right when they do not fit, and their keys with them', async () => {
    await start();
    vi.spyOn(el(), 'clientWidth', 'get').mockReturnValue(300);
    vi.spyOn(el(), 'scrollWidth', 'get').mockImplementation(() => replies().length * 100);
    ready();
    row.setSuggestions({ type: 'replies', id: workspace.id, mode: 'ready', suggestions: ['post it', 'try again'] });
    expect(texts()).toEqual(['yes', 'keep going', 'post it']);
    expect(press('Digit4').defaultPrevented).toBe(false);
    expect(el().classList.contains('tight')).toBe(false);
  });
});

describe('the pins', () => {
  const pins = () => (fake.storage.local.prefs as { pins?: string[] }).pins;
  const form = () => el().querySelector('input') as HTMLInputElement;
  const enter = (key = 'Enter') => form().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

  it('adds one, and not one that is there already', async () => {
    await start();
    ready();
    (el().querySelector('.reply-add') as HTMLButtonElement).click();
    form().value = ' post it ';
    enter();
    await settle();
    expect(texts()).toEqual(['yes', 'keep going', 'post it']);
    (el().querySelector('.reply-add') as HTMLButtonElement).click();
    form().value = 'Yes please';
    enter();
    await settle();
    expect(pins()).toEqual(['yes', 'keep going', 'post it']);
  });

  it('keeps the form through a change of status, and Escape leaves it', async () => {
    await start();
    ready();
    (el().querySelector('.reply-add') as HTMLButtonElement).click();
    form().value = 'half';
    row.render(workspace, 'working', undefined);
    expect(form().value).toBe('half');
    enter('Escape');
    expect(texts()).toEqual(['yes', 'keep going']);
    expect(pins()).toBeUndefined();
  });

  it('edits, moves and removes from the right-click menu', async () => {
    await start();
    ready();
    rightClick(replies()[0]!);
    choose('Move right');
    await settle();
    expect(texts()).toEqual(['keep going', 'yes']);
    rightClick(replies()[0]!);
    choose('Edit');
    form().value = 'carry on';
    enter();
    await settle();
    rightClick(replies()[1]!);
    choose('Remove');
    await settle();
    expect(pins()).toEqual(['carry on']);
  });

  it('pins a suggestion', async () => {
    await start();
    ready();
    row.setSuggestions({ type: 'replies', id: workspace.id, mode: 'ready', suggestions: ['post it'] });
    rightClick(replies()[2]!);
    choose('Pin');
    await settle();
    expect(pins()).toEqual(['yes', 'keep going', 'post it']);
    expect(replies()[2]!.classList.contains('suggested')).toBe(false);
  });

  it('offers no more once the row is full', async () => {
    await start({ pins: ['a', 'b', 'c', 'd', 'e', 'f'] });
    ready();
    row.setSuggestions({ type: 'replies', id: workspace.id, mode: 'ready', suggestions: ['post it'] });
    expect(texts()).toHaveLength(6);
    expect((el().querySelector('.reply-add') as HTMLButtonElement).disabled).toBe(true);
  });
});
