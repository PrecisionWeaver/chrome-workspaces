import { describe, expect, it } from 'vitest';
import type { Prompt, SlashCommand } from '../protocol/workspace';
import { describeStep, rankChoices, stepChoices } from './step-picker';

const prompts: Prompt[] = [
  { section: 'Reviews', text: '/code-review PR-URL\nvalidate every finding' },
  { section: 'Follow-ups', text: 'yes, continue' },
];
const commands: SlashCommand[] = [
  { name: 'acme-kit:ship', kind: 'command', description: 'Ship it.', argumentHint: '<PROJ-123>' },
  { name: 'triage', kind: 'skill', description: '', argumentHint: '' },
];

describe('stepChoices', () => {
  it('lists prompts by their first line and section, then commands by name and description', () => {
    expect(stepChoices(prompts, commands)).toEqual([
      { kind: 'prompt', label: '/code-review PR-URL', hint: 'Reviews', text: '/code-review PR-URL\nvalidate every finding' },
      { kind: 'prompt', label: 'yes, continue', hint: 'Follow-ups', text: 'yes, continue' },
      { kind: 'command', label: '/acme-kit:ship', hint: 'Ship it.', text: '/acme-kit:ship' },
      { kind: 'command', label: '/triage', hint: 'Skill', text: '/triage' },
    ]);
  });

  it('cuts a long first line', () => {
    const [choice] = stepChoices([{ section: 's', text: `${'x'.repeat(100)}\nmore` }], []);
    expect(choice!.label).toHaveLength(72);
    expect(choice!.label.endsWith('…')).toBe(true);
  });
});

describe('rankChoices', () => {
  const choices = stepChoices(prompts, commands);

  it('gives everything in order with no query, and fuzzy matches on label and hint otherwise', () => {
    expect(rankChoices('', choices)).toEqual(choices);
    expect(rankChoices('ship', choices).map((c) => c.label)).toEqual(['/acme-kit:ship']);
    expect(rankChoices('follow', choices).map((c) => c.label)).toEqual(['yes, continue']);
    expect(rankChoices('zzz', choices)).toEqual([]);
  });

  it('caps the list at thirty', () => {
    const many = stepChoices(
      Array.from({ length: 40 }, (_, i) => ({ section: 's', text: `prompt ${i}` })),
      [],
    );
    expect(rankChoices('', many)).toHaveLength(30);
  });
});

describe('describeStep', () => {
  const choices = stepChoices(prompts, commands);

  it('recognises a prompt by its whole text and a command by its name, arguments or not', () => {
    expect(describeStep('yes, continue', choices)).toEqual({ label: 'yes, continue', hint: 'Follow-ups', custom: false });
    expect(describeStep('  /acme-kit:ship PROJ-123  ', choices)).toEqual({ label: '/acme-kit:ship', hint: 'Ship it.', custom: false });
    expect(describeStep('/triage', choices)).toEqual({ label: '/triage', hint: 'Skill', custom: false });
  });

  it('calls anything else custom, labelled by its first line', () => {
    expect(describeStep('post it\nplease', choices)).toEqual({ label: 'post it', hint: 'Custom', custom: true });
    expect(describeStep('/code-review PR-URL', choices)).toEqual({ label: '/code-review PR-URL', hint: 'Custom', custom: true });
    expect(describeStep('/unknown-command', choices)).toEqual({ label: '/unknown-command', hint: 'Custom', custom: true });
    expect(describeStep('   ', choices)).toEqual({ label: 'Empty step', hint: 'Custom', custom: true });
  });
});
