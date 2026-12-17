import { describe, expect, it } from 'vitest';
import { matchMessages, snippetAround } from './conversation-search';
import type { Spoken } from './timeline';

describe('snippetAround', () => {
  it('returns short text whole, on one line, with where the match sits', () => {
    expect(snippetAround('Fix the\n  PROJ-123 bug', 'proj-123')).toEqual({ text: 'Fix the PROJ-123 bug', start: 8, end: 16 });
  });

  it('cuts long text around the match, with an ellipsis at each cut end', () => {
    const text = `${'a'.repeat(300)} acme/app ${'b'.repeat(300)}`;
    const snippet = snippetAround(text, 'ACME/APP', 60);
    expect(snippet.text.startsWith('…')).toBe(true);
    expect(snippet.text.endsWith('…')).toBe(true);
    expect(snippet.text.length).toBeLessThanOrEqual(62);
    expect(snippet.text.slice(snippet.start, snippet.end)).toBe('acme/app');
  });

  it('does not cut the front when the match is near the start, nor the end when near the end', () => {
    const early = snippetAround(`acme/app ${'b'.repeat(300)}`, 'acme', 60);
    expect(early.text.startsWith('acme')).toBe(true);
    expect(early.start).toBe(0);
    const late = snippetAround(`${'a'.repeat(300)} acme/app`, 'app', 60);
    expect(late.text.endsWith('acme/app')).toBe(true);
    expect(late.text.slice(late.start, late.end)).toBe('app');
  });

  it('keeps at most a couple of dozen characters before the match, so a narrow row still shows it', () => {
    const snippet = snippetAround(`${'a'.repeat(300)} acme/app ${'b'.repeat(300)}`, 'acme/app', 200);
    expect(snippet.start).toBeLessThanOrEqual(25);
    expect(snippet.text.slice(snippet.start, snippet.end)).toBe('acme/app');
  });

  it('starts at the front when the text does not contain the query', () => {
    expect(snippetAround('nothing here', 'zzz')).toEqual({ text: 'nothing here', start: 0, end: 0 });
  });
});

describe('matchMessages', () => {
  const messages: Spoken[] = [
    { at: '2026-10-01T10:00:00Z', who: 'you', text: 'Look at PROJ-123' },
    { at: '2026-10-01T10:01:00Z', who: 'claude', text: 'proj-123 is about the login page' },
    { at: '2026-10-01T10:02:00Z', who: 'you', text: 'Something else' },
    { at: '2026-10-01T10:03:00Z', who: 'claude', text: 'Back to Proj-123: done.' },
  ];

  it('finds a case-insensitive substring, newest first', () => {
    expect(matchMessages(messages, 'PROJ-123', 10).map((m) => m.at)).toEqual(['2026-10-01T10:03:00Z', '2026-10-01T10:01:00Z', '2026-10-01T10:00:00Z']);
  });

  it('stops at the limit, keeping the newest', () => {
    expect(matchMessages(messages, 'proj', 2).map((m) => m.text)).toEqual(['Back to Proj-123: done.', 'proj-123 is about the login page']);
  });

  it('finds nothing for an empty query or no match', () => {
    expect(matchMessages(messages, '  ', 10)).toEqual([]);
    expect(matchMessages(messages, 'zzz', 10)).toEqual([]);
  });
});
