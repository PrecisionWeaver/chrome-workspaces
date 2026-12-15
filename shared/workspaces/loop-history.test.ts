import { describe, expect, it } from 'vitest';
import { addRecord, isLoopRunRecord, type LoopRunRecord, MAX_REPLY_LENGTH, RUNS_KEPT_PER_LOOP, runsOfLoop, trimReply } from './loop-history';

const record = (over: Partial<LoopRunRecord> = {}): LoopRunRecord => ({
  loop: 'Review PR',
  workspaceId: 'ws-0123abcd',
  workspace: 'acme/app#7',
  sessionId: '11111111-2222-3333-4444-555555555555',
  startedAt: '2026-01-01T00:00:00.000Z',
  endedAt: '2026-01-01T00:00:30.000Z',
  outcome: 'finished',
  reply: 'Started nothing.',
  ...over,
});

describe('isLoopRunRecord', () => {
  it('takes a record, with or without its workspace, session and reply', () => {
    expect(isLoopRunRecord(record())).toBe(true);
    expect(isLoopRunRecord(record({ workspace: null, sessionId: null, reply: null }))).toBe(true);
  });

  it('turns down anything else', () => {
    expect(isLoopRunRecord(null)).toBe(false);
    expect(isLoopRunRecord({ ...record(), outcome: 'exploded' })).toBe(false);
    expect(isLoopRunRecord({ ...record(), startedAt: 7 })).toBe(false);
    expect(isLoopRunRecord({ ...record(), reply: undefined })).toBe(false);
  });
});

describe('trimReply', () => {
  it('cuts a long reply to the most a card shows, and drops an empty one', () => {
    expect(trimReply('  done  ')).toBe('done');
    expect(trimReply('   ')).toBeNull();
    expect(trimReply(null)).toBeNull();
    const cut = trimReply('x'.repeat(MAX_REPLY_LENGTH + 10)) as string;
    expect(cut).toHaveLength(MAX_REPLY_LENGTH);
    expect(cut.endsWith('…')).toBe(true);
  });
});

describe('addRecord', () => {
  it('puts the newest run first, under the loop whatever its case, and keeps only the most recent', () => {
    let history = addRecord({}, record({ endedAt: '1' }));
    history = addRecord(history, record({ loop: 'review pr', endedAt: '2' }));
    expect(runsOfLoop(history, 'REVIEW PR').map((r) => r.endedAt)).toEqual(['2', '1']);
    for (let i = 0; i < RUNS_KEPT_PER_LOOP; i++) history = addRecord(history, record({ endedAt: `n${i}` }));
    expect(runsOfLoop(history, 'Review PR')).toHaveLength(RUNS_KEPT_PER_LOOP);
    expect(runsOfLoop(history, 'Review PR')[0].endedAt).toBe(`n${RUNS_KEPT_PER_LOOP - 1}`);
  });

  it('leaves other loops alone, and has nothing for a loop that never ran', () => {
    const history = addRecord({ other: [record({ loop: 'Other' })] }, record());
    expect(runsOfLoop(history, 'Other')).toHaveLength(1);
    expect(runsOfLoop(history, 'Nightly')).toEqual([]);
  });
});
