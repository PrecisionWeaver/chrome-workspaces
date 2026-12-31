import type { ControlToClient, ControlToHelper } from '../../../shared/protocol/protocol';
import type { WaitingOn, Workspace, WorkspaceStatus } from '../../../shared/protocol/workspace';
import { MAX_PIN_LENGTH, MAX_REPLIES, type RepliesMode, repliesMode, replyKey, shownSuggestions } from '../../../shared/workspaces/quick-replies';
import { loadPrefs, onPrefsChange, type Prefs, savePrefs } from '../app/prefs';
import { $, el } from '../ui/dom';
import { isTextField, keepFocus } from '../ui/focus';
import { button, textInput } from '../ui/form';
import { menuItem, openMenu } from '../ui/menu';

export interface ReplyRowOptions {
  send(message: ControlToHelper): unknown;
  /** What is in claude's input box this moment, without its spaces; null when the box is not on screen. */
  readBox(): string | null;
  focusTerminal(): void;
  showNotice(text: string): void;
}

export interface ReplyRow {
  /** Shows the row for the workspace whose terminal is in view; hidden when no terminal is showing. */
  render(workspace: Workspace | undefined, status: WorkspaceStatus | undefined, waiting: WaitingOn | undefined): void;
  /** Whether claude's input box is on screen. */
  setBox(present: boolean): void;
  setSuggestions(message: Extract<ControlToClient, { type: 'replies' }>): void;
  setConnected(connected: boolean): void;
}

/** A second click this soon is the end of a double click, not another reply. */
const REPEAT_MS = 500;
/** How long after a paste Enter is pressed at the soonest: claude reads one that comes with the paste as part of it. */
const ENTER_MS = 300;
/** How often after that the box is looked at for the pasted text, and when to stop looking. */
const LOOK_MS = 50;
const GIVE_UP_MS = 1500;
/** How often it is asked whether the suggestions have changed: a pull request merged in the browser, a turn that goes on. */
const ASK_AGAIN_MS = 60_000;
/** Coming back to the panel asks at once, but not more often than this. */
const ASK_ON_FOCUS_MS = 10_000;
/** How long the key of a suggestion that has just gone is still kept from the terminal. */
const VACATED_MS = 1000;
/** How long after a suggestion gave way to another it does nothing. */
const SWAPPED_MS = 500;

/** The row of quick replies under the terminal: the pinned ones, then what is usually said next. */
export function createReplyRow({ send, readBox, focusTerminal, showNotice }: ReplyRowOptions): ReplyRow {
  const row = $<HTMLDivElement>('replies');
  let on = false;
  let pins: readonly string[] = [];
  let id: string | undefined;
  let mode: RepliesMode = 'off';
  let box = false;
  let connected = false;
  let suggestions: readonly string[] = [];
  /** When they were asked for; null until then. */
  let askedAt: number | null = null;
  // The pointer is on the row, where a suggestion must not change under it: a newer answer waits here until it leaves.
  let pointed = false;
  let held: readonly string[] | null = null;
  // When a suggestion last gave way to another, whose click or key may have been meant for the one before.
  let changedAt = Number.NEGATIVE_INFINITY;
  let editing = false;
  // The replies on the row, in the order ⌥1 to ⌥6 reach them.
  let slots: string[] = [];
  // What is drawn, so a render that changes nothing leaves the buttons, and the focus on them, alone.
  let drawn = '';
  // A reply is on its way, so another click or key does nothing.
  let busy = false;
  // How many replies there were before some last went, and when that was.
  let vacated = { count: 0, at: Number.NEGATIVE_INFINITY };

  const enabled = (): boolean => connected && box && mode !== 'off' && mode !== 'blocked';

  /** A click or a key on a reply. */
  function press(text: string, suggested: boolean, fill: boolean): void {
    if (suggested && performance.now() - changedAt < SWAPPED_MS) return;
    deliver(text, fill);
  }

  /** Pastes a reply, and sends it unless it is only to be filled in or there is a draft for it to join. */
  function deliver(text: string, fill: boolean): void {
    if (!id || busy || !enabled()) return;
    // Read now: the row follows the screen a moment behind.
    const draft = readBox();
    if (draft === null) return;
    busy = true;
    send({ type: 'sendText', id, text });
    focusTerminal();
    if (fill || draft !== '') setTimeout(() => (busy = false), REPEAT_MS);
    else submit(id, text);
  }

  /**
   * Presses Enter once the input box holds the pasted reply and nothing else. A dialog can open between the two, before
   * the helper hears of it, and there Enter would choose an option.
   */
  function submit(to: string, text: string): void {
    const wanted = text.replace(/\s/g, '');
    const since = performance.now();
    const look = (): void => {
      const waited = performance.now() - since;
      if (id === to && enabled() && readBox() === wanted) {
        send({ type: 'pressEnter', id: to });
        setTimeout(() => (busy = false), Math.max(0, REPEAT_MS - waited));
      } else if (id === to && waited < GIVE_UP_MS) setTimeout(look, LOOK_MS);
      else {
        busy = false;
        showNotice(`“${text}” was not sent. If it is in Claude's input box, press Enter to send it.`);
      }
    };
    setTimeout(look, ENTER_MS);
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
    const node = el('button', '', `settings-btn reply${suggested ? ' suggested' : ''}`);
    node.type = 'button';
    node.append(el('span', text, 'reply-text'), el('kbd', `⌥${slot + 1}`));
    node.dataset.focus = `reply:${text}`;
    node.title = `${text} (⌥${slot + 1})\nClick to send, ⌥-click to fill it in`;
    // Not `disabled`, which would also stop the right-click menu.
    node.setAttribute('aria-disabled', String(!enabled()));
    node.addEventListener('click', (event) => press(text, suggested, event.altKey));
    node.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      if (!suggested) return pinMenu(event, slot);
      openMenu(event.clientX, event.clientY, [menuItem('Pin', () => savePins([...pins, text]))]);
    });
    return node;
  }

  /** Whether claude is somewhere suggestions are for: waiting for a message, or at work. */
  const suggesting = (): boolean => mode === 'ready' || mode === 'working';

  /** Asks what to suggest; `again`, whether that has changed since. */
  function ask(again: boolean): void {
    if (!on || id === undefined || !connected || !suggesting()) return;
    askedAt = performance.now();
    send({ type: 'listReplies', id, ...(again ? { again } : {}) });
  }

  function askAgain(after: number): void {
    if (askedAt === null || document.visibilityState !== 'visible' || performance.now() - askedAt < after) return;
    ask(true);
  }

  function suggest(next: readonly string[]): void {
    held = null;
    // Those of a moment ago count too, though they had gone in between: a turn that ends takes its own with it.
    if (suggestions.some((text, at) => next[at] !== text) || performance.now() - vacated.at < VACATED_MS) changedAt = performance.now();
    suggestions = next;
    draw();
  }

  function draw(force = false): void {
    row.hidden = !on || id === undefined;
    if (row.hidden || editing) return;
    if (askedAt === null) ask(false);
    const suggested = suggesting() && enabled() ? shownSuggestions(pins, suggestions) : [];
    const key = JSON.stringify([pins, suggested, enabled(), mode]);
    if (key === drawn && !force) return;
    drawn = key;
    const count = slots.length;
    slots = [...pins, ...suggested];
    row.classList.toggle('working', mode === 'working');
    const buttons = slots.map((text, slot) => replyButton(text, slot, slot >= pins.length));
    const add = el('button', '', 'icon-btn reply-add');
    add.append(el('span', '+', 'plus'), el('span', 'Add a reply', 'label'));
    add.type = 'button';
    add.dataset.focus = 'reply:add';
    add.disabled = pins.length >= MAX_REPLIES;
    add.title = add.disabled ? `${MAX_REPLIES} replies is the most` : 'Add a reply';
    add.setAttribute('aria-label', 'Add a reply');
    add.addEventListener('click', () => edit(null));
    keepFocus(row, () => row.replaceChildren(...buttons, add));
    // Too narrow for all: the words on the + go first, then the last suggestions, and only then do the pins lose their keys and shorten.
    row.classList.remove('tight', 'short');
    row.classList.add('measuring');
    row.classList.toggle('short', row.scrollWidth > row.clientWidth);
    while (slots.length > pins.length && row.scrollWidth > row.clientWidth) {
      buttons.pop()?.remove();
      slots.pop();
    }
    row.classList.toggle('tight', row.scrollWidth > row.clientWidth);
    row.classList.remove('measuring');
    if (slots.length < count) vacated = { count, at: performance.now() };
  }

  function forgetSuggestions(): void {
    suggestions = [];
    held = null;
    askedAt = null;
  }

  const follow = (prefs: Prefs): void => {
    on = prefs.quickReplies;
    pins = prefs.pins;
    draw();
  };
  void loadPrefs().then(follow);
  onPrefsChange(follow);

  setInterval(() => askAgain(ASK_AGAIN_MS), ASK_ON_FOCUS_MS);
  window.addEventListener('focus', () => askAgain(ASK_ON_FOCUS_MS));
  row.addEventListener('mouseenter', () => {
    pointed = true;
  });
  row.addEventListener('mouseleave', () => {
    pointed = false;
    if (held) suggest(held);
  });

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
      // Some layouts type what is needed at a prompt with these keys, such as # with ⌥3 on a British one and @ with ⌥2 on a Spanish one.
      if (/^[!-~]$/.test(event.key) && event.key !== digit[1]) return;
      const slot = Number(digit[1]);
      const text = slots[slot - 1];
      // Meant for a suggestion that went as the key was pressed, so it must not type into the terminal instead.
      const missed = slot <= vacated.count && performance.now() - vacated.at < VACATED_MS;
      if (text === undefined && !missed) return;
      event.preventDefault();
      event.stopPropagation();
      if (text !== undefined && !event.repeat) press(text, slot > pins.length, event.shiftKey);
    },
    true,
  );

  return {
    render(workspace, status, waiting) {
      const next = repliesMode(status, waiting);
      if (workspace?.id !== id || next !== mode) forgetSuggestions();
      id = workspace?.id;
      mode = next;
      draw();
    },
    setBox(next) {
      box = next;
      draw();
    },
    setSuggestions(message) {
      // Worked out for a claude that has since moved on.
      if (message.id !== id || message.mode !== mode) return;
      if (pointed && suggestions.length > 0) held = message.suggestions;
      else suggest(message.suggestions);
    },
    setConnected(next) {
      connected = next;
      if (!next) forgetSuggestions();
      draw();
    },
  };
}
