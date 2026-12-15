import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { LoopRunRecord } from '../../../shared/workspaces/loop-history';
import { LoopHistoryStore } from './history-store';

const file = () => join(mkdtempSync(join(tmpdir(), 'cw-loop-history-')), 'loop-history.json');
const record = (over: Partial<LoopRunRecord> = {}): LoopRunRecord => ({
  loop: 'Review PR',
  workspaceId: 'ws-0123abcd',
  workspace: 'acme/app#7',
  sessionId: null,
  startedAt: '2026-01-01T00:00:00.000Z',
  endedAt: '2026-01-01T00:00:30.000Z',
  outcome: 'finished',
  reply: 'Started nothing.',
  ...over,
});

describe('LoopHistoryStore', () => {
  it('keeps each run that ends, newest first, across a restart', () => {
    const path = file();
    const store = new LoopHistoryStore(path);
    store.add(record({ reply: 'first' }));
    store.add(record({ reply: 'second', outcome: 'stopped' }));
    expect(new LoopHistoryStore(path).all()['review pr'].map((r) => r.reply)).toEqual(['second', 'first']);
  });

  it('drops what it cannot trust in the file', () => {
    const path = file();
    writeFileSync(path, JSON.stringify({ 'Review PR': [record(), { loop: 'Review PR' }], other: 'nope' }));
    expect(new LoopHistoryStore(path).all()).toEqual({ 'review pr': [record()] });
  });

  it('starts empty from a file it cannot read, and says so', () => {
    const path = file();
    writeFileSync(path, '{ nope');
    const logs: string[] = [];
    expect(new LoopHistoryStore(path, (line) => logs.push(line)).all()).toEqual({});
    expect(logs[0]).toContain('could not read');
  });
});
