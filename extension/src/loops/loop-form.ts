import { nextIndex } from '../../../shared/lib/keynav';
import type { ControlToClient } from '../../../shared/protocol/protocol';
import type { SlashCommand } from '../../../shared/protocol/workspace';
import { oneLine } from '../../../shared/sessions/timeline';
import { DAY_NAMES, draftProblems, type IntervalUnit, type LoopDraft } from '../../../shared/workspaces/loop-draft';
import type { TriggerEvent } from '../../../shared/workspaces/loop-triggers';
import { DEFAULT_ROUNDS, MAX_LOOP_STEPS, MAX_ROUNDS, type StepCheck } from '../../../shared/workspaces/loops';
import { describeStep, rankChoices, type StepChoice, stepChoices } from '../../../shared/workspaces/step-picker';
import { el } from '../ui/dom';
import { button, checkbox, field, textInput } from '../ui/form';
import { formFooter, type LoopFormState, type LoopsContext } from './loops-parts';

const DAY_LABELS = DAY_NAMES.map((day) => day[0].toUpperCase() + day.slice(1));
const TRIGGER_LABELS: Record<TriggerEvent, string> = {
  'review-requested': 'A review is requested from you',
  'new-pr': 'A new PR opens in a watched repo',
  'ci-failed': 'Checks fail on one of your PRs',
};

export interface LoopForm {
  /** Opens the form on a loop (`previous` names the one it replaces; null for a new loop). */
  open(previous: string | null, draft: LoopDraft): void;
  render(state: LoopFormState): void;
  /** Takes the commands a folder offers; true when they are for the folder the form asked about, and it should redraw. */
  setCommands(message: Extract<ControlToClient, { type: 'commandsIn' }>): boolean;
}

/** The form that makes or changes a loop: its name, steps (picked or typed), schedule, workspace and folder. */
export function createLoopForm(ctx: LoopsContext): LoopForm {
  const { options, body } = ctx;
  // The commands of the folder the form last asked about, and what is typed in its picker.
  let commands: SlashCommand[] = [];
  let commandsFor: string | null = null;
  let pickerQuery = '';
  // A key for each step that follows it when it moves, so a redraw can slide it from its old place to its new.
  const stepKeys = new WeakMap<object, number>();
  let nextStepKey = 0;
  const stepKey = (step: object): number => {
    const known = stepKeys.get(step);
    if (known !== undefined) return known;
    stepKeys.set(step, nextStepKey);
    return nextStepKey++;
  };

  /** Asks for the commands of the loop's folder once per folder; the reply redraws the form. */
  function requestCommands(cwd: string): void {
    const folder = cwd.trim();
    if (folder === commandsFor) return;
    commandsFor = folder;
    commands = [];
    options.send({ type: 'listCommandsIn', cwd: folder });
  }

  const choicesNow = (): StepChoice[] => stepChoices(options.prompts(), commands);

  /** A new loop, or one whose every step is a prompt or command, opens in Simple; anything typed opens in Advanced. */
  function open(previous: string | null, draft: LoopDraft): void {
    requestCommands(draft.cwd);
    const choices = choicesNow();
    const simple = previous === null || draft.steps.every((step) => !describeStep(step.prompt, choices).custom);
    pickerQuery = '';
    ctx.setMode({ kind: 'loop', previous, draft, stepsMode: simple ? 'simple' : 'advanced', picker: false });
  }

  function render(state: LoopFormState): void {
    const { draft } = state;
    const others = ctx.names().filter((name) => name.toLowerCase() !== state.previous?.toLowerCase());
    const form = el('div', '', 'loops-form');
    const foot = formFooter(
      ctx,
      () => draftProblems(draft, others, ctx.edit()?.repos),
      () => ctx.save(state.previous, draft),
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
          ctx.render();
        },
        '',
      );
      pick.classList.toggle('active', state.stepsMode === value);
      pick.setAttribute('aria-pressed', String(state.stepsMode === value));
      modes.append(pick);
    }
    head.append(el('span', 'Steps', 'config-label'), modes);
    stepsField.append(head);

    /** What a repeating step waits for: a command that must pass, a word Claude's reply must hold, and how many rounds it gets. */
    const stepCheck = (step: LoopDraft['steps'][number]): HTMLElement => {
      const until = step.until as StepCheck;
      const row = el('div', '', 'loops-row loops-step-check');
      const command = textInput(until.command ?? '', 'npm test', (value) => {
        until.command = value;
        changed();
      });
      command.setAttribute('aria-label', 'Check command');
      const reply = textInput(until.reply ?? '', 'DONE', (value) => {
        until.reply = value;
        changed();
      });
      reply.setAttribute('aria-label', 'Word in the reply');
      const rounds = el('input');
      rounds.type = 'number';
      rounds.min = '1';
      rounds.max = String(MAX_ROUNDS);
      rounds.value = String(step.rounds ?? DEFAULT_ROUNDS);
      rounds.setAttribute('aria-label', 'Rounds');
      rounds.addEventListener('input', () => {
        step.rounds = Number(rounds.value);
        changed();
      });
      row.append(el('span', 'passes'), command, el('span', 'and the reply says'), reply, el('span', 'at most'), rounds, el('span', 'times'));
      return row;
    };

    const steps = el('ol', '', 'loops-steps');
    const stepTools = (step: LoopDraft['steps'][number], index: number): HTMLElement => {
      const tools = el('div', '', 'loops-step-tools');
      tools.append(
        checkbox('Wait for me', step.gate, (checked) => {
          step.gate = checked;
          // A step the person sends cannot also repeat on its own.
          if (checked && step.until) {
            delete step.until;
            delete step.rounds;
            ctx.render();
            return;
          }
          changed();
        }),
        checkbox('Repeat until', step.until !== undefined, (checked) => {
          if (checked) {
            step.until = { command: '', reply: '' };
            step.rounds = DEFAULT_ROUNDS;
            step.gate = false;
          } else {
            delete step.until;
            delete step.rounds;
          }
          ctx.render();
        }),
      );
      const move = (to: number) => {
        draft.steps.splice(to, 0, ...draft.steps.splice(index, 1));
        ctx.render(true);
      };
      const up = button('↑', () => move(index - 1), 'settings-btn icon-btn-text');
      up.title = 'Move up';
      up.disabled = index === 0;
      const down = button('↓', () => move(index + 1), 'settings-btn icon-btn-text');
      down.title = 'Move down';
      down.disabled = index === draft.steps.length - 1;
      const remove = button('Remove', () => {
        draft.steps.splice(index, 1);
        ctx.render(true);
      });
      remove.disabled = draft.steps.length === 1;
      tools.append(up, down, remove);
      return tools;
    };
    draft.steps.forEach((step, index) => {
      const item = el('li', '', `loops-step ${state.stepsMode}`);
      item.dataset.flip = `step:${stepKey(step)}`;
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
        if (step.until) item.append(stepCheck(step));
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
              ctx.render();
            }),
          );
        card.append(title, line, tools);
        if (step.until) card.append(stepCheck(step));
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
      ctx.render(true);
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
        }
      });
      box.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        // Closes the picker alone: the view closes on Escape too, and would take the loop being written with it.
        event.stopPropagation();
        state.picker = false;
        ctx.render();
      });
      draw();
      const cancel = button('Cancel', () => {
        state.picker = false;
        ctx.render();
      });
      box.append(input, list, cancel);
      queueMicrotask(() => input.focus());
      return box;
    };

    const addStep = button('Add step', () => {
      const adding = state.stepsMode === 'advanced';
      if (adding) {
        draft.steps.push({ prompt: '', gate: false });
      } else {
        state.picker = true;
        pickerQuery = '';
      }
      ctx.render(adding);
    });
    addStep.disabled = draft.steps.length >= MAX_LOOP_STEPS;
    stepsField.append(
      steps,
      state.picker && state.stepsMode === 'simple' ? picker() : addStep,
      el(
        'p',
        state.stepsMode === 'simple'
          ? "Pick each step from your saved prompts and the commands of the loop's folder; switch to Advanced to type one or change its text. PR-URL and PROJ-XXX are filled from the workspace; LAST-RUN with when the loop last started."
          : 'Each step is sent once Claude finishes the one before. "Wait for me" types the step in but leaves sending it to you. "Repeat until" sends it again, with what failed, until a command passes or Claude\'s reply has a word, then stops for you after its last round. PR-URL and PROJ-XXX are filled from the workspace; LAST-RUN with when the loop last started.',
        'config-hint',
      ),
    );
    form.append(stepsField);

    form.append(scheduleFields(draft, changed), triggerFields(draft, changed));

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
      field(
        'Inbox folder',
        textInput(draft.inbox, 'none', (value) => {
          draft.inbox = value;
          changed();
        }),
        'A file landing here starts the loop, as cw trigger would; for a flow that can write to a synced folder but not reach the helper.',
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
      ctx.render();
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

  /** The pull request events that start the loop, each a checkbox with the repos it watches beside it. */
  function triggerFields(draft: LoopDraft, changed: () => void): HTMLElement {
    const wrap = el('fieldset', '', 'loops-triggers');
    wrap.append(el('legend', 'Starts for pull requests'));
    for (const trigger of draft.triggers) {
      const row = el('div', '', 'loops-row loops-trigger');
      const repos = textInput(trigger.repos, 'acme/app, acme/web', (value) => {
        trigger.repos = value;
        changed();
      });
      repos.setAttribute('aria-label', `Repos for: ${TRIGGER_LABELS[trigger.event]}`);
      repos.disabled = !trigger.on;
      row.append(
        checkbox(TRIGGER_LABELS[trigger.event], trigger.on, (checked) => {
          trigger.on = checked;
          repos.disabled = !checked;
          changed();
        }),
        repos,
      );
      wrap.append(row);
    }
    const folders = ctx.edit()?.repos ?? [];
    wrap.append(
      el(
        'p',
        `Each run gets a workspace of its own for the PR, with PR-URL filled in, once per PR (once per pushed commit for failing checks). When you add one, only what changed in the hour before starts; older ones are left. ${
          folders.length ? `Repos with a folder: ${folders.join(', ')}.` : 'Only repos with a folder in repoDirs can be watched.'
        } A new PR is looked for in watchRepos only.`,
        'config-hint',
      ),
    );
    return wrap;
  }

  return {
    open,
    render,
    setCommands(message) {
      if (message.cwd !== commandsFor) return false;
      commands = message.error ? [] : message.commands;
      return true;
    },
  };
}
