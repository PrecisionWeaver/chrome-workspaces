import { describe, expect, it } from 'vitest';
import { handoffPrompt } from './handoff';

const ID = '11111111-2222-3333-4444-555555555555';

describe('handoffPrompt', () => {
  it('is null when the workspace had no conversation', () => {
    expect(handoffPrompt(null, '/Users/me/.claude/projects/app/x.jsonl', true)).toBeNull();
  });

  it('names the session, its transcript and both modes', () => {
    const prompt = handoffPrompt(ID, `/Users/me/.claude/projects/app/${ID}.jsonl`, false);
    expect(prompt).toContain(`Claude session ${ID}`);
    expect(prompt).toContain(`Its transcript is /Users/me/.claude/projects/app/${ID}.jsonl.`);
    expect(prompt).toContain('It ran with Code Mode on, and this one runs with Code Mode off');
  });

  it('describes a switch to Code Mode the other way round', () => {
    expect(handoffPrompt(ID, null, true)).toContain('It ran with Code Mode off, and this one runs with Code Mode on');
  });

  it('says where to look when the transcript was not found', () => {
    expect(handoffPrompt(ID, null, true)).toContain('under ~/.claude/projects');
  });
});
