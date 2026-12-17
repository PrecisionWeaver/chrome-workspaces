import type { ControlToClient } from '../../../shared/protocol/protocol';
import { emptyDraft, entryFromDraft, type LoopDraft, type LoopsEdit } from '../../../shared/workspaces/loop-draft';
import { $, createArming, wireBack } from '../ui/dom';
import { keepFocus } from '../ui/focus';
import { createLoopForm } from './loop-form';
import { createLoopsList } from './loops-list';
import type { LoopsContext, LoopsViewOptions, Mode } from './loops-parts';
import { renderWatcher, type WatcherSettings } from './watcher-form';

export { describeRecord, seenKeyOf } from './loops-list';

export interface LoopsView {
  readonly isOpen: boolean;
  show(): void;
  close(): void;
  setEdit(message: Extract<ControlToClient, { type: 'loopsEdit' }>): void;
  setResult(message: Extract<ControlToClient, { type: 'loopsResult' }>): void;
  /** The commands and skills of the folder the loop form asked about, offered as steps. */
  setCommands(message: Extract<ControlToClient, { type: 'commandsIn' }>): void;
  /** Shows the runs under way again, on the cards and as a mark on the Loops button. */
  setRuns(): void;
}

const POLL_MS = 15_000;
const ARM_MS = 4000;

/**
 * Gives each control that has no `data-focus` one that a redraw gives it again, for `keepFocus`: the loop card it is
 * in, what it says (its label, placeholder or text) and which of the same it is, counted in order.
 */
function tagFocusable(root: HTMLElement): void {
  const seen = new Map<string, number>();
  for (const node of root.querySelectorAll<HTMLElement>('button, input, textarea, select')) {
    if (node.dataset.focus) continue;
    const scope = node.closest<HTMLElement>('[data-loop]')?.dataset.loop ?? '';
    const what = node.getAttribute('aria-label') ?? node.getAttribute('placeholder') ?? node.textContent?.trim() ?? '';
    const base = `${scope}|${node.tagName}|${what}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    node.dataset.focus = `${base}|${n}`;
  }
}

/**
 * The Loops view: every loop in the loops file, made, changed, copied, deleted and started from here. The list
 * (`loops-list.ts`), the loop form (`loop-form.ts`) and the watcher form (`watcher-form.ts`) draw into its body.
 */
export function createLoopsView(options: LoopsViewOptions): LoopsView {
  const { send, onToggle } = options;
  const section = $<HTMLElement>('loops');
  const openButton = $<HTMLButtonElement>('loops-open');
  const newButton = $<HTMLButtonElement>('loops-new');
  const body = $<HTMLDivElement>('loops-body');
  const resultEl = $<HTMLDivElement>('loops-result');

  let isOpen = false;
  let edit: LoopsEdit | null = null;
  let error: string | null = null;
  let mode: Mode = { kind: 'list' };
  let saving = false;
  // The folder permissions to write once the watcher they are for has been saved.
  let pendingSettings: WatcherSettings | null = null;
  // What the watcher's save said, shown again beside what writing its folder's permissions says.
  let settingsPrefix: string | null = null;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let resultTimer: ReturnType<typeof setTimeout> | undefined;

  function showResult(ok: boolean, message: string): void {
    resultEl.hidden = false;
    resultEl.className = ok ? 'ok' : 'bad';
    resultEl.textContent = message;
    clearTimeout(resultTimer);
    resultTimer = setTimeout(() => (resultEl.hidden = true), 8000);
  }

  const refresh = () => send({ type: 'getLoopsEdit' });

  function save(previous: string | null, draft: LoopDraft | null): void {
    if (!edit || saving) return;
    saving = true;
    send({ type: 'saveLoop', previous, loop: draft ? entryFromDraft(draft) : null, version: edit.version });
    if (mode.kind !== 'list') render();
  }

  const ctx: LoopsContext = {
    options,
    body,
    arming: createArming(() => render(), ARM_MS),
    edit: () => edit,
    error: () => error,
    saving: () => saving,
    names: () => edit?.loops.map((loop) => loop.name) ?? [],
    setMode(next) {
      mode = next;
      render();
    },
    render: () => render(),
    save,
  };
  const loopForm = createLoopForm(ctx);
  const list = createLoopsList(ctx, loopForm.open);

  function render(): void {
    if (!isOpen) return;
    // New loop belongs to the list; a form has its own Save and Cancel.
    newButton.hidden = mode.kind !== 'list';
    const scroll = body.scrollTop;
    // The poll, arming and the folder's commands all redraw; focus (and a field's caret) stays where it was.
    keepFocus(body, () => {
      if (mode.kind === 'list') list.render();
      else if (mode.kind === 'loop') loopForm.render(mode);
      else renderWatcher(ctx, mode, (settings) => (pendingSettings = settings));
      tagFocusable(body);
    });
    body.scrollTop = scroll;
  }

  function show(): void {
    isOpen = true;
    mode = { kind: 'list' };
    section.hidden = false;
    resultEl.hidden = true;
    render();
    refresh();
    clearInterval(pollTimer);
    // When each loop starts next, and what waits, move on by themselves.
    pollTimer = setInterval(() => {
      if (mode.kind === 'list' && document.visibilityState === 'visible') refresh();
    }, POLL_MS);
    onToggle();
  }

  function close(): void {
    if (!isOpen) return;
    isOpen = false;
    clearInterval(pollTimer);
    section.hidden = true;
    onToggle();
  }

  wireBack('loops-close', close, () => isOpen);
  $<HTMLButtonElement>('loops-refresh').addEventListener('click', refresh);
  newButton.addEventListener('click', () => loopForm.open(null, emptyDraft()));

  return {
    get isOpen() {
      return isOpen;
    },
    show,
    close,
    setEdit(message) {
      edit = message.edit ?? edit;
      error = message.error;
      // A form keeps what is typed in it; only the list redraws for a refresh.
      if (mode.kind === 'list') render();
    },
    setCommands(message) {
      if (loopForm.setCommands(message) && mode.kind === 'loop') render();
    },
    setResult(message) {
      const wasSaving = saving;
      saving = false;
      showResult(message.ok, settingsPrefix && !wasSaving ? `${settingsPrefix} ${message.message}` : message.message);
      if (!wasSaving) settingsPrefix = null;
      if (wasSaving && message.ok) {
        if (pendingSettings) {
          settingsPrefix = message.message;
          send({ type: 'writeWatcherSettings', ...pendingSettings });
        }
        pendingSettings = null;
        mode = { kind: 'list' };
      } else if (wasSaving) pendingSettings = null;
      render();
    },
    setRuns() {
      const count = Object.keys(options.runs()).length;
      openButton.classList.toggle('running', count > 0);
      openButton.title = count > 0 ? `Loops: ${count} running` : 'Loops';
      if (isOpen && mode.kind === 'list') render();
    },
  };
}
