import { describe, expect, it } from 'vitest';
import { isOffered, ReplyCounts, repliesMode, replyKey, shownSuggestions } from './quick-replies';

/** Says `prompts` in turn, in a session of their own each time. */
function said(counts: ReplyCounts, times: number, ...prompts: string[]): void {
  for (let i = 0; i < times; i++) for (const prompt of prompts) counts.add(`${prompts.join()}-${i}`, prompt);
}
function nextAfter(counts: ReplyCounts, prompt: string): string[] {
  counts.add('now', prompt);
  return counts.after('now');
}

describe('replyKey', () => {
  it('takes spellings of one reply as one', () => {
    for (const text of ['yes', ' Yes ', 'yes!', 'yes pls', 'yes, please.']) expect(replyKey(text)).toBe('yes');
    expect(replyKey('keep   going')).toBe('keep going');
    expect(replyKey('please')).toBe('please');
    expect(replyKey('/Review PROJ-123 please')).toBe('/review');
  });
});

describe('ReplyCounts', () => {
  it('suggests what usually follows, most frequent first, in its commonest spelling', () => {
    const counts = new ReplyCounts();
    said(counts, 6, 'draft it', 'post it');
    said(counts, 2, 'draft it', 'Post it pls');
    said(counts, 5, 'draft it', 'try again');
    expect(nextAfter(counts, 'Draft it!')).toEqual(['post it', 'try again']);
  });

  it('suggests nothing seen under five times, or under 10% of the time', () => {
    const counts = new ReplyCounts();
    said(counts, 4, 'draft it', 'post it');
    expect(nextAfter(counts, 'draft it')).toEqual([]);
    said(counts, 5, 'yes', 'merged');
    for (let i = 0; i < 50; i++) said(counts, 1, 'yes', `something else ${i}`);
    expect(nextAfter(counts, 'yes')).toEqual([]);
  });

  it('keeps sessions apart when their prompts are interleaved', () => {
    const counts = new ReplyCounts();
    for (let i = 0; i < 6; i++) {
      counts.add(`a${i}`, 'draft it');
      counts.add(`b${i}`, 'hello');
      counts.add(`a${i}`, 'post it');
    }
    expect(nextAfter(counts, 'draft it')).toEqual(['post it']);
    expect(nextAfter(counts, 'hello')).toEqual([]);
    expect(counts.after('never seen')).toEqual([]);
  });

  it('never suggests what ends or discards something, a paste, several lines or a long text', () => {
    const counts = new ReplyCounts();
    for (const next of ['/clear', 'exit', 'post itpost it', 'post it post it', '[Pasted text #1 +4 lines]', 'one\ntwo', 'x'.repeat(61)])
      said(counts, 9, 'merged', next);
    expect(nextAfter(counts, 'merged')).toEqual([]);
  });

  it('counts a command with arguments as the one before, but suggests it bare only', () => {
    const counts = new ReplyCounts();
    said(counts, 6, '/implement PROJ-123', '/test');
    said(counts, 6, '/plan', '/implement PROJ-123');
    expect(nextAfter(counts, '/implement')).toEqual(['/test']);
    expect(nextAfter(counts, '/plan')).toEqual([]);
  });
});

describe('what claude just said', () => {
  /** "post it" said 30 times among 1000 prompts, with nothing that it regularly follows. */
  function habit(): ReplyCounts {
    const counts = new ReplyCounts();
    for (let i = 0; i < 30; i++) said(counts, 1, `first ${i}`, 'post it');
    for (let i = 0; i < 940; i++) counts.add(`other ${i}`, `prompt ${i}`);
    return counts;
  }
  const closing = (counts: ReplyCounts, text: string, last = 'have a look') => {
    counts.add('now', last);
    return counts.after('now', text);
  };

  it('suggests a habit whose word is in its last paragraph', () => {
    expect(closing(habit(), 'The review is drafted.\n\nWant me to post it?')).toEqual(['post it']);
    expect(closing(habit(), 'Say the word and I will Post this.')).toEqual(['post it']);
  });

  it('goes by whole words, and by the last paragraph alone', () => {
    expect(closing(habit(), 'The postage is paid.')).toEqual([]);
    expect(closing(habit(), 'I could post it.\n\nFirst, which of the two is right?')).toEqual([]);
    expect(closing(habit(), '')).toEqual([]);
  });

  it('does not suggest what was only just said', () => {
    expect(closing(habit(), 'Could not post it.', 'post it')).toEqual([]);
  });

  it('leaves out a reply that is no habit, or that has no word of its own to look for', () => {
    const counts = habit();
    said(counts, 9, 'some prompt', 'push it');
    said(counts, 30, 'another prompt', 'do it');
    expect(closing(counts, 'Shall I do it, and push it?')).toEqual([]);
  });

  it('puts what usually follows first, and names a reply once', () => {
    const counts = habit();
    said(counts, 6, 'draft it', 'try again');
    said(counts, 5, 'draft it', 'post it');
    counts.add('now', 'draft it');
    expect(counts.after('now', 'Want me to post it?')).toEqual(['try again', 'post it']);
  });
});

describe('wording', () => {
  it('is the commonest way of putting it, once it is one said often', () => {
    const counts = new ReplyCounts();
    said(counts, 4, 'hello', 'merged');
    expect(counts.wording(/^(i )?merged( it)?$/)).toBeNull();
    said(counts, 7, 'hello', 'I merged it');
    said(counts, 2, 'hello', 'merged');
    expect(counts.wording(/^(i )?merged( it)?$/)).toBe('I merged it');
  });
});

describe('isOffered', () => {
  it('takes any phrase, and a command that the directory, a plugin or claude itself has', () => {
    expect(isOffered('post it', [])).toBe(true);
    expect(isOffered('/test', ['test'])).toBe(true);
    expect(isOffered('/test', ['tools:test'])).toBe(true);
    expect(isOffered('/code-review', [])).toBe(true);
    expect(isOffered('/test', ['latest'])).toBe(false);
    expect(isOffered('/model', [])).toBe(false);
  });
});

describe('shownSuggestions', () => {
  it('leaves out what is pinned, and shows three at most in what is left of six', () => {
    expect(shownSuggestions(['yes'], ['Yes', 'a', 'b', 'c', 'd'])).toEqual(['a', 'b', 'c']);
    expect(shownSuggestions(['1', '2', '3', '4', '5'], ['a', 'b'])).toEqual(['a']);
    expect(shownSuggestions(['1', '2', '3', '4', '5', '6'], ['a'])).toEqual([]);
  });
});

describe('repliesMode', () => {
  it('is ready when a message is what claude waits for', () => {
    expect(repliesMode('idle', null)).toBe('ready');
    for (const type of ['idle_prompt', 'loop_gate', 'loop_paused']) expect(repliesMode('needs_input', { type, message: '' })).toBe('ready');
  });

  it('tells working, an error, and no claude apart', () => {
    expect(repliesMode('working', null)).toBe('working');
    expect(repliesMode('needs_input', { type: 'api_error', message: '' })).toBe('error');
    expect(repliesMode(null, null)).toBe('off');
    expect(repliesMode(undefined, undefined)).toBe('off');
  });

  it('is blocked by a permission prompt, and by any wait it does not know', () => {
    expect(repliesMode('needs_input', { type: 'permission_prompt', message: '' })).toBe('blocked');
    expect(repliesMode('needs_input', { type: 'something_new', message: '' })).toBe('blocked');
    expect(repliesMode('needs_input', undefined)).toBe('blocked');
  });
});
