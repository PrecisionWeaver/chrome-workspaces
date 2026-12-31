import type { ControlToClient, ControlToHelper } from '../../../shared/protocol/protocol';
import type { WaitingOn, Workspace, WorkspaceStatus } from '../../../shared/protocol/workspace';
import { MAX_PIN_LENGTH, MAX_REPLIES, type RepliesMode, repliesMode, replyKey, shownSuggestions } from '../../../shared/workspaces/quick-replies';
import { loadPrefs, onPrefsChange, type Prefs, savePrefs } from '../app/prefs';
import type { InputBox } from '../terminal/input-box';
import { $, el } from '../ui/dom';
import { isTextField } from '../ui/focus';
import { button, textInput } from '../ui/form';
import { menuItem, openMenu } from '../ui/menu';

export interface ReplyRowOptions {
  send(message: ControlToHelper): unknown;
  /** Claude's input box as it is this moment; null when the terminal is scrolled back. */
  readBox(): InputBox | null;
  focusTerminal(): void;
}

export interface ReplyRow {
  /** Shows the row for the workspace whose terminal is in view; hidden when no terminal is showing. */
  render(workspace: Workspace | undefined, status: WorkspaceStatus | undefined, waiting: WaitingOn | undefined): void;
  setBox(box: InputBox): void;
  setSuggestions(message: Extract<ControlToClient, { type: 'replies' }>): void;
  setConnected(connected: boolean): void;
}

/** A second click this soon is the end of a double click, not another reply. */
const REPEAT_MS = 500;

/** The row of quick replies under the terminal: the pinned ones, then what is usually said next. */
export function createReplyRow({ send, readBox, focusTerminal }: ReplyRowOptions): ReplyRow {
  const row = $<HTMLDivElement>('replies');
  let on = false;
  let pins: readonly string[] = [];
  let id: string | undefined;
  let mode: RepliesMode = 'off';
  let box: InputBox = 'absent';
  let connected = false;
  let suggestions: readonly string[] = [];
  // Asked for once as a turn ends, so they do not change under the pointer.
  let asked = false;
  let editing = false;
  // The replies on the row, in the order ⌥1 to ⌥6 reach them.
  let slots: string[] = [];
  // What is drawn, so a render that changes nothing leaves the buttons, and the focus on them, alone.
  let drawn = '';
  let sentAt = Number.NEGATIVE_INFINITY;

  const enabled = (): boolean => connected && box !== 'absent' && mode !== 'off' && mode !== 'blocked';

  function deliver(text: string, fill: boolean): void {
    if (!id || !enabled()) return;
    // Read again now: the row follows the screen a moment behind.
    const now = readBox() ?? box;
    if (now === 'absent') return;
    const submit = !fill && now === 'empty';
    if (submit) {
      if (performance.now() - sentAt < REPEAT_MS) return;
      sentAt = performance.now();
    }
    send({ type: 'sendText', id, text, ...(submit ? { submit } : {}) });
    focusTerminal();
  }

  const savePins = (next: readonly string[]): void => void savePrefs({ pins: [...next] });

  function stopEditing(): void {
    editing = false;
    draw(true);
    focusTerminal();
  }

  /** Turns the row into a form for one pin: the one at `index`, or a new one. */
  function edit(index: number | null): void {
    editing = true;
    const input = textInput(index === null ? '' : pins[index], 'A reply you often type', () => {});
    input.maxLength = MAX_PIN_LENGTH;
    input.setAttribute('aria-label', 'Quick reply');
    const save = (): void => {
      const text = input.value.trim();
      const taken = pins.some((pin, at) => at !== index && replyKey(pin) === replyKey(text));
      if (text && !taken) savePins(index === null ? [...pins, text] : pins.map((pin, at) => (at === index ? text : pin)));
      stopEditing();
    };
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Enter') save();
      else stopEditing();
    });
    row.replaceChildren(input, button('Save', save), button('Cancel', stopEditing));
    input.focus();
  }

  function pinMenu(event: MouseEvent, index: number): void {
    const swap = (to: number): void => {
      const next = [...pins];
      [next[index], next[to]] = [next[to], next[index]];
      savePins(next);
    };
    openMenu(event.clientX, event.clientY, [
      menuItem('Edit', () => edit(index)),
      menuItem('Move left', () => swap(index - 1), { disabled: index === 0 }),
      menuItem('Move right', () => swap(index + 1), { disabled: index === pins.length - 1 }),
      menuItem('Remove', () => savePins(pins.filter((_, at) => at !== index))),
    ]);
  }

  function replyButton(text: string, slot: number, suggested: boolean): HTMLButtonElement {
    const node = el('button', '', suggested ? 'reply suggested' : 'reply');
    node.type = 'button';
    node.append(el('span', text, 'reply-text'), el('kbd', `⌥${slot + 1}`));
    node.title = `${text}\nClick to send, ⌥-click to fill it in`;
    // Not `disabled`, which would also stop the right-click menu.
    node.setAttribute('aria-disabled', String(!enabled()));
    node.addEventListener('click', (event) => deliver(text, event.altKey));
    node.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      if (!suggested) return pinMenu(event, slot);
      openMenu(event.clientX, event.clientY, [menuItem('Pin', () => savePins([...pins, text]))]);
    });
    return node;
  }

  function draw(force = false): void {
    row.hidden = !on || id === undefined;
    if (row.hidden || editing) return;
    if (mode === 'ready' && connected && !asked) {
      asked = true;
      send({ type: 'listReplies', id: id as string });
    }
    const suggested = mode === 'ready' && enabled() ? shownSuggestions(pins, suggestions) : [];
    const key = JSON.stringify([pins, suggested, enabled(), mode]);
    if (key === drawn && !force) return;
    drawn = key;
    slots = [...pins, ...suggested];
    row.classList.toggle('working', mode === 'working');
    const buttons = slots.map((text, slot) => replyButton(text, slot, slot >= pins.length));
    const add = el('button', '+', 'icon-btn reply-add');
    add.type = 'button';
    add.disabled = pins.length >= MAX_REPLIES;
    add.title = add.disabled ? `${MAX_REPLIES} replies is the most` : 'Add a reply';
    add.setAttribute('aria-label', 'Add a reply');
    add.addEventListener('click', () => edit(null));
    row.replaceChildren(...buttons, add);
    // Too narrow for all: the last suggestions go first, and only then do the pins shorten.
    row.classList.add('measuring');
    while (slots.length > pins.length && row.scrollWidth > row.clientWidth) {
      buttons.pop()?.remove();
      slots.pop();
    }
    row.classList.remove('measuring');
  }

  function forgetSuggestions(): void {
    suggestions = [];
    asked = false;
  }

  const follow = (prefs: Prefs): void => {
    on = prefs.quickReplies;
    pins = prefs.pins;
    draw();
  };
  void loadPrefs().then(follow);
  onPrefsChange(follow);

  let width = 0;
  new ResizeObserver(() => {
    if (row.clientWidth === width) return;
    width = row.clientWidth;
    draw(true);
  }).observe(row);

  // On the way down, so the terminal never sees the key: ⌥1 would type a character into it.
  document.addEventListener(
    'keydown',
    (event) => {
      // By its place on the keyboard, since ⌥ changes what the key types.
      const digit = /^Digit([1-6])$/.exec(event.code);
      if (!digit || !event.altKey || event.metaKey || event.ctrlKey || row.hidden || editing) return;
      const { target } = event;
      // xterm's own text field is the terminal; any other is somewhere to type.
      if (isTextField(target) && !target.classList.contains('xterm-helper-textarea')) return;
      const text = slots[Number(digit[1]) - 1];
      if (text === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) deliver(text, event.shiftKey);
    },
    true,
  );

  return {
    render(workspace, status, waiting) {
      const next = repliesMode(status, waiting);
      if (workspace?.id !== id || next !== 'ready') forgetSuggestions();
      id = workspace?.id;
      mode = next;
      draw();
    },
    setBox(next) {
      box = next;
      draw();
    },
    setSuggestions(message) {
      if (message.id !== id || mode !== 'ready') return;
      suggestions = message.suggestions;
      draw();
    },
    setConnected(next) {
      connected = next;
      if (!next) forgetSuggestions();
      draw();
    },
  };
}
