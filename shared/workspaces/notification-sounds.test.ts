import { describe, expect, it } from 'vitest';
import { ALERT_TONES, isCustomSound, isNotificationSound, isPlayableSound, SYSTEM_SOUNDS, soundLabel } from './notification-sounds';

describe('notification sounds', () => {
  it('tells a sound to play from the two choices that play nothing of ours', () => {
    for (const value of ['Glass', 'Bamboo', 'custom:My chime.mp3']) expect(isPlayableSound(value)).toBe(true);
    for (const value of ['default', 'none', 'glass', '../Glass', '', undefined, 7]) expect(isPlayableSound(value)).toBe(false);
  });

  it('accepts every choice Settings offers and nothing else', () => {
    for (const value of ['default', 'none', 'Glass', 'Choo Choo', 'custom:a.WAV']) expect(isNotificationSound(value)).toBe(true);
    for (const value of ['Kazoo', '', null, undefined, 7]) expect(isNotificationSound(value)).toBe(false);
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
