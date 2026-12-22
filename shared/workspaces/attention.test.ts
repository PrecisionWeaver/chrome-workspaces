import { describe, expect, it } from 'vitest';
import { attentionCounts, attentionEvents, describeWaiting, shownStatus, shownStatuses, statusLabel } from './attention';

describe('attentionCounts', () => {
  it('counts only the workspaces asked about, those that need you apart from those that finished', () => {
    const statuses = { a: 'needs_input', b: 'working', c: 'needs_input', d: 'needs_input', gone: 'needs_input' } as const;
    const waiting = { c: { type: 'idle_prompt', message: '' }, d: { type: 'loop_gate', message: '' } };
    expect(attentionCounts(statuses, waiting, ['a', 'b', 'c', 'd'])).toEqual({ needs_input: 2, finished: 1 });
    expect(attentionCounts({}, {}, ['a'])).toEqual({ needs_input: 0, finished: 0 });
  });
});

describe('attentionEvents', () => {
  it('reports a workspace that started waiting, and one that finished working', () => {
    const events = attentionEvents({ a: 'working', b: 'working', c: 'idle' }, { a: 'needs_input', b: 'idle', c: 'idle' });
    expect(events).toEqual([
      { id: 'a', kind: 'needs_input' },
      { id: 'b', kind: 'finished' },
    ]);
  });

  it('is silent for a workspace already waiting, a first sighting, and changes that need no attention', () => {
    expect(attentionEvents({ a: 'needs_input' }, { a: 'needs_input' })).toEqual([]);
    expect(attentionEvents({}, { a: 'needs_input' })).toEqual([]);
    expect(attentionEvents({ a: 'idle' }, { a: 'working' })).toEqual([]);
    expect(attentionEvents({ a: 'needs_input' }, { a: 'idle' })).toEqual([]);
    expect(attentionEvents({ a: null }, { a: 'idle' })).toEqual([]);
  });
});

describe('describeWaiting', () => {
  it("tells a permission prompt from a question, in claude's words when it gave any", () => {
    expect(describeWaiting('acme/app', { type: 'permission_prompt', message: 'Claude needs your permission to use Bash' })).toEqual({
      kind: 'permission',
      title: 'acme/app needs your permission',
      message: 'Claude needs your permission to use Bash',
    });
    expect(describeWaiting('acme/app', { type: 'idle_prompt', message: 'Claude is waiting for your input' })).toEqual({
      kind: 'question',
      title: 'acme/app needs your input',
      message: 'Claude is waiting for your input',
    });
    expect(describeWaiting('acme/app', { type: 'elicitation_dialog', message: '' })).toEqual({
      kind: 'question',
      title: 'acme/app needs your input',
      message: 'Claude is waiting for you.',
    });
    expect(describeWaiting('acme/app', undefined)).toEqual({ kind: 'question', title: 'acme/app needs your input', message: 'Claude is waiting for you.' });
  });
});

describe('statusLabel', () => {
  it('names a status in a word or two, telling a permission prompt from other waits', () => {
    expect(statusLabel('working', undefined)).toBe('working');
    expect(statusLabel('idle', undefined)).toBe('idle');
    expect(statusLabel('needs_input', undefined)).toBe('needs input');
    expect(statusLabel('needs_input', { type: 'idle_prompt', message: '' })).toBe('finished');
    expect(statusLabel('needs_input', { type: 'permission_prompt', message: '' })).toBe('needs permission');
    expect(statusLabel(null, undefined)).toBe('');
  });
});

describe('shownStatus', () => {
  const nudge = { type: 'idle_prompt', message: 'Claude is waiting for your input' };
  it("shows claude's idle nudge as finished, and every real wait as one", () => {
    expect(shownStatus('needs_input', nudge)).toBe('finished');
    expect(shownStatus('needs_input', { type: 'permission_prompt', message: '' })).toBe('needs_input');
    expect(shownStatus('needs_input', undefined)).toBe('needs_input');
    expect(shownStatus('working', nudge)).toBe('working');
    expect(shownStatus(undefined, undefined)).toBeNull();
    expect(shownStatuses({ a: 'needs_input', b: 'needs_input', c: 'idle' }, { a: nudge })).toEqual({ a: 'finished', b: 'needs_input', c: 'idle' });
  });
});
