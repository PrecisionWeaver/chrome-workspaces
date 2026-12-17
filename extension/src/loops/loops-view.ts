import { nextIndex } from '../../../shared/lib/keynav';
import type { ControlToClient, ControlToHelper } from '../../../shared/protocol/protocol';
import type { Prompt, SlashCommand, Workspace } from '../../../shared/protocol/workspace';
import { oneLine } from '../../../shared/sessions/timeline';
import {
  copyName,
  DAY_NAMES,
  draftFromLoop,
  draftProblems,
  emptyDraft,
  entryFromDraft,
  type IntervalUnit,
  type LoopDraft,
  type LoopsEdit,
} from '../../../shared/workspaces/loop-draft';
import { type LoopRunRecord, runsOfLoop } from '../../../shared/workspaces/loop-history';
import { describeRun, isPullRequestUrl, type Loop, type LoopRun, loopOutline, MAX_LOOP_STEPS, wantsPullRequest } from '../../../shared/workspaces/loops';
import { describeStep, rankChoices, type StepChoice, stepChoices } from '../../../shared/workspaces/step-picker';
import { ruleLoops, watcherKey, watcherLoop, watcherPermissions, watcherProblems, type WatcherDraft } from '../../../shared/workspaces/teams-watcher';
import { $, confirmButton, createArming, el, wireBack } from '../ui/dom';
import { formatDuration } from '../ui/format';
import { keepFocus } from '../ui/focus';

export interface LoopsViewOptions {
  send(message: ControlToHelper): boolean;
  /** The runs under way, by workspace id. */
  runs(): Record<string, LoopRun>;
  /** A workspace's name, by id; null when the panel does not know it. */
  workspaceName(id: string): string | null;
  /** Every workspace, for the ones a loop's runs go to. */
  workspaces(): readonly Workspace[];
  /** A workspace's status in a word or two (`idle`, `needs input`); empty when its claude is not running. */
  statusOf(id: string): string;
  /** Shows a workspace's terminal, where its run's strip is. */
  open(id: string): void;
  /** Called when the view opens or closes, so the panel can swap it with the terminal. */
  onToggle(): void;
  /** The saved prompts, offered as steps. */
  prompts(): Prompt[];
}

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

/** How the form shows a loop's steps: picked from prompts and commands, or typed. */
export type StepsMode = 'simple' | 'advanced';

type Mode =
  | { kind: 'list' }
  | { kind: 'loop'; previous: string | null; draft: LoopDraft; stepsMode: StepsMode; picker: boolean }
  | { kind: 'watcher'; draft: WatcherDraft; allow: boolean };

/** The `cw seen` key a watcher's step uses, for its Forget button; null for a loop that is not a watcher. */
export function seenKeyOf(loop: Loop): string | null {
  for (const step of loop.steps) {
    const match = /`cw seen ([\w.-]{1,40}) /.exec(step.prompt);
    if (match) return match[1];
  }
  return null;
}

const DAY_LABELS = DAY_NAMES.map((day) => day[0].toUpperCase() + day.slice(1));
const POLL_MS = 15_000;
const ARM_MS = 4000;

function newWatcher(): WatcherDraft {
  return { name: 'Teams watch', channel: '', link: '', rules: [{ when: '', loop: '', pr: false }], everyMinutes: 15, cwd: '~/watchers/teams' };
}

function button(label: string, run: () => void, className = 'settings-btn'): HTMLButtonElement {
  const node = el('button', label, className);
  node.type = 'button';
  node.addEventListener('click', run);
  return node;
}

function field(label: string, control: HTMLElement, hint = ''): HTMLLabelElement {
  const wrap = el('label', '', 'config-field');
  wrap.append(el('span', label, 'config-label'), control);
  if (hint) wrap.append(el('span', hint, 'config-hint'));
  return wrap;
}

function textInput(value: string, placeholder: string, onInput: (value: string) => void): HTMLInputElement {
  const input = el('input');
  input.type = 'text';
  input.value = value;
  input.placeholder = placeholder;
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.addEventListener('input', () => onInput(input.value));
  return input;
}

function checkbox(label: string, checked: boolean, onChange: (checked: boolean) => void): HTMLLabelElement {
  const input = el('input');
  input.type = 'checkbox';
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  const wrap = el('label', '', 'loops-check');
  wrap.append(input, el('span', label));
  return wrap;
}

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

function when(at: string): string {
  return new Date(at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

/** How a past run ended and how long it took: "finished in 21s". */
export function describeRecord(record: LoopRunRecord): string {
  const took = formatDuration(Math.max(0, Math.round((Date.parse(record.endedAt) - Date.parse(record.startedAt)) / 1000)));
  if (record.outcome === 'finished') return `finished in ${took}`;
  if (record.outcome === 'stopped') return `stopped after ${took}`;
  return `workspace removed after ${took}`;
}

/** The Loops view: every loop in the loops file, made, changed, copied, deleted and started from here. */
export function createLoopsView(options: LoopsViewOptions): LoopsView {
  const { send, onToggle } = options;
  const section = $<HTMLElement>('loops');
  const openButton = $<HTMLButtonElement>('loops-open');
  const body = $<HTMLDivElement>('loops-body');
  const resultEl = $<HTMLDivElement>('loops-result');

  let isOpen = false;
  let edit: LoopsEdit | null = null;
  let error: string | null = null;
  let mode: Mode = { kind: 'list' };
  let saving = false;
  // The commands of the folder the loop form last asked about, and what is typed in its picker.
  let commands: SlashCommand[] = [];
  let commandsFor: string | null = null;
  let pickerQuery = '';
  // The loops whose Recent runs are unfolded, kept across the redraws a poll makes.
  const expandedHistory = new Set<string>();
  // The loop whose Run now is asking for a pull request link, and what is typed in it so far.
  let askingPr: { name: string; link: string } | null = null;
  // The folder permissions to write once the watcher they are for has been saved.
  let pendingSettings: { cwd: string; key: string; loops: string[]; prLoops: string[] } | null = null;
  // What the watcher's save said, shown again beside what writing its folder's permissions says.
  let settingsPrefix: string | null = null;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let resultTimer: ReturnType<typeof setTimeout> | undefined;
  const arming = createArming(() => render(), ARM_MS);

  function showResult(ok: boolean, message: string): void {
    resultEl.hidden = false;
    resultEl.className = ok ? 'ok' : 'bad';
    resultEl.textContent = message;
    clearTimeout(resultTimer);
    resultTimer = setTimeout(() => (resultEl.hidden = true), 8000);
  }

  const refresh = () => send({ type: 'getLoopsEdit' });
  const names = () => edit?.loops.map((loop) => loop.name) ?? [];

  // ---- list ----

  /** The runs of a loop under way, oldest workspace first. */
  function runsOf(name: string): [string, LoopRun][] {
    return Object.entries(options.runs()).filter(([, run]) => run.loop.toLowerCase() === name.toLowerCase());
  }

  /** The workspaces a loop's runs went to with no run under way now: the one it names, and any a run of it made. */
  function restingOf(loop: Loop, live: [string, LoopRun][]): Workspace[] {
    const name = loop.name.toLowerCase();
    const named = loop.workspace?.toLowerCase();
    return options.workspaces().filter((ws) => (ws.loop?.toLowerCase() === name || ws.name.toLowerCase() === named) && !live.some(([id]) => id === ws.id));
  }

  /** Where each run of a loop is, with the way to it: Open shows its workspace, where its strip has the rest. Then its workspaces between runs. */
  function runList(live: [string, LoopRun][], resting: Workspace[]): HTMLElement {
    const list = el('ul', '', 'loop-runs');
    for (const [id, run] of live) {
      const row = el('li', '', `loop-run ${run.state}`);
      const where = el('span', '', 'loop-run-text');
      where.append(el('strong', options.workspaceName(id) ?? id), document.createTextNode(`: ${describeRun(run)}`));
      row.append(
        where,
        button('Open', () => options.open(id)),
      );
      if (run.state === 'paused') row.append(button('Resume', () => send({ type: 'resumeLoop', id })));
      row.append(button('Stop', () => send({ type: 'stopLoop', id })));
      list.append(row);
    }
    for (const ws of resting) {
      const row = el('li', '', 'loop-run resting');
      const where = el('span', '', 'loop-run-text');
      const status = options.statusOf(ws.id);
      where.append(el('strong', ws.name), document.createTextNode(`: no run under way${status ? `, ${status}` : ''}`));
      row.append(
        where,
        button('Open', () => options.open(ws.id)),
      );
      list.append(row);
    }
    return list;
  }

  /**
   * A loop's past runs, folded away: when each started, how it ended, and Claude's last words. Open shows the run's
   * conversation: the newest in a workspace is the one there now; an older one is resumed in its place, which waits
   * while a run is under way there.
   */
  function historyList(loop: Loop, past: LoopRunRecord[], live: [string, LoopRun][]): HTMLElement {
    const details = el('details', '', 'loop-history');
    details.open = expandedHistory.has(loop.name.toLowerCase());
    details.addEventListener('toggle', () => {
      if (details.open) expandedHistory.add(loop.name.toLowerCase());
      else expandedHistory.delete(loop.name.toLowerCase());
    });
    details.append(el('summary', `Recent runs (${past.length})`));
    const list = el('ul', '', 'loop-runs');
    const known = new Set(options.workspaces().map((ws) => ws.id));
    const newestIn = new Set<string>();
    for (const record of past) {
      const row = el('li', '', `loop-run past ${record.outcome}`);
      const text = el('div', '', 'loop-run-text');
      const where = !loop.workspace && record.workspace ? ` · ${record.workspace}` : '';
      text.append(el('div', `${when(record.startedAt)}${where} · ${describeRecord(record)}`, 'loop-run-when'));
      if (record.reply) {
        // Three lines on the card; the whole reply on hover.
        const reply = el('div', record.reply, 'loop-run-reply');
        reply.title = record.reply;
        text.append(reply);
      }
      row.append(text);
      const current = !newestIn.has(record.workspaceId);
      newestIn.add(record.workspaceId);
      if (known.has(record.workspaceId) && record.sessionId) {
        const sessionId = record.sessionId;
        const id = record.workspaceId;
        const busy = !current && live.some(([runId]) => runId === id);
        const openButton = button('Open', () => {
          if (!current) send({ type: 'resumeSession', id, sessionId });
          options.open(id);
        });
        openButton.disabled = busy;
        openButton.title = current
          ? 'Show its workspace'
          : busy
            ? 'A run is under way there; open this one once it ends'
            : 'Resume this conversation in its workspace';
        row.append(openButton);
      }
      list.append(row);
    }
    details.append(list);
    return details;
  }

  function loopCard(loop: Loop, current: LoopsEdit): HTMLElement {
    const on = loop.enabled !== false;
    const card = el('article', '', on ? 'loop-card' : 'loop-card off');
    card.dataset.loop = loop.name;
    const head = el('div', '', 'loop-card-head');
    const toggle = checkbox('On', on, (checked) => save(loop.name, { ...draftFromLoop(loop), enabled: checked }));
    toggle.classList.add('loop-toggle');
    toggle.title = on ? 'Turn off: its schedule and cw trigger stop starting it; Run now still works' : 'Turn on: its schedule and cw trigger start it again';
    (toggle.querySelector('input') as HTMLInputElement).disabled = saving;
    head.append(el('h3', loop.name), el('span', loopOutline(loop), 'loop-outline'), toggle);
    const facts = el('ul', '', 'loop-facts');
    facts.append(
      el(
        'li',
        loop.workspace ? `Runs in "${loop.workspace}"${loop.fresh ? ', a new conversation each run' : ''}` : 'Each run started on its own gets a new workspace',
      ),
    );
    if (loop.cwd) facts.append(el('li', `Starts in ${loop.cwd}`));
    const next = current.next[loop.name];
    if (!on) facts.append(el('li', 'Turned off: its schedule and cw trigger do not start it. Run now still does.'));
    else if (next) facts.append(el('li', `Next start ${when(next)}`));
    const steps = el('ol', '', 'loop-step-list');
    for (const step of loop.steps) {
      const item = el('li', oneLine(step.prompt));
      if (step.gate) item.append(el('span', 'waits for you', 'loop-gate'));
      steps.append(item);
    }
    const actions = el('div', '', 'settings-actions');
    actions.append(
      button('Run now', () => {
        // A loop whose steps use PR-URL needs a pull request to fill it; Run now asks for the link instead of sending the placeholder.
        if (!wantsPullRequest(loop)) return send({ type: 'triggerLoop', name: loop.name });
        askingPr = { name: loop.name, link: '' };
        render();
      }),
      button('Edit', () => openLoop(loop.name, draftFromLoop(loop))),
      button('Duplicate', () => openLoop(null, { ...draftFromLoop(loop), name: copyName(loop.name, names()) })),
    );
    const key = seenKeyOf(loop);
    if (key) actions.append(button('Forget handled posts', () => send({ type: 'forgetSeen', key })));
    const remove = button('Delete', () => {});
    actions.append(
      confirmButton(
        arming,
        `delete:${loop.name}`,
        remove,
        (armed) => {
          remove.textContent = armed ? 'Delete it?' : 'Delete';
          remove.classList.toggle('danger', armed);
        },
        () => save(loop.name, null),
      ),
    );
    // What the loop is (its steps, then the small print) comes first; its runs and workspaces sit just above the buttons.
    card.append(head, steps, facts);
    const live = runsOf(loop.name);
    const resting = restingOf(loop, live);
    if (live.length + resting.length > 0) card.append(runList(live, resting));
    const past = runsOfLoop(current.history ?? {}, loop.name);
    if (past.length) card.append(historyList(loop, past, live));
    card.append(askingPr?.name === loop.name ? prPrompt(loop) : actions);
    return card;
  }

  /** The box Run now opens on a loop that needs a pull request: the link, then Start, which starts it as `cw trigger --pr` would. */
  function prPrompt(loop: Loop): HTMLElement {
    const asking = askingPr as { name: string; link: string };
    const box = el('div', '', 'loop-pr-prompt');
    const input = el('input');
    input.type = 'url';
    input.placeholder = 'https://github.com/owner/repo/pull/123';
    input.setAttribute('aria-label', `Pull request for ${loop.name}`);
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.value = asking.link;
    const start = button('Start', () => {
      send({ type: 'triggerLoop', name: loop.name, pr: asking.link.trim() });
      askingPr = null;
      render();
    });
    const cancel = button('Cancel', () => {
      askingPr = null;
      render();
    });
    const hint = el('span', '', 'config-hint');
    const check = () => {
      const ok = isPullRequestUrl(asking.link.trim());
      start.disabled = !ok;
      hint.textContent =
        asking.link.trim() && !ok
          ? 'A GitHub pull request link, like the one in your browser'
          : 'Fills PR-URL; the run gets a workspace named for the pull request, in its repo';
    };
    input.addEventListener('input', () => {
      asking.link = input.value;
      check();
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !start.disabled) start.click();
      else if (event.key === 'Escape') cancel.click();
    });
    check();
    const row = el('div', '', 'settings-actions');
    row.append(input, start, cancel);
    box.append(el('span', 'Pull request', 'config-label'), row, hint);
    queueMicrotask(() => input.focus());
    return box;
  }

  function renderList(): void {
    if (!edit) {
      body.replaceChildren(el('p', error ? `Could not read the loops file: ${error}` : 'Loading…', 'settings-note'));
      return;
    }
    const current = edit;
    const top = el('div', '', 'loops-top');
    top.append(
      el('p', `Saved in ${current.path}. Steps marked "waits for you" stop the run until you send them.`, 'settings-note'),
      (() => {
        const actions = el('div', '', 'settings-actions');
        actions.append(
          button('New loop', () => openLoop(null, emptyDraft())),
          button('New Teams watcher', () => {
            mode = { kind: 'watcher', draft: newWatcher(), allow: true };
            render();
          }),
        );
        return actions;
      })(),
    );
    const parts: HTMLElement[] = [top];
    if (current.skipped > 0)
      parts.push(
        el(
          'p',
          `${current.skipped} ${current.skipped === 1 ? 'entry' : 'entries'} in the file cannot be read, so the helper leaves ${current.skipped === 1 ? 'it' : 'them'} out. Edit the file to fix ${current.skipped === 1 ? 'it' : 'them'}; saving here keeps ${current.skipped === 1 ? 'it' : 'them'} as written.`,
          'settings-note warn',
        ),
      );
    if (current.queued.length > 0) {
      const queue = el('div', '', 'loops-queue');
      queue.append(el('h3', 'Waiting for a free slot'));
      for (const name of current.queued) {
        const row = el('div', '', 'loops-queue-row');
        row.append(
          el('span', name),
          button('Cancel', () => send({ type: 'cancelQueuedLoop', name })),
        );
        queue.append(row);
      }
      parts.push(queue);
    }
    if (current.loops.length === 0) parts.push(el('p', 'No loops yet. A loop is a list of messages sent to Claude one after another.', 'settings-empty'));
    for (const loop of current.loops) parts.push(loopCard(loop, current));
    body.replaceChildren(...parts);
  }

  // ---- loop form ----

  /** Asks for the commands of the loop's folder once per folder; the reply redraws the form. */
  function requestCommands(cwd: string): void {
    const folder = cwd.trim();
    if (folder === commandsFor) return;
    commandsFor = folder;
    commands = [];
    send({ type: 'listCommandsIn', cwd: folder });
  }

  const choicesNow = (): StepChoice[] => stepChoices(options.prompts(), commands);

  /** A new loop, or one whose every step is a prompt or command, opens in Simple; anything typed opens in Advanced. */
  function openLoop(previous: string | null, draft: LoopDraft): void {
    requestCommands(draft.cwd);
    const choices = choicesNow();
    const simple = previous === null || draft.steps.every((step) => !describeStep(step.prompt, choices).custom);
    pickerQuery = '';
    mode = { kind: 'loop', previous, draft, stepsMode: simple ? 'simple' : 'advanced', picker: false };
    render();
  }

  function save(previous: string | null, draft: LoopDraft | null): void {
    if (!edit || saving) return;
    saving = true;
    send({ type: 'saveLoop', previous, loop: draft ? entryFromDraft(draft) : null, version: edit.version });
    if (mode.kind !== 'list') render();
  }

  /** The problems list and Save button of a form, kept current as it is typed in without redrawing the inputs. */
  function footer(problemsOf: () => string[], onSave: () => void, saveLabel: string): { node: HTMLElement; update(): void } {
    const problems = el('ul', '', 'loops-problems');
    const saveButton = button(saveLabel, onSave);
    const actions = el('div', '', 'settings-actions');
    actions.append(
      saveButton,
      button('Cancel', () => {
        mode = { kind: 'list' };
        render();
      }),
    );
    const node = el('div', '', 'loops-footer');
    node.append(problems, actions);
    const update = () => {
      const found = problemsOf();
      problems.replaceChildren(...found.map((problem) => el('li', problem)));
      saveButton.disabled = found.length > 0 || saving || !edit;
      saveButton.textContent = saving ? 'Saving…' : saveLabel;
    };
    update();
    return { node, update };
  }

  function renderLoopForm(state: Extract<Mode, { kind: 'loop' }>): void {
    const { draft } = state;
    const others = names().filter((name) => name.toLowerCase() !== state.previous?.toLowerCase());
    const form = el('div', '', 'loops-form');
    const foot = footer(
      () => draftProblems(draft, others),
      () => save(state.previous, draft),
      'Save',
    );
    const changed = () => foot.update();
    form.append(el('h3', state.previous ? `Edit "${state.previous}"` : 'New loop'));
    form.append(
      field(
        'Name',
        textInput(draft.name, 'Review PR', (value) => {
          draft.name = value;
          changed();
        }),
      ),
    );

    const choices = choicesNow();
    const stepsField = el('div', '', 'config-field loops-steps-field');
    const head = el('div', '', 'loops-steps-head');
    const modes = el('div', '', 'segmented loops-mode');
    for (const [value, label] of [
      ['simple', 'Simple'],
      ['advanced', 'Advanced'],
    ] as const) {
      const pick = button(
        label,
        () => {
          state.stepsMode = value;
          state.picker = false;
          render();
        },
        '',
      );
      pick.classList.toggle('active', state.stepsMode === value);
      pick.setAttribute('aria-pressed', String(state.stepsMode === value));
      modes.append(pick);
    }
    head.append(el('span', 'Steps', 'config-label'), modes);
    stepsField.append(head);

    const steps = el('ol', '', 'loops-steps');
    const stepTools = (step: LoopDraft['steps'][number], index: number): HTMLElement => {
      const tools = el('div', '', 'loops-step-tools');
      tools.append(
        checkbox('Wait for me', step.gate, (checked) => {
          step.gate = checked;
          changed();
        }),
      );
      const move = (to: number) => {
        draft.steps.splice(to, 0, ...draft.steps.splice(index, 1));
        render();
      };
      const up = button('↑', () => move(index - 1), 'settings-btn icon-btn-text');
      up.title = 'Move up';
      up.disabled = index === 0;
      const down = button('↓', () => move(index + 1), 'settings-btn icon-btn-text');
      down.title = 'Move down';
      down.disabled = index === draft.steps.length - 1;
      const remove = button('Remove', () => {
        draft.steps.splice(index, 1);
        render();
      });
      remove.disabled = draft.steps.length === 1;
      tools.append(up, down, remove);
      return tools;
    };
    draft.steps.forEach((step, index) => {
      const item = el('li', '', `loops-step ${state.stepsMode}`);
      if (state.stepsMode === 'advanced') {
        item.append(el('span', `Step ${index + 1}`, 'config-label'));
        const text = el('textarea', '', 'loops-step-text');
        text.value = step.prompt;
        text.rows = 3;
        text.spellcheck = false;
        text.placeholder = index === 0 ? '/code-review PR-URL' : 'what to send next';
        text.setAttribute('aria-label', `Step ${index + 1}`);
        text.addEventListener('input', () => {
          step.prompt = text.value;
          changed();
        });
        item.append(text, stepTools(step, index));
      } else {
        // One card holds the whole step: its number, what it is and its text on one line (the whole of it on hover),
        // then a footer with the gate at the left and the tools at the right.
        const info = describeStep(step.prompt, choices);
        const card = el('div', '', `loops-step-card${info.custom ? ' custom' : ''}`);
        const title = el('div', '', 'loops-step-title');
        title.append(el('span', String(index + 1), 'loops-step-index'), el('span', info.label, 'loops-step-label'), el('span', info.hint, 'loops-step-hint'));
        const line = el('div', oneLine(step.prompt) || ' ', 'loops-step-line');
        line.title = step.prompt;
        const tools = stepTools(step, index);
        if (info.custom)
          tools.append(
            button('Edit in Advanced', () => {
              state.stepsMode = 'advanced';
              render();
            }),
          );
        card.append(title, line, tools);
        item.append(card);
      }
      steps.append(item);
    });

    /** Adds a step: a choice's text, or an empty one to type in Advanced. */
    const addPicked = (text: string, custom: boolean) => {
      draft.steps.push({ prompt: text, gate: false });
      state.picker = false;
      pickerQuery = '';
      if (custom) state.stepsMode = 'advanced';
      changed();
      render();
      if (custom) body.querySelector<HTMLTextAreaElement>('.loops-step:last-child textarea')?.focus();
    };

    /** The picker under the list: a search over the prompts and commands, Custom text last; arrows, Enter and Escape as the palette. */
    const picker = (): HTMLElement => {
      const box = el('div', '', 'loops-picker');
      const input = el('input');
      input.type = 'search';
      input.placeholder = 'Search prompts and commands';
      input.setAttribute('aria-label', 'Search prompts and commands');
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.value = pickerQuery;
      const list = el('ul', '', 'loops-picker-list');
      list.setAttribute('role', 'listbox');
      let active = 0;
      const rows = () => [
        ...rankChoices(pickerQuery, choices).map((choice) => ({ label: choice.label, hint: choice.hint, pick: () => addPicked(choice.text, false) })),
        { label: 'Custom text', hint: 'Type the step in Advanced', pick: () => addPicked('', true) },
      ];
      const draw = () => {
        list.replaceChildren(
          ...rows().map((row, index) => {
            const item = el('li', '', `loops-picker-row${index === active ? ' active' : ''}`);
            item.setAttribute('role', 'option');
            item.setAttribute('aria-selected', String(index === active));
            item.append(el('span', row.label, 'loops-picker-label'), el('span', row.hint, 'loops-picker-hint'));
            item.addEventListener('click', row.pick);
            return item;
          }),
        );
      };
      input.addEventListener('input', () => {
        pickerQuery = input.value;
        active = 0;
        draw();
      });
      input.addEventListener('keydown', (event) => {
        const count = rows().length;
        const next = nextIndex(event.key, active, count);
        if (next !== null && event.key !== 'j' && event.key !== 'k') {
          event.preventDefault();
          active = next;
          draw();
        } else if (event.key === 'Enter') {
          event.preventDefault();
          rows()[active]?.pick();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          state.picker = false;
          render();
        }
      });
      draw();
      const cancel = button('Cancel', () => {
        state.picker = false;
        render();
      });
      box.append(input, list, cancel);
      queueMicrotask(() => input.focus());
      return box;
    };

    const addStep = button('Add step', () => {
      if (state.stepsMode === 'advanced') {
        draft.steps.push({ prompt: '', gate: false });
      } else {
        state.picker = true;
        pickerQuery = '';
      }
      render();
    });
    addStep.disabled = draft.steps.length >= MAX_LOOP_STEPS;
    stepsField.append(
      steps,
      state.picker && state.stepsMode === 'simple' ? picker() : addStep,
      el(
        'p',
        state.stepsMode === 'simple'
          ? "Pick each step from your saved prompts and the commands of the loop's folder; switch to Advanced to type one or change its text. PR-URL and PROJ-XXX are filled from the workspace; LAST-RUN with when the loop last started."
          : 'Each step is sent once Claude finishes the one before. "Wait for me" types the step in but leaves sending it to you. PR-URL and PROJ-XXX are filled from the workspace; LAST-RUN with when the loop last started.',
        'config-hint',
      ),
    );
    form.append(stepsField);

    form.append(scheduleFields(draft, changed));

    const fresh = checkbox('New conversation each run', draft.fresh, (checked) => {
      draft.fresh = checked;
      changed();
    });
    const freshInput = fresh.querySelector('input') as HTMLInputElement;
    freshInput.disabled = !draft.workspace.trim();
    form.append(
      field(
        'Workspace',
        textInput(draft.workspace, 'a new workspace for each run', (value) => {
          draft.workspace = value;
          freshInput.disabled = !value.trim();
          changed();
        }),
        'Where a run started by its schedule, Run now or cw trigger goes; made the first time.',
      ),
      field(
        'Folder',
        (() => {
          const input = textInput(draft.cwd, 'the default directory', (value) => {
            draft.cwd = value;
            changed();
          });
          // The folder's commands are asked for once typing is done, not on every keystroke. The reply redraws the
          // form; redrawing here as well would take focus from the field that Tab is moving to.
          input.addEventListener('change', () => requestCommands(draft.cwd));
          return input;
        })(),
        'Where a workspace made for a run starts.',
      ),
      fresh,
    );
    form.append(foot.node);
    body.replaceChildren(form);
  }

  function scheduleFields(draft: LoopDraft, changed: () => void): HTMLElement {
    const wrap = el('fieldset', '', 'loops-schedule');
    wrap.append(el('legend', 'Starts on its own'));
    const kind = el('select');
    kind.setAttribute('aria-label', 'Schedule');
    for (const [value, label] of [
      ['none', 'Only when started'],
      ['every', 'Every…'],
      ['at', 'At set times'],
    ] as const) {
      const option = el('option', label);
      option.value = value;
      option.selected = draft.schedule.kind === value;
      kind.append(option);
    }
    kind.addEventListener('change', () => {
      draft.schedule =
        kind.value === 'every'
          ? { kind: 'every', amount: 1, unit: 'h' }
          : kind.value === 'at'
            ? { kind: 'at', times: ['09:00'], days: [1, 2, 3, 4, 5] }
            : { kind: 'none' };
      render();
    });
    wrap.append(kind);
    const schedule = draft.schedule;
    if (schedule.kind === 'every') {
      const amount = el('input');
      amount.type = 'number';
      amount.min = '1';
      amount.value = String(schedule.amount);
      amount.setAttribute('aria-label', 'How many');
      amount.addEventListener('input', () => {
        schedule.amount = Number(amount.value);
        changed();
      });
      const unit = el('select');
      unit.setAttribute('aria-label', 'Unit');
      for (const [value, label] of [
        ['m', 'minutes'],
        ['h', 'hours'],
        ['d', 'days'],
      ] as const) {
        const option = el('option', label);
        option.value = value;
        option.selected = schedule.unit === value;
        unit.append(option);
      }
      unit.addEventListener('change', () => {
        schedule.unit = unit.value as IntervalUnit;
        changed();
      });
      const row = el('div', '', 'loops-row');
      row.append(amount, unit);
      wrap.append(row);
    }
    if (schedule.kind === 'at') {
      wrap.append(
        field(
          'Times',
          textInput(schedule.times.join(', '), '09:00, 14:30', (value) => {
            schedule.times = value.split(/[,\s]+/).filter(Boolean);
            changed();
          }),
          'Your local time, separated by commas.',
        ),
      );
      const days = el('div', '', 'loops-days');
      DAY_LABELS.forEach((label, day) => {
        days.append(
          checkbox(label, schedule.days.includes(day), (checked) => {
            schedule.days = checked ? [...schedule.days, day].sort() : schedule.days.filter((other) => other !== day);
            changed();
          }),
        );
      });
      wrap.append(days);
    }
    return wrap;
  }

  // ---- Teams watcher ----

  function renderWatcher(state: Extract<Mode, { kind: 'watcher' }>): void {
    const { draft } = state;
    const loopNames = names();
    const form = el('div', '', 'loops-form');
    const preview = el('pre', '', 'loops-preview');
    const allowList = el('ul', '', 'loops-allow');
    const foot = footer(
      () => watcherProblems(draft, loopNames, loopNames),
      () => {
        const key = watcherKey(draft.name);
        pendingSettings = state.allow ? { cwd: draft.cwd.trim(), key, ...ruleLoops(draft.rules) } : null;
        save(null, watcherLoop(draft));
      },
      'Save watcher',
    );
    const changed = () => {
      foot.update();
      preview.textContent = watcherLoop(draft).steps[0].prompt;
      const { loops, prLoops } = ruleLoops(draft.rules);
      allowList.replaceChildren(...watcherPermissions(watcherKey(draft.name), loops, prLoops).map((rule) => el('li', rule)));
    };
    form.append(
      el('h3', 'New Teams watcher'),
      el(
        'p',
        "A loop that checks a Teams chat or channel on a schedule, through Claude's Microsoft 365 connector, and starts the loop a rule names when a new post matches. Anyone who can post there can steer what it reads, so only point it at loops you would let them start.",
        'settings-note',
      ),
      field(
        'Name',
        textInput(draft.name, 'Teams watch', (value) => {
          draft.name = value;
          changed();
        }),
        'Also the workspace it runs in.',
      ),
      field(
        'Chat or channel',
        textInput(draft.channel, 'Deploys', (value) => {
          draft.channel = value;
          changed();
        }),
        'Its name as Teams shows it.',
      ),
      field(
        'Link to a message in it',
        textInput(draft.link, 'https://teams.microsoft.com/l/message/19%3a…', (value) => {
          draft.link = value;
          changed();
        }),
        'In Teams, … on any message there → Copy link. Search results name a chat by this, not by its name.',
      ),
    );
    const rules = el('div', '', 'loops-rules');
    rules.append(el('span', 'Rules', 'config-label'));
    draft.rules.forEach((rule, index) => {
      const row = el('div', '', 'loops-row loops-rule');
      const loop = el('select');
      loop.setAttribute('aria-label', `Rule ${index + 1} loop`);
      const blank = el('option', 'pick a loop');
      blank.value = '';
      loop.append(blank);
      for (const name of loopNames) {
        const option = el('option', name);
        option.value = name;
        option.selected = rule.loop === name;
        loop.append(option);
      }
      loop.addEventListener('change', () => {
        rule.loop = loop.value;
        changed();
      });
      const whenInput = textInput(rule.when, 'asks for a deploy check', (value) => {
        rule.when = value;
        changed();
      });
      whenInput.setAttribute('aria-label', `Rule ${index + 1} posts`);
      const remove = button('Remove', () => {
        draft.rules.splice(index, 1);
        render();
      });
      remove.disabled = draft.rules.length === 1;
      const perPr = checkbox('once for each PR it links', rule.pr, (checked) => {
        rule.pr = checked;
        changed();
      });
      row.append(el('span', 'If a post'), whenInput, el('span', 'start'), loop, perPr, remove);
      rules.append(row);
    });
    rules.append(
      button('Add rule', () => {
        draft.rules.push({ when: '', loop: '', pr: false });
        render();
      }),
    );
    if (loopNames.length === 0) rules.append(el('p', 'Make the loops it should start first.', 'settings-note warn'));
    const every = el('input');
    every.type = 'number';
    every.min = '5';
    every.value = String(draft.everyMinutes);
    every.addEventListener('input', () => {
      draft.everyMinutes = Number(every.value);
      changed();
    });
    form.append(
      rules,
      field('Check every (minutes)', every, 'Each check uses a little of your Claude usage.'),
      field(
        'Folder',
        textInput(draft.cwd, '~/watchers/teams', (value) => {
          draft.cwd = value;
          changed();
        }),
        'Under your home folder; made if it is not there. Open the workspace once and accept the trust prompt.',
      ),
      checkbox("Let it run without asking, allowing exactly these in the folder's .claude/settings.json:", state.allow, (checked) => {
        state.allow = checked;
      }),
      allowList,
      el('span', 'What it sends each check', 'config-label'),
      preview,
      foot.node,
    );
    body.replaceChildren(form);
    changed();
  }

  function render(): void {
    if (!isOpen) return;
    const scroll = body.scrollTop;
    // The poll, arming and the folder's commands all redraw; focus (and a field's caret) stays where it was.
    keepFocus(body, () => {
      if (mode.kind === 'list') renderList();
      else if (mode.kind === 'loop') renderLoopForm(mode);
      else renderWatcher(mode);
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
      if (message.cwd !== commandsFor) return;
      commands = message.error ? [] : message.commands;
      if (mode.kind === 'loop') render();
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
