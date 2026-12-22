import { describe, expect, it } from 'vitest';
import { ALERT_TONES, isCustomSound, isPlayableSound, pickSound, SYSTEM_SOUNDS, soundChoice, soundLabel } from './notification-sounds';

describe('notification sounds', () => {
  it('tells a sound to play from the two choices that play nothing of ours', () => {
    for (const value of ['Glass', 'Bamboo', 'custom:My chime.mp3']) expect(isPlayableSound(value)).toBe(true);
    for (const value of ['default', 'none', 'glass', '../Glass', '', undefined, 7]) expect(isPlayableSound(value)).toBe(false);
  });

  it('keeps the sounds of a stored choice that can be played, once each, and goes back to the default with none', () => {
    expect(soundChoice(['Glass', 'Kazoo', 'custom:a.WAV', 'Glass', 7])).toEqual(['Glass', 'custom:a.WAV']);
    expect(soundChoice('Choo Choo')).toEqual(['Choo Choo']);
    expect(soundChoice('none')).toBe('none');
    for (const value of ['default', 'Kazoo', '', null, undefined, 7, [], ['none']]) expect(soundChoice(value)).toBe('default');
  });

  it('picks any sound of a list but the last one played, and leaves the other choices as they are', () => {
    const list = ['Glass', 'Bamboo', 'Ping'] as const;
    const picked = (last: 'Glass' | 'Ping' | null) => new Set([0, 0.4, 0.99].map((at) => pickSound(list, last, () => at)));
    expect(picked(null)).toEqual(new Set(list));
    expect(picked('Glass')).toEqual(new Set(['Bamboo', 'Ping']));
    expect(pickSound(['Glass'], 'Glass')).toBe('Glass');
    expect(pickSound('default', null)).toBe('default');
    expect(pickSound('none', 'Glass')).toBe('none');
  });

  it('takes a custom sound only as a visible sound file, never a path', () => {
    for (const name of ['../a.mp3', 'a/b.mp3', 'a\\b.mp3', '.a.mp3', 'a\n.mp3', 'a.sh', 'mp3', '', `${'a'.repeat(120)}.mp3`])
      expect(isCustomSound(`custom:${name}`)).toBe(false);
  });

  it('gives each sound a name of its own', () => {
    const names = [...SYSTEM_SOUNDS, ...ALERT_TONES];
    expect(new Set(names).size).toBe(names.length);
    expect(soundLabel('custom:My chime.v2.mp3')).toBe('My chime.v2');
    expect(soundLabel('Tri-Tone')).toBe('Tri-Tone');
  });
});
