import { ruleLoops, watcherKey, watcherLoop, watcherPermissions, watcherProblems, type WatcherDraft } from '../../../shared/workspaces/teams-watcher';
import { el } from '../ui/dom';
import { button, checkbox, field, textInput } from '../ui/form';
import { formFooter, type LoopsContext, type WatcherFormState } from './loops-parts';

/** The folder permissions to write once the watcher they are for has been saved. */
export interface WatcherSettings {
  cwd: string;
  key: string;
  loops: string[];
  prLoops: string[];
}

export function newWatcher(): WatcherDraft {
  return { name: 'Teams watch', channel: '', link: '', rules: [{ when: '', loop: '', pr: false }], everyMinutes: 15, cwd: '~/watchers/teams' };
}

/**
 * The form that sets up a Teams watcher: a loop that checks a chat or channel and starts the loops its rules name.
 * Saving hands `onSave` the folder permissions to write after it (null when they are not wanted), then saves the loop.
 */
export function renderWatcher(ctx: LoopsContext, state: WatcherFormState, onSave: (settings: WatcherSettings | null) => void): void {
  const { draft } = state;
  const loopNames = ctx.names();
  const form = el('div', '', 'loops-form');
  const preview = el('pre', '', 'loops-preview');
  const allowList = el('ul', '', 'loops-allow');
  const foot = formFooter(
    ctx,
    () => watcherProblems(draft, loopNames, loopNames),
    () => {
      const key = watcherKey(draft.name);
      onSave(state.allow ? { cwd: draft.cwd.trim(), key, ...ruleLoops(draft.rules) } : null);
      ctx.save(null, watcherLoop(draft));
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
      ctx.render();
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
      ctx.render();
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
  ctx.body.replaceChildren(form);
  changed();
}
