import { afterEach, describe, expect, it, vi } from 'vitest';
import { playSystemSound } from './sound';

afterEach(() => vi.restoreAllMocks());

describe('playSystemSound', () => {
  it('plays the file macOS keeps the sound in', () => {
    const run = vi.fn();
    playSystemSound('Glass', run);
    expect(run).toHaveBeenCalledWith('/usr/bin/afplay', ['/System/Library/Sounds/Glass.aiff'], expect.any(Function));
  });

  it('logs a sound that could not be played, and nothing for one that was', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    playSystemSound('Ping', (_command, _args, done) => done(null));
    expect(log).not.toHaveBeenCalled();
    playSystemSound('Ping', (_command, _args, done) => done(new Error('no such file')));
    expect(log).toHaveBeenCalledWith('could not play Ping: no such file');
  });
});
