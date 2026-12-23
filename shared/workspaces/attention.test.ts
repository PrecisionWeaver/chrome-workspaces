import { describe, expect, it } from 'vitest';
import { attentionCounts, attentionEvents, describeWaiting, shownStatus, shownStatuses, statusLabel } from './attention';

describe('attentionCounts', () => {
  it('counts only the workspaces asked about, those that need you apart from those that finished', () => {
    const statuses = { a: 'needs_input', b: 'working', c: 'needs_input', d: 'needs_input', gone: 'needs_input' } as const;
    const waiting = { c: { type: 'idle_prompt', message: '' }, d: { type: 'loop_gate', message: '' } };
    expect(attentionCounts(statuses, waiting, ['a', 'b', 'c', 'd'])).toEqual({ needs_input: 2, finished: 1 });
    expect(attentionCounts({}, {}, ['a'])).toEqual({ needs_input: 0, finished: 0 });
    // A turn that just ended counts before the nudge comes; an idle workspace that has taken no turn never does.
    expect(attentionCounts({ a: 'idle', b: 'idle' }, { a: { type: 'turn_over', message: '' } }, ['a', 'b'])).toEqual({ needs_input: 0, finished: 1 });
  });
});

describe('attentionEvents', () => {
  it('reports a workspace that started waiting, and one that finished working', () => {
    const events = attentionEvents({ a: 'working', b: 'working', c: 'idle' }, { a: 'needs_input', b: 'idle', c: 'idle' });
    expect(events).toEqual([
      { id: 'a', kind: 'question' },
      { id: 'b', kind: 'finished' },
    ]);
  });

  it('tells a question, a permission and a loop gate apart, and claude’s nudge from a turn whose end was not seen', () => {
    const next = { a: 'needs_input', b: 'needs_input', c: 'needs_input', d: 'needs_input', e: 'needs_input' } as const;
    const nudge = { type: 'idle_prompt', message: '' };
    const waiting = {
      a: { type: 'elicitation_dialog', message: '' },
      b: { type: 'permission_prompt', message: '' },
      c: { type: 'loop_gate', message: '' },
      d: nudge,
      e: nudge,
    };
    expect(attentionEvents({ a: 'working', b: 'working', c: 'idle', d: 'idle', e: 'working' }, next, waiting).map(({ kind }) => kind)).toEqual([
      'question',
      'permission',
      'gate',
      'reminder',
      'finished',
    ]);
  });

  it('tells of an error once, even one that came straight after another wait', () => {
    const waiting = { a: { type: 'api_error', message: 'API Error' } };
    const error = [{ id: 'a', kind: 'error' }];
    expect(attentionEvents({ a: 'working' }, { a: 'needs_input' }, waiting)).toEqual(error);
    expect(attentionEvents({ a: 'needs_input' }, { a: 'needs_input' }, waiting, { a: { type: 'idle_prompt', message: '' } })).toEqual(error);
    expect(attentionEvents({ a: 'needs_input' }, { a: 'needs_input' }, waiting, waiting)).toEqual([]);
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
    expect(describeWaiting('acme/app', { type: 'api_error', message: '' })).toEqual({
      kind: 'error',
      title: 'acme/app stopped on an error',
      message: 'Claude could not finish its turn.',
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
    expect(statusLabel('idle', { type: 'turn_over', message: '' })).toBe('finished');
    expect(statusLabel('needs_input', { type: 'permission_prompt', message: '' })).toBe('needs permission');
    expect(statusLabel('needs_input', { type: 'api_error', message: '' })).toBe('stopped on an error');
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
  });

  it('shows a turn that is over as finished from the moment it ends, and an idle workspace that has taken none as idle', () => {
    const over = { type: 'turn_over', message: '' };
    expect(shownStatus('idle', over)).toBe('finished');
    expect(shownStatus('idle', undefined)).toBe('idle');
    expect(shownStatus('working', over)).toBe('working');
    expect(shownStatus('needs_input', over)).toBe('needs_input');
    expect(shownStatus(undefined, undefined)).toBeNull();
    expect(shownStatuses({ a: 'needs_input', b: 'needs_input', c: 'idle' }, { a: nudge })).toEqual({ a: 'finished', b: 'needs_input', c: 'idle' });
  });
});
