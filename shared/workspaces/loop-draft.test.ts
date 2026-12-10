import { describe, expect, it } from 'vitest';
import { copyName, draftFromLoop, draftProblems, emptyDraft, entryFromDraft, type LoopDraft } from './loop-draft';
import { type Loop, parseLoops } from './loops';

const draft = (over: Partial<LoopDraft> = {}): LoopDraft => ({ ...emptyDraft(), name: 'Review', steps: [{ prompt: 'look', gate: false }], ...over });

describe('a loop as the form edits it', () => {
  it('goes back to the file as the same loop, for every kind of schedule and setting', () => {
    const loops: Loop[] = [
      { name: 'Plain', steps: [{ prompt: 'a', gate: false }] },
      {
        name: 'Every',
        steps: [
          { prompt: 'a', gate: false },
          { prompt: 'post it', gate: true },
        ],
        schedule: { every: 90 },
        workspace: 'Triage',
        cwd: '~/code',
        fresh: true,
      },
      { name: 'Hourly', steps: [{ prompt: 'a', gate: false }], schedule: { every: 120 } },
      { name: 'Daily', steps: [{ prompt: 'a', gate: false }], schedule: { every: 2 * 24 * 60 } },
      { name: 'Weekdays', steps: [{ prompt: 'a', gate: false }], schedule: { at: ['09:00', '14:30'], days: [1, 2, 3, 4, 5] } },
      { name: 'Everyday', steps: [{ prompt: 'a', gate: false }], schedule: { at: ['07:05'], days: [0, 1, 2, 3, 4, 5, 6] } },
      { name: 'Some days', steps: [{ prompt: 'a', gate: false }], schedule: { at: ['18:00'], days: [1, 4] } },
    ];
    expect(parseLoops(loops.map((loop) => entryFromDraft(draftFromLoop(loop))))).toEqual(loops);
  });

  it('writes a step with no gate as its text, and leaves blanks out', () => {
    expect(
      entryFromDraft(
        draft({
          name: ' Review ',
          steps: [
            { prompt: ' look ', gate: false },
            { prompt: 'post', gate: true },
          ],
          workspace: ' ',
          fresh: true,
        }),
      ),
    ).toEqual({ name: 'Review', steps: ['look', { prompt: 'post', gate: true }] });
    expect(entryFromDraft(draft({ schedule: { kind: 'every', amount: 90, unit: 'm' } })).schedule).toEqual({ every: '90m' });
    expect(entryFromDraft(draft({ schedule: { kind: 'at', times: ['9:00'], days: [5, 1] } })).schedule).toEqual({ at: ['9:00'], days: ['mon', 'fri'] });
  });
});

describe('what stops a loop from being saved', () => {
  it('passes a complete loop', () => {
    expect(draftProblems(draft(), ['Other'])).toEqual([]);
  });

  it.each<[string, Partial<LoopDraft>, string[], string]>([
    ['no name', { name: ' ' }, [], 'Give the loop a name.'],
    ['a long name', { name: 'x'.repeat(61) }, [], 'The name is longer than 60 characters.'],
    ['a taken name, case aside', { name: 'other' }, ['Other'], 'Another loop is already called "other".'],
    ['no steps', { steps: [] }, [], 'Add a step.'],
    [
      'an empty step',
      {
        steps: [
          { prompt: 'a', gate: false },
          { prompt: '  ', gate: true },
        ],
      },
      [],
      'Step 2 is empty.',
    ],
    [
      'an interval under 5 minutes',
      { schedule: { kind: 'every', amount: 4, unit: 'm' } },
      [],
      'Repeat every 5 minutes at the most often, and every 7 days at the least.',
    ],
    [
      'an interval over 7 days',
      { schedule: { kind: 'every', amount: 8, unit: 'd' } },
      [],
      'Repeat every 5 minutes at the most often, and every 7 days at the least.',
    ],
    ['no time', { schedule: { kind: 'at', times: [], days: [1] } }, [], 'Add a time of day.'],
    ['a time that is not HH:MM', { schedule: { kind: 'at', times: ['9am'], days: [1] } }, [], 'Write each time as HH:MM, like 09:00.'],
    ['no day', { schedule: { kind: 'at', times: ['09:00'], days: [] } }, [], 'Pick at least one day.'],
    ['a new conversation with nowhere to have it', { fresh: true }, [], 'A new conversation each run needs a workspace for the runs to go to.'],
  ])('names %s', (_, over, others, problem) => {
    expect(draftProblems(draft(over), others)).toContain(problem);
  });

  it('lets a loop keep its own name when it is edited, since only the other loops count', () => {
    expect(draftProblems(draft({ name: 'Review' }), [])).toEqual([]);
  });
});

describe('a copy of a loop', () => {
  it('takes a name no loop has', () => {
    expect(copyName('Review', ['Review'])).toBe('Review copy');
    expect(copyName('Review', ['Review', 'review copy', 'Review copy 2'])).toBe('Review copy 3');
    expect(copyName('x'.repeat(60), []).length).toBeLessThanOrEqual(60);
  });
});

describe('a loop turned off', () => {
  it('is written with enabled false, and read back the same', () => {
    const draft = { ...emptyDraft(), name: 'Off', steps: [{ prompt: 'a', gate: false }], enabled: false };
    const entry = entryFromDraft(draft);
    expect(entry).toEqual({ name: 'Off', steps: ['a'], enabled: false });
    expect(draftFromLoop(parseLoops([entry])[0]).enabled).toBe(false);
    expect(entryFromDraft({ ...draft, enabled: true })).not.toHaveProperty('enabled');
  });
});
