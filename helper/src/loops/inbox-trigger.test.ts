import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Loop } from '../../../shared/workspaces/loops';
import { InboxTrigger } from './inbox-trigger';
import type { TriggerOutcome } from './scheduler';

const started: TriggerOutcome = { outcome: 'started', workspace: { id: 'w1', name: 'Support' }, created: false };

function setup(loop: Partial<Loop> = {}, outcome: TriggerOutcome | (() => TriggerOutcome) = started) {
  const dir = mkdtempSync(join(tmpdir(), 'cw-inbox-'));
  const loops: Loop[] = [{ name: 'Support watch', steps: [{ prompt: 'look', gate: false }], inbox: '~/inbox', ...loop }];
  const trigger = vi.fn((_loop: string) => (typeof outcome === 'function' ? outcome() : outcome));
  const log = vi.fn();
  const inbox = new InboxTrigger({ loops: () => loops, folder: (path) => (path === '~/inbox' ? dir : null), trigger, log });
  const drop = (name: string) => writeFileSync(join(dir, name), '{"id":"1734512345678"}');
  return { dir, loops, trigger, log, inbox, drop };
}

describe('InboxTrigger', () => {
  it('starts the loop once for the files that arrived together, then removes them', () => {
    const { dir, trigger, inbox, drop, log } = setup();
    drop('1.json');
    drop('2.json');
    inbox.check();
    expect(trigger).toHaveBeenCalledTimes(1);
    expect(trigger).toHaveBeenCalledWith('Support watch');
    expect(readdirSync(dir)).toEqual([]);
    expect(log).toHaveBeenCalledWith('loop inbox: Support watch started in Support');
    inbox.check();
    expect(trigger).toHaveBeenCalledTimes(1);
  });

  it('leaves out folders and the hidden or partial files a sync client writes', () => {
    const { dir, trigger, inbox, drop } = setup();
    drop('.849C9593-D756-4E56-8D6E-42412F2A707B');
    drop('~$note.json');
    drop('1.json.tmp');
    mkdirSync(join(dir, 'sub'));
    inbox.check();
    expect(trigger).not.toHaveBeenCalled();
  });

  it('removes the files once the run takes its place in line', () => {
    const { dir, inbox, drop } = setup({}, { outcome: 'queued', position: 2 });
    drop('1.json');
    inbox.check();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('keeps the files while the run is skipped, says why once, and starts it when it can', () => {
    let outcome: TriggerOutcome = { outcome: 'skipped', reason: 'Support is still running "Support watch".' };
    const { dir, trigger, inbox, drop, log } = setup({}, () => outcome);
    drop('1.json');
    inbox.check();
    inbox.check();
    expect(existsSync(join(dir, '1.json'))).toBe(true);
    expect(log.mock.calls.filter(([line]) => String(line).includes('waits'))).toHaveLength(1);
    outcome = started;
    inbox.check();
    expect(trigger).toHaveBeenCalledTimes(3);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('keeps the files when the start throws', () => {
    const { dir, inbox, drop, log } = setup({}, () => {
      throw new Error('~/gone is not a folder');
    });
    drop('1.json');
    inbox.check();
    expect(existsSync(join(dir, '1.json'))).toBe(true);
    expect(log).toHaveBeenCalledWith('loop inbox: Support watch not started: ~/gone is not a folder');
  });

  it('removes a turned-off loop’s files without starting it', () => {
    const { dir, trigger, inbox, drop } = setup({ enabled: false });
    drop('1.json');
    inbox.check();
    expect(trigger).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('says once that an inbox is not a folder, and passes over loops without one', () => {
    const { inbox, trigger, log, loops } = setup({ inbox: '~/missing' });
    loops.push({ name: 'Other', steps: [{ prompt: 'x', gate: false }] });
    inbox.check();
    inbox.check();
    expect(trigger).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('loop inbox: Support watch ~/missing is not a folder, so nothing in it starts the loop');
  });

  it('does nothing when the loops file cannot be read', () => {
    const log = vi.fn();
    const inbox = new InboxTrigger({
      loops: () => {
        throw new Error('bad json');
      },
      folder: () => null,
      trigger: vi.fn(),
      log,
    });
    inbox.check();
    expect(log).not.toHaveBeenCalled();
  });

  it('looks on a timer until stopped', () => {
    vi.useFakeTimers();
    try {
      const { inbox, drop, trigger } = setup();
      inbox.start();
      expect(trigger).not.toHaveBeenCalled();
      drop('1.json');
      vi.advanceTimersByTime(15_000);
      expect(trigger).toHaveBeenCalledTimes(1);
      inbox.stop();
      drop('2.json');
      vi.advanceTimersByTime(15_000);
      expect(trigger).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
