// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoopRun } from '../../../shared/workspaces/loops';
import { loadPanelHtml, makeWorkspace } from '../../testing/fixtures';
import { createLoopStrip, type LoopStrip } from './loop-strip';

const workspace = makeWorkspace({ id: 'ws-0000000a' });
const run = (over: Partial<LoopRun> = {}): LoopRun => ({
  loop: 'Review PR',
  steps: [
    { prompt: '/code-review https://github.com/acme/app/pull/7', gate: false },
    { prompt: 'draft the review', gate: false },
    { prompt: 'post it', gate: true },
  ],
  sent: 2,
  state: 'running',
  sentAt: '2026-01-01T00:00:00.000Z',
  ...over,
});

let runs: Record<string, LoopRun>;
let strip: LoopStrip;
const send = vi.fn();
const el = () => document.getElementById('loop-strip') as HTMLDivElement;
const chips = () => [...el().querySelectorAll('.loop-step')].map((chip) => chip.className.replace('loop-step ', ''));
const button = (label: string) => [...el().querySelectorAll('button')].find((b) => b.textContent === label);

beforeEach(() => {
  loadPanelHtml();
  send.mockClear();
  runs = {};
  strip = createLoopStrip({ send, run: (id) => runs[id] });
});

describe('the loop strip', () => {
  it('stays hidden for a workspace that runs no loop, and when no terminal is showing', () => {
    strip.render(workspace);
    expect(el().hidden).toBe(true);
    runs[workspace.id] = run();
    strip.render(undefined);
    expect(el().hidden).toBe(true);
  });

  it('shows the loop, each step by its place with the gate marked, and where the run is', () => {
    runs[workspace.id] = run();
    strip.render(workspace);
    expect(el().hidden).toBe(false);
    expect(el().querySelector('.loop-name')!.textContent).toBe('Review PR');
    expect(chips()).toEqual(['done', 'current', 'pending gate']);
    expect(el().querySelector('.loop-state')!.textContent).toBe('Step 2 of 3 is with Claude');
    expect((el().querySelector('.gate') as HTMLElement).title).toBe('Gate: pasted for you to send\npost it');
    expect(button('Resume')).toBeUndefined();
  });

  it('says a gate is the person’s to send', () => {
    runs[workspace.id] = run({ sent: 3, state: 'gate' });
    strip.render(workspace);
    expect(chips()).toEqual(['done', 'done', 'current gate']);
    expect(el().querySelector('.loop-state')!.textContent).toBe('Step 3 of 3 is yours to send: press Enter');
  });

  it('stops the run, and resumes a paused one', () => {
    runs[workspace.id] = run({ sent: 1, state: 'paused' });
    strip.render(workspace);
    expect(chips()).toEqual(['done', 'pending', 'pending gate']);
    button('Resume')!.click();
    button('Stop')!.click();
    expect(send.mock.calls.map(([message]) => message)).toEqual([
      { type: 'resumeLoop', id: workspace.id },
      { type: 'stopLoop', id: workspace.id },
    ]);
  });

  it('says a step was cut off, and that Resume sends it again', () => {
    runs[workspace.id] = run({ sent: 2, state: 'paused', cutOff: true });
    strip.render(workspace);
    expect(chips()).toEqual(['done', 'current', 'pending gate']);
    expect(button('Resume')!.title).toBe('Send step 2 again');
    expect(el().querySelector<HTMLElement>('.loop-state')!.title).toBe('Paused at step 2 of 3: Claude did not finish it');
  });

  it('leaves what is drawn alone until the run changes, then follows it, and clears when it ends', () => {
    runs[workspace.id] = run();
    strip.render(workspace);
    const stop = button('Stop');
    strip.render(workspace);
    expect(button('Stop')).toBe(stop);
    runs[workspace.id] = run({ sent: 3, state: 'gate' });
    strip.render(workspace);
    expect(button('Stop')).not.toBe(stop);
    delete runs[workspace.id];
    strip.render(workspace);
    expect(el().hidden).toBe(true);
    expect(el().children).toHaveLength(0);
  });

  it('marks the steps that have just moved on, for their animation, and none on a first draw or another workspace', () => {
    const other = makeWorkspace({ id: 'ws-0000000b' });
    runs[workspace.id] = run();
    runs[other.id] = run({ sent: 3, state: 'gate' });
    strip.render(workspace);
    expect(el().querySelectorAll('.moved')).toHaveLength(0);
    runs[workspace.id] = run({ sent: 3, state: 'gate' });
    strip.render(workspace);
    expect(chips()).toEqual(['done', 'done moved', 'current gate moved']);
    runs[workspace.id] = run({ sent: 3, state: 'paused' });
    strip.render(workspace);
    expect(chips()).toEqual(['done', 'done', 'done gate moved']);
    strip.render(other);
    expect(el().querySelectorAll('.moved')).toHaveLength(0);
  });
});
