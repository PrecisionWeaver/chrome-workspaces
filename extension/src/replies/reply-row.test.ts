// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installChrome } from '../../testing/chrome-mock';
import { isolateDocumentListeners, loadPanelHtml, makeWorkspace } from '../../testing/fixtures';
import type { InputBox } from '../terminal/input-box';
import { createReplyRow, type ReplyRow } from './reply-row';

isolateDocumentListeners();

const workspace = makeWorkspace({ id: 'ws-0000000a' });
const TURN_OVER = { type: 'turn_over', message: '' };
const send = vi.fn();
const focusTerminal = vi.fn();
let fake: ReturnType<typeof installChrome>;
let box: InputBox | null;
let row: ReplyRow;

const el = () => document.getElementById('replies') as HTMLDivElement;
const replies = () => [...el().querySelectorAll<HTMLButtonElement>('.reply')];
const texts = () => replies().map((node) => node.querySelector('.reply-text')!.textContent);
const settle = () => new Promise((done) => setTimeout(done, 0));
const texted = () => send.mock.calls.map(([message]) => message).filter((message) => message.type === 'sendText');
const press = (code: string, init: KeyboardEventInit = {}, target: EventTarget = document.body) => {
  const event = new KeyboardEvent('keydown', { code, altKey: true, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
};
const choose = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.popup-menu button')].find((b) => b.textContent === label)!.click();
const rightClick = (node: HTMLElement) => node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));

async function start(prefs: object = {}): Promise<void> {
  fake.storage.local.prefs = prefs;
  row = createReplyRow({ send, readBox: () => box, focusTerminal });
  await settle();
  row.setConnected(true);
  row.setBox('empty');
}
const ready = () => row.render(workspace, 'idle', TURN_OVER);

beforeEach(() => {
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
  box = 'empty';
});

describe('the reply row', () => {
  it('shows the pins, then what is usually said next, asked for once a turn', async () => {
    await start();
    ready();
    ready();
    expect(send.mock.calls).toEqual([[{ type: 'listReplies', id: workspace.id }]]);
    row.setSuggestions({ type: 'replies', id: workspace.id, suggestions: ['post it', 'Yes'] });
    expect(texts()).toEqual(['yes', 'keep going', 'post it']);
    row.render(workspace, 'working', undefined);
    expect(texts()).toEqual(['yes', 'keep going']);
    expect(el().classList.contains('working')).toBe(true);
    ready();
    expect(send).toHaveBeenCalledTimes(2);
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
    row.setSuggestions({ type: 'replies', id: 'ws-0000000b', suggestions: ['post it'] });
    row.render(workspace, 'working', undefined);
    row.setSuggestions({ type: 'replies', id: workspace.id, suggestions: ['post it'] });
    expect(texts()).toEqual(['yes', 'keep going']);
  });
});

describe('sending', () => {
  it('sends on a click, once for a double click, and hands the keyboard to the terminal', async () => {
    await start();
    ready();
    replies()[0]!.click();
    replies()[0]!.click();
    expect(texted()).toEqual([{ type: 'sendText', id: workspace.id, text: 'yes', submit: true }]);
    expect(focusTerminal).toHaveBeenCalled();
  });

  it('fills on an ⌥-click, and when something is typed already', async () => {
    await start();
    ready();
    replies()[0]!.dispatchEvent(new MouseEvent('click', { altKey: true, bubbles: true }));
    box = 'text';
    replies()[1]!.click();
    expect(texted()).toEqual([
      { type: 'sendText', id: workspace.id, text: 'yes' },
      { type: 'sendText', id: workspace.id, text: 'keep going' },
    ]);
  });

  it('goes by the last box seen while the terminal is scrolled back', async () => {
    await start();
    ready();
    row.setBox('text');
    box = null;
    replies()[0]!.click();
    expect(texted()).toEqual([{ type: 'sendText', id: workspace.id, text: 'yes' }]);
  });

  it('sends while claude works, and after an error', async () => {
    await start();
    row.render(workspace, 'working', undefined);
    replies()[0]!.click();
    row.render(workspace, 'needs_input', { type: 'api_error', message: '' });
    expect(replies()[1]!.getAttribute('aria-disabled')).toBe('false');
    expect(texted()).toHaveLength(1);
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
    row.setBox('absent');
    tryIt();
    row.setBox('empty');
    row.setConnected(false);
    tryIt();
    row.setConnected(true);
    // A dialog that opened since the screen was last read.
    box = 'absent';
    replies()[0]!.click();
    expect(texted()).toEqual([]);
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
    press('Digit2', { key: '€', shiftKey: true }, terminal);
    press('Digit2', { repeat: true }, terminal);
    expect(seen).not.toHaveBeenCalled();
    expect(texted()).toEqual([
      { type: 'sendText', id: workspace.id, text: 'yes', submit: true },
      { type: 'sendText', id: workspace.id, text: 'keep going' },
    ]);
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
    expect(texted()).toEqual([]);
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
    row.setSuggestions({ type: 'replies', id: workspace.id, suggestions: ['post it'] });
    rightClick(replies()[2]!);
    choose('Pin');
    await settle();
    expect(pins()).toEqual(['yes', 'keep going', 'post it']);
    expect(replies()[2]!.classList.contains('suggested')).toBe(false);
  });

  it('offers no more once the row is full', async () => {
    await start({ pins: ['a', 'b', 'c', 'd', 'e', 'f'] });
    ready();
    row.setSuggestions({ type: 'replies', id: workspace.id, suggestions: ['post it'] });
    expect(texts()).toHaveLength(6);
    expect((el().querySelector('.reply-add') as HTMLButtonElement).disabled).toBe(true);
  });
});
