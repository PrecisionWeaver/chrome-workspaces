import type { ControlToHelper } from '../../../shared/protocol/protocol';
import type { HistoryEntry, Prompt, Workspace } from '../../../shared/protocol/workspace';
import type { LoopDraft, LoopsEdit } from '../../../shared/workspaces/loop-draft';
import type { LoopRun } from '../../../shared/workspaces/loops';
import type { WatcherDraft } from '../../../shared/workspaces/teams-watcher';
import { type Arming, el } from '../ui/dom';
import { button } from '../ui/form';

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
  /** The archived workspace that was `id` before it was removed, if it is still kept. */
  archived(id: string): HistoryEntry | null;
  /** Brings an archived workspace back with `sessionId` resumed in it, and shows it. */
  restore(entry: HistoryEntry, sessionId: string): void;
  /** Called when the view opens or closes, so the panel can swap it with the terminal. */
  onToggle(): void;
  /** The saved prompts, offered as steps. */
  prompts(): Prompt[];
}

/** How the form shows a loop's steps: picked from prompts and commands, or typed. */
export type StepsMode = 'simple' | 'advanced';

export type LoopFormState = { kind: 'loop'; previous: string | null; draft: LoopDraft; stepsMode: StepsMode; picker: boolean };
export type WatcherFormState = { kind: 'watcher'; draft: WatcherDraft; allow: boolean };
export type Mode = { kind: 'list' } | LoopFormState | WatcherFormState;

/** What the view's parts (the list, the loop form, the watcher form) share with it. */
export interface LoopsContext {
  readonly options: LoopsViewOptions;
  /** Where the view draws. */
  readonly body: HTMLElement;
  readonly arming: Arming;
  /** The loops file as last read, or null before the first answer. */
  edit(): LoopsEdit | null;
  /** Why the loops file could not be read, if it could not. */
  error(): string | null;
  /** Whether a save is waiting for its answer. */
  saving(): boolean;
  /** The name of every loop in the file. */
  names(): string[];
  /** Shows another of the view's pages: the list or a form. */
  setMode(mode: Mode): void;
  /** Draws the page again; `moved` when a change moved, added or removed a card, so it is seen to. */
  render(moved?: boolean): void;
  /** Writes one loop (null deletes it), replacing the one named `previous`. */
  save(previous: string | null, draft: LoopDraft | null): void;
  /** Moves the loop `name` to just before `before` (null: last), showing the new order at once. */
  move(name: string, before: string | null): void;
}

/** The problems list and Save button of a form, kept current as it is typed in without redrawing the inputs. */
export function formFooter(ctx: LoopsContext, problemsOf: () => string[], onSave: () => void, saveLabel: string): { node: HTMLElement; update(): void } {
  const problems = el('ul', '', 'loops-problems');
  const saveButton = button(saveLabel, onSave);
  const actions = el('div', '', 'settings-actions');
  actions.append(
    saveButton,
    button('Cancel', () => ctx.setMode({ kind: 'list' })),
  );
  const node = el('div', '', 'loops-footer');
  node.append(problems, actions);
  const update = () => {
    const found = problemsOf();
    problems.replaceChildren(...found.map((problem) => el('li', problem)));
    saveButton.disabled = found.length > 0 || ctx.saving() || !ctx.edit();
    saveButton.textContent = ctx.saving() ? 'Saving…' : saveLabel;
  };
  update();
  return { node, update };
}
