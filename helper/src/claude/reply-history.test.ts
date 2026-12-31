import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReplyHistory } from './reply-history';

let dir: string;
let file: string;
const log = vi.fn();
const line = (sessionId: string, display: string) => `${JSON.stringify({ display, pastedContents: {}, timestamp: 1, project: '/Users/me/app', sessionId })}\n`;
const routine = (times: number, from = 0) =>
  Array.from({ length: times }, (_, i) => line(`s${from + i}`, 'draft it') + line(`s${from + i}`, 'post it')).join('');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cw-replies-'));
  file = join(dir, 'history.jsonl');
  log.mockClear();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('ReplyHistory', () => {
  it('learns from the file, and from what is added to it later', () => {
    writeFileSync(file, routine(4) + line('now', 'draft it'));
    const history = new ReplyHistory(file, log);
    expect(history.after('now')).toEqual([]);
    appendFileSync(file, routine(1, 4));
    expect(history.after('now')).toEqual(['post it']);
  });

  it('asks for what claude said since the newest prompt, and suggests a habit it names', () => {
    const at = Date.parse('2026-01-01T10:00:00Z');
    writeFileSync(
      file,
      Array.from({ length: 30 }, (_, i) => line(`s${i}`, 'post it')).join('') + line('now', 'have a look').replace('"timestamp":1', `"timestamp":${at}`),
    );
    const said = vi.fn(() => 'Want me to post it?');
    const history = new ReplyHistory(file, log);
    expect(history.after('now', said)).toEqual(['post it']);
    expect(said).toHaveBeenCalledWith('2026-01-01T10:00:00.000Z');
    expect(history.after('now', () => null)).toEqual([]);
    expect(history.after('unknown', said)).toEqual([]);
  });

  it('gives the newest prompt with its time, and a way of putting things', () => {
    writeFileSync(file, Array.from({ length: 5 }, () => line('now', 'I merged it')).join(''));
    const history = new ReplyHistory(file, log);
    expect(history.newest('now')).toEqual({ key: 'i merged it', at: 1 });
    expect(history.newest('unknown')).toBeNull();
    expect(history.wording(/merged/)).toBe('I merged it');
    expect(history.wording(/conflict/)).toBeNull();
  });

  it('leaves a line that is still being written for the next look', () => {
    const last = line('now', 'draft it');
    writeFileSync(file, routine(5) + last.slice(0, 20));
    const history = new ReplyHistory(file, log);
    expect(history.after('now')).toEqual([]);
    appendFileSync(file, last.slice(20));
    expect(history.after('now')).toEqual(['post it']);
  });

  it('skips lines it cannot read', () => {
    writeFileSync(file, `not json\nnull\n{"display":7}\n${routine(5)}${line('now', 'draft it')}`);
    expect(new ReplyHistory(file, log).after('now')).toEqual(['post it']);
    expect(log).not.toHaveBeenCalled();
  });

  it('starts over when the file was cleared', () => {
    writeFileSync(file, routine(5) + line('now', 'draft it'));
    const history = new ReplyHistory(file, log);
    expect(history.after('now')).toEqual(['post it']);
    writeFileSync(file, line('now', 'draft it'));
    expect(history.after('now')).toEqual([]);
  });

  it('is quiet when there is no history, and says once that it cannot be read', () => {
    expect(new ReplyHistory(file, log).after('now')).toEqual([]);
    expect(log).not.toHaveBeenCalled();
    writeFileSync(file, '{"prompt":"new format"}\n');
    const history = new ReplyHistory(file, log);
    history.after('now');
    appendFileSync(file, '{"prompt":"again"}\n');
    history.after('now');
    expect(log).toHaveBeenCalledTimes(1);
  });
});
