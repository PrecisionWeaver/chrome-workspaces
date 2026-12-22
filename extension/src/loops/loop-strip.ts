import type { ControlToHelper } from '../../../shared/protocol/protocol';
import type { Workspace } from '../../../shared/protocol/workspace';
import { describeRun, type LoopRun, stepPlaces } from '../../../shared/workspaces/loops';
import { $, el } from '../ui/dom';

export interface LoopStripOptions {
  send(message: ControlToHelper): unknown;
  /** The run in a workspace, if it has one. */
  run(id: string): LoopRun | undefined;
}

export interface LoopStrip {
  /** Shows the run of the workspace whose terminal is in view; hidden when there is none, or no terminal is showing. */
  render(workspace: Workspace | undefined): void;
}

/**
 * A run's steps as numbered chips, each marked done, current or pending, and a gate dashed. `was` is where they stood
 * when last drawn: a chip whose place has changed since is marked `moved`, which animates it into its new look.
 */
export function stepChips(run: LoopRun, was: readonly string[] | null): HTMLOListElement {
  const steps = el('ol', '', 'loop-steps');
  const places = stepPlaces(run);
  run.steps.forEach((step, index) => {
    const moved = was && was[index] !== places[index] ? ' moved' : '';
    const chip = el('li', String(index + 1), `loop-step ${places[index]}${step.gate ? ' gate' : ''}${moved}`);
    chip.title = `${step.gate ? 'Gate: pasted for you to send\n' : ''}${step.prompt}`;
    steps.append(chip);
  });
  return steps;
}

/** The strip above the terminal while its workspace runs a loop: the steps, where the run is, and Stop or Resume. */
export function createLoopStrip({ send, run }: LoopStripOptions): LoopStrip {
  const strip = $<HTMLDivElement>('loop-strip');
  // What is drawn, so a render that changes nothing leaves the buttons, and the focus on them, alone.
  let drawn = '';
  // Where each step stood when the strip was last drawn, and for which workspace, so a step that has just moved on is marked.
  let placed: { id: string; places: string[] } | null = null;

  return {
    render(workspace) {
      const current = workspace ? run(workspace.id) : undefined;
      const key = workspace && current ? JSON.stringify([workspace.id, current]) : '';
      if (key === drawn) return;
      drawn = key;
      strip.hidden = !current;
      if (!workspace || !current) {
        strip.replaceChildren();
        return;
      }
      const { id } = workspace;
      const places = stepPlaces(current);
      const steps = stepChips(current, placed?.id === id ? placed.places : null);
      placed = { id, places };
      const stop = el('button', 'Stop', 'settings-btn');
      stop.type = 'button';
      stop.title = 'Send no more steps; what Claude is doing carries on';
      stop.addEventListener('click', () => send({ type: 'stopLoop', id }));
      const where = el('span', describeRun(current), `loop-state ${current.state}`);
      // A narrow panel cuts it short.
      where.title = describeRun(current);
      const nodes: Node[] = [el('span', current.loop, 'loop-name'), steps, where];
      if (current.state === 'paused') {
        const resume = el('button', 'Resume', 'settings-btn');
        resume.type = 'button';
        resume.title = current.cutOff ? `Send step ${current.sent} again` : `Carry on from step ${current.sent + 1}`;
        resume.addEventListener('click', () => send({ type: 'resumeLoop', id }));
        nodes.push(resume);
      }
      strip.replaceChildren(...nodes, stop);
    },
  };
}
