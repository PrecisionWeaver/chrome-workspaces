import { describe, expect, it } from 'vitest';
import { replyKey } from './quick-replies';
import { isLongTurn, type PrStanding, prSituations, SITUATIONS, type Situation } from './reply-situations';

const AT = Date.parse('2026-01-01T10:00:00Z');
const newest = (key = 'have a look', endedAt: number | null = AT) => ({ key, startedAt: AT - 60_000, endedAt });
const pr = (over: Partial<PrStanding> = {}): PrStanding => ({
  state: 'OPEN',
  isDraft: false,
  conflicting: false,
  mergedAt: null,
  checks: { passed: 3, failed: 0, pending: 0 },
  author: 'octocat',
  ...over,
});

describe('prSituations', () => {
  it('has nothing to say of an open pull request that is fine, or a closed one', () => {
    expect(prSituations(pr(), newest())).toEqual([]);
    expect(prSituations(pr({ state: 'CLOSED', conflicting: true }), newest())).toEqual([]);
  });

  it('puts conflicts before failing checks', () => {
    expect(prSituations(pr({ conflicting: true, checks: { passed: 1, failed: 2, pending: 0 } }), newest())).toEqual(['conflicts', 'failing']);
  });

  it('calls a draft ready once its checks have run and passed', () => {
    const draft = (checks: PrStanding['checks'], over = {}) => prSituations(pr({ isDraft: true, checks, ...over }), newest());
    expect(draft({ passed: 3, failed: 0, pending: 0 })).toEqual(['ready']);
    expect(draft({ passed: 3, failed: 0, pending: 1 })).toEqual([]);
    expect(draft({ passed: 0, failed: 0, pending: 0 })).toEqual([]);
    expect(draft({ passed: 3, failed: 1, pending: 0 })).toEqual(['failing']);
    expect(draft({ passed: 3, failed: 0, pending: 0 }, { conflicting: true })).toEqual(['conflicts']);
  });

  it('has a merge as news only when it came after the turn, not when claude made it', () => {
    const merged = (mergedAt: string | null) => prSituations(pr({ state: 'MERGED', mergedAt }), newest());
    expect(merged('2026-01-01T10:05:00Z')).toEqual(['merged']);
    expect(merged('2026-01-01T09:55:00Z')).toEqual([]);
    expect(merged(null)).toEqual([]);
    expect(prSituations(pr({ state: 'MERGED', mergedAt: '2026-01-01T10:05:00Z' }), newest('stopped', null))).toEqual([]);
  });

  it('does not suggest what was only just said', () => {
    expect(prSituations(pr({ conflicting: true }), newest('we have merge conflicts'))).toEqual([]);
    expect(prSituations(pr({ isDraft: true }), newest('mark it ready'))).toEqual([]);
  });
});

describe('the ways of saying it', () => {
  it.each<[Situation, string[], string[]]>([
    ['conflicts', ['we have merge conflicts', 'We have a merge conflict!', 'fix the merge conflicts'], ['do we have merge conflicts', 'merge it']],
    ['failing', ['we have failing checks', 'fix the failing tests'], ['no failing checks', 'the checks']],
    ['ready', ['mark it ready', 'put it in ready state', 'mark this as ready for review'], ['do you think its ready?', 'ready']],
    ['merged', ['merged', 'i merged it', 'ok merged'], ['merge it', 'is it merged']],
    ['checkIn', ['hows it going', 'hows it going?', "How's it going?", 'how is it going'], ['how do i do it']],
  ])('knows those of %s', (situation, yes, no) => {
    const { said, plain } = SITUATIONS[situation];
    for (const text of yes) expect(said.test(replyKey(text)), text).toBe(true);
    for (const text of no) expect(said.test(replyKey(text)), text).toBe(false);
    expect(said.test(replyKey(plain)), plain).toBe(true);
  });
});

it('asks after a turn that has gone on for three minutes', () => {
  const turn = { key: 'have a look', startedAt: AT, endedAt: null };
  expect(isLongTurn(turn, AT + 179_000)).toBe(false);
  expect(isLongTurn(turn, AT + 180_000)).toBe(true);
  expect(isLongTurn({ ...turn, endedAt: AT + 1000 }, AT + 180_000)).toBe(false);
});
