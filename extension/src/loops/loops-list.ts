import type { Workspace } from '../../../shared/protocol/workspace';
import { oneLine } from '../../../shared/sessions/timeline';
import { copyName, draftFromLoop, type LoopDraft, type LoopsEdit } from '../../../shared/workspaces/loop-draft';
import { type LoopRunRecord, runsOfLoop } from '../../../shared/workspaces/loop-history';
import { describeTriggers } from '../../../shared/workspaces/loop-triggers';
import {
  DEFAULT_ROUNDS,
  describeCheck,
  describeRun,
  isPullRequestUrl,
  type Loop,
  type LoopRun,
  loopOutline,
  stepPlaces,
  wantsPullRequest,
} from '../../../shared/workspaces/loops';
import { foldDetails } from '../ui/collapsible';
import { confirmButton, el } from '../ui/dom';
import { isTextField } from '../ui/focus';
import { button, checkbox } from '../ui/form';
import { formatDuration } from '../ui/format';
import { renderMarkdown } from '../ui/markdown-view';
import { stepChips } from './loop-strip';
import type { LoopsContext } from './loops-parts';

// How long a working run's pulse takes, as `loop-run-pulse` in loops.css.
const PULSE_MS = 2400;
// How long a run that has just ended stands out, as `loop-run-fresh` in loops.css.
const FRESH_MS = 5000;

/** The `cw seen` key a watcher's step uses, for its Forget button; null for a loop that is not a watcher. */
export function seenKeyOf(loop: Loop): string | null {
  for (const step of loop.steps) {
    const match = /`cw seen ([\w.-]{1,40}) /.exec(step.prompt);
    if (match) return match[1];
  }
  return null;
}

/** What the list can be narrowed to; a loop can be several, a watcher is also scheduled. */
export type LoopKind = 'running' | 'scheduled' | 'triggered' | 'watcher' | 'manual' | 'off';

const KIND_LABELS: [LoopKind, string][] = [
  ['running', 'Running'],
  ['scheduled', 'Scheduled'],
  ['triggered', 'Triggered'],
  ['watcher', 'Watchers'],
  ['manual', 'Manual'],
  ['off', 'Off'],
];

/** The kinds a loop is listed under: manual when nothing starts it on its own. */
export function kindsOf(loop: Loop, running: boolean): LoopKind[] {
  const kinds: LoopKind[] = [];
  if (running) kinds.push('running');
  if (loop.schedule) kinds.push('scheduled');
  const triggered = Boolean(loop.on?.length || loop.inbox);
  if (triggered) kinds.push('triggered');
  if (seenKeyOf(loop)) kinds.push('watcher');
  if (!loop.schedule && !triggered && !seenKeyOf(loop)) kinds.push('manual');
  if (loop.enabled === false) kinds.push('off');
  return kinds;
}

/** Whether a loop's name or one of its steps has every word of `query` in it, ignoring case. */
export function matchesQuery(loop: Loop, query: string): boolean {
  const text = [loop.name, ...loop.steps.map((step) => step.prompt)].join('\n').toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => text.includes(word));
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

/** The Loops view's list: a card for every loop in the file, with its runs, its past runs and what can be done with it. */
export function createLoopsList(
  ctx: LoopsContext,
  openLoop: (previous: string | null, draft: LoopDraft) => void,
): { render(): void; readonly dragging: boolean } {
  const { options, body } = ctx;
  const { send } = options;
  // The loops whose Recent runs are unfolded, kept across the redraws a poll makes.
  const expandedHistory = new Set<string>();
  // The loop whose Run now is asking for a pull request link, and what is typed in it so far.
  let askingPr: { name: string; link: string } | null = null;
  // Where each run's steps stood when its row was last drawn, by workspace, so a step that has just moved on is marked.
  const placesSeen = new Map<string, string[]>();
  // The past runs already shown, so one that has just ended stands out; null until the first list is drawn.
  let recordsSeen: Set<string> | null = null;
  // When each run that ended while the list was open was first shown, so it stands out for a while across redraws.
  const freshSince = new Map<string, number>();
  // What the list was last drawn from and as, so a redraw that would change nothing (most polls) leaves it, and a selection in it, alone.
  let drawnAs = '';
  // What the list is narrowed to, kept while the panel is open.
  let kind: LoopKind | 'all' = 'all';
  let query = '';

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
      const where = el('div', '', 'loop-run-text');
      const line = el('div');
      line.append(el('strong', options.workspaceName(id) ?? id), document.createTextNode(`: ${describeRun(run)}`));
      const places = stepPlaces(run);
      where.append(line, stepChips(run, placesSeen.get(id) ?? null));
      placesSeen.set(id, places);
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
   * while a run is under way there. A run whose workspace has been removed is resumed in it brought back from the archive.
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
    let fresh = false;
    for (const record of past) {
      const key = `${record.workspaceId}|${record.startedAt}`;
      if (recordsSeen !== null && !recordsSeen.has(key) && !freshSince.has(key)) freshSince.set(key, Date.now());
      shownRecords.add(key);
      const since = freshSince.get(key);
      const isNew = since !== undefined && Date.now() - since < FRESH_MS;
      fresh ||= isNew;
      const row = el('li', '', `loop-run past ${record.outcome}${isNew ? ' fresh' : ''}`);
      if (isNew) row.dataset.since = String(since);
      const text = el('div', '', 'loop-run-text');
      const where = !loop.workspace && record.workspace ? ` · ${record.workspace}` : '';
      text.append(el('div', `${when(record.startedAt)}${where} · ${describeRecord(record)}`, 'loop-run-when'));
      if (record.reply) {
        // Formatted as Claude wrote it; a long one starts folded.
        const reply = el('div', '', 'loop-run-reply');
        reply.append(renderMarkdown(record.reply, 200));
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
      } else if (record.sessionId) {
        const sessionId = record.sessionId;
        const entry = options.archived(record.workspaceId);
        if (entry) {
          const openButton = button('Open', () => options.restore(entry, sessionId));
          openButton.title = 'Its workspace was removed: bring it back from the archive with this conversation resumed';
          row.append(openButton);
        }
      }
      list.append(row);
    }
    details.append(list);
    foldDetails(details, `loop-history:${loop.name}`);
    // Folded, the run that has just ended is pointed out on the summary instead.
    if (fresh) {
      details.classList.add('fresh');
      details.dataset.since = String(Math.max(...[...list.querySelectorAll<HTMLElement>('[data-since]')].map((row) => Number(row.dataset.since))));
    }
    return details;
  }

  // The loop whose card is being dragged by its header.
  let dragged: string | null = null;

  /** The loop after `name` in the file, `skip` left out; null when it is last. */
  function nameAfter(name: string, skip: string): string | null {
    const names = ctx.names().filter((other) => other !== skip);
    return names[names.indexOf(name) + 1] ?? null;
  }

  /**
   * Drag to reorder, by the header only and not its switch, so the card's text can still be selected: it is dropped
   * before or after another card by which half it is over, as a section of the list is. `Alt+↑` and `Alt+↓` with focus
   * in the card move it one place, for the keyboard.
   */
  function attachDrag(card: HTMLElement, head: HTMLElement, name: string): void {
    const clear = () => card.classList.remove('drop-before', 'drop-after');
    head.title = 'Drag to move this loop; Alt+↑ or Alt+↓ moves it from the keyboard';
    // Not while a change waits for its answer: the move would be made against the file as it was.
    head.addEventListener('pointerdown', (event) => {
      card.draggable = !ctx.saving() && !(event.target as Element).closest('button, input, label, a, select, textarea');
    });
    head.addEventListener('pointerup', () => (card.draggable = false));
    card.addEventListener('keydown', (event) => {
      if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || isTextField(event.target)) return;
      event.preventDefault();
      const names = ctx.names();
      const at = names.indexOf(name);
      if (event.key === 'ArrowUp' && at > 0) ctx.move(name, names[at - 1]);
      if (event.key === 'ArrowDown' && at < names.length - 1) ctx.move(name, names[at + 2] ?? null);
    });
    card.addEventListener('dragstart', (event) => {
      // Text or a link dragged out of the card is not a move.
      if (!card.draggable) return;
      dragged = name;
      card.classList.add('dragging');
      event.dataTransfer?.setData('text/plain', name);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    });
    card.addEventListener('dragover', (event) => {
      if (!dragged || dragged === name) return;
      event.preventDefault();
      const { top, height } = card.getBoundingClientRect();
      const after = event.clientY > top + height / 2;
      card.classList.toggle('drop-before', !after);
      card.classList.toggle('drop-after', after);
    });
    card.addEventListener('dragleave', (event) => {
      if (!card.contains(event.relatedTarget as Node | null)) clear();
    });
    card.addEventListener('drop', (event) => {
      event.preventDefault();
      const moving = dragged;
      const after = card.classList.contains('drop-after');
      clear();
      if (!moving || moving === name) return;
      dragged = null;
      ctx.move(moving, after ? nameAfter(name, moving) : name);
    });
    // Fires after a drop, or alone when the drag is cancelled.
    card.addEventListener('dragend', () => {
      dragged = null;
      card.draggable = false;
      card.classList.remove('dragging');
      clear();
      ctx.render();
    });
  }

  function loopCard(loop: Loop, current: LoopsEdit): HTMLElement {
    const on = loop.enabled !== false;
    const card = el('article', '', on ? 'loop-card' : 'loop-card off');
    card.dataset.loop = loop.name;
    card.dataset.flip = `loop:${loop.name}`;
    const head = el('div', '', 'loop-card-head');
    const toggle = checkbox('On', on, (checked) => ctx.save(loop.name, { ...draftFromLoop(loop), enabled: checked }));
    toggle.classList.add('loop-toggle');
    toggle.title = on ? 'Turn off: its schedule and cw trigger stop starting it; Run now still works' : 'Turn on: its schedule and cw trigger start it again';
    (toggle.querySelector('input') as HTMLInputElement).disabled = ctx.saving();
    head.append(el('h3', loop.name), el('span', loopOutline(loop), 'loop-outline'), toggle);
    if (current.loops.length > 1) attachDrag(card, head, loop.name);
    const facts = el('ul', '', 'loop-facts');
    facts.append(
      el(
        'li',
        loop.workspace ? `Runs in "${loop.workspace}"${loop.fresh ? ', a new conversation each run' : ''}` : 'Each run started on its own gets a new workspace',
      ),
    );
    if (loop.cwd) facts.append(el('li', `Starts in ${loop.cwd}`));
    if (loop.inbox) facts.append(el('li', `Starts when a file lands in ${loop.inbox}`));
    const triggers = describeTriggers(loop);
    if (triggers) facts.append(el('li', triggers));
    const next = current.next[loop.name];
    if (!on) facts.append(el('li', 'Turned off: its schedule and cw trigger do not start it. Run now still does.'));
    else if (next) facts.append(el('li', `Next start ${when(next)}`));
    const steps = el('ol', '', 'loop-step-list');
    for (const step of loop.steps) {
      const item = el('li', oneLine(step.prompt));
      if (step.gate) item.append(el('span', 'waits for you', 'loop-gate'));
      if (step.until) item.append(el('span', `repeats until ${describeCheck(step.until)} passes, up to ${step.rounds ?? DEFAULT_ROUNDS} times`, 'loop-repeat'));
      steps.append(item);
    }
    const actions = el('div', '', 'settings-actions');
    actions.append(
      button('Run now', () => {
        // A loop whose steps use PR-URL needs a pull request to fill it; Run now asks for the link instead of sending the placeholder.
        if (!wantsPullRequest(loop)) return send({ type: 'triggerLoop', name: loop.name });
        askingPr = { name: loop.name, link: '' };
        ctx.render();
      }),
      button('Edit', () => openLoop(loop.name, draftFromLoop(loop))),
      button('Duplicate', () => openLoop(null, { ...draftFromLoop(loop), name: copyName(loop.name, ctx.names()) })),
    );
    const key = seenKeyOf(loop);
    if (key) actions.append(button('Forget handled posts', () => send({ type: 'forgetSeen', key })));
    const remove = button('Delete', () => {});
    actions.append(
      confirmButton(
        ctx.arming,
        `delete:${loop.name}`,
        remove,
        (armed) => {
          remove.textContent = armed ? 'Delete it?' : 'Delete';
          remove.classList.toggle('danger', armed);
        },
        () => ctx.save(loop.name, null),
      ),
    );
    // What the loop is (its steps, then the small print) comes first; its runs and workspaces sit just above the buttons.
    card.append(head, steps, facts);
    const live = runsOf(loop.name);
    const resting = restingOf(loop, live);
    if (live.length + resting.length > 0) card.append(runList(live, resting));
    const past = runsOfLoop(current.history ?? {}, loop.name);
    if (past.length) card.append(historyList(loop, past, live));
    const foot = askingPr?.name === loop.name ? prPrompt(loop) : actions;
    foot.dataset.flip = `loop-foot:${loop.name}`;
    card.append(foot);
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
      ctx.render();
    });
    const cancel = button('Cancel', () => {
      askingPr = null;
      ctx.render();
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
      else if (event.key === 'Escape') {
        // Closes the box alone, not the view as well.
        event.stopPropagation();
        cancel.click();
      }
    });
    check();
    const row = el('div', '', 'settings-actions');
    row.append(input, start, cancel);
    box.append(el('span', 'Pull request', 'config-label'), row, hint);
    queueMicrotask(() => input.focus());
    return box;
  }

  /** The chips that narrow the list to a kind of loop, each with how many there are, and a box that searches names and steps. */
  function filterBar(counts: Map<LoopKind, number>, total: number): HTMLElement {
    const bar = el('div', '', 'loops-filter');
    // Tabs like the prompt picker's, a count beside each.
    const chips = el('div', '', 'segmented loops-filter-tabs');
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', 'Show');
    const chip = (value: LoopKind | 'all', label: string, count: number) => {
      const node = button(
        label,
        () => {
          kind = value;
          ctx.render();
        },
        value === kind ? 'active' : '',
      );
      node.setAttribute('aria-pressed', String(value === kind));
      node.dataset.kind = value;
      node.append(el('span', String(count), 'count'));
      return node;
    };
    chips.append(chip('all', 'All', total));
    // A kind no loop is is left out, unless it is the one picked.
    for (const [value, label] of KIND_LABELS) {
      const count = counts.get(value) ?? 0;
      if (count > 0 || value === kind) chips.append(chip(value, label, count));
    }
    const search = el('input', '', 'loops-search');
    search.type = 'search';
    search.placeholder = 'Search names and steps';
    search.setAttribute('aria-label', 'Search loops');
    search.autocomplete = 'off';
    search.spellcheck = false;
    search.value = query;
    search.addEventListener('input', () => {
      query = search.value;
      ctx.render();
    });
    search.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !query) return;
      // Clears the search before Escape closes the view.
      event.stopPropagation();
      query = '';
      ctx.render();
    });
    bar.append(search, chips);
    return bar;
  }

  // The past runs drawn this time, which become the seen ones once the list is put in place.
  let shownRecords = new Set<string>();

  function render(): void {
    const current = ctx.edit();
    if (!current) {
      const error = ctx.error();
      body.replaceChildren(el('p', error ? `Could not read the loops file: ${error}` : 'Loading…', 'settings-note'));
      drawnAs = '';
      return;
    }
    // The search and tabs lead; New loop and Watcher are in the bar above, and where the file is goes at the foot.
    const parts: HTMLElement[] = [];
    if (current.held) parts.push(el('p', `${current.held} Run now still starts a run.`, 'settings-note warn loops-held'));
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
    const kinds = new Map(current.loops.map((loop) => [loop, kindsOf(loop, runsOf(loop.name).length > 0)]));
    const counts = new Map<LoopKind, number>();
    for (const list of kinds.values()) for (const k of list) counts.set(k, (counts.get(k) ?? 0) + 1);
    if (current.loops.length > 1) parts.unshift(filterBar(counts, current.loops.length));
    const shown = current.loops.filter((loop) => (kind === 'all' || kinds.get(loop)?.includes(kind)) && matchesQuery(loop, query));
    if (current.loops.length > 0 && shown.length === 0) {
      const none = el('p', 'No loops match. ', 'settings-empty');
      none.append(
        button('Show all', () => {
          kind = 'all';
          query = '';
          ctx.render();
        }),
      );
      parts.push(none);
    }
    for (const loop of shown) parts.push(loopCard(loop, current));
    parts.push(el('p', `Saved in ${current.path}. Steps marked "waits for you" stop the run until you send them.`, 'settings-note loops-foot'));
    // The tabs are rebuilt on every redraw, the poll's included, so they keep the place they were scrolled to.
    const as = JSON.stringify([current, options.runs()]) + parts.map((part) => part.outerHTML).join('');
    recordsSeen = shownRecords;
    shownRecords = new Set();
    if (as === drawnAs && body.querySelector('.loops-foot')) {
      // An On switch whose change was not saved is not in the markup, so it is put back by hand.
      const drawnSwitches = body.querySelectorAll<HTMLInputElement>('.loop-toggle input');
      const switches = parts.flatMap((part) => [...part.querySelectorAll<HTMLInputElement>('.loop-toggle input')]);
      switches.forEach((input, i) => {
        drawnSwitches[i].checked = input.checked;
      });
      return;
    }
    drawnAs = as;
    const scrolled = body.querySelector('.loops-filter-tabs')?.scrollLeft ?? 0;
    body.replaceChildren(...parts);
    const tabs = body.querySelector('.loops-filter-tabs');
    if (tabs) tabs.scrollLeft = scrolled;
    // On the clock rather than from when the row was drawn, so a redraw does not restart a working run's pulse.
    for (const row of body.querySelectorAll<HTMLElement>('.loop-run:not(.past)')) row.style.animationDelay = `-${Date.now() % PULSE_MS}ms`;
    // A run that has just ended carries on standing out from where it had got to.
    for (const node of body.querySelectorAll<HTMLElement>('.fresh[data-since]')) node.style.animationDelay = `-${Date.now() - Number(node.dataset.since)}ms`;
  }

  return {
    render,
    get dragging() {
      return dragged !== null;
    },
  };
}
