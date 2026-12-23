import { loadPrefs, onPrefsChange, savePrefs } from '../app/prefs';

export interface Mute {
  readonly muted: boolean;
  toggle(): void;
}

/** Whether every notification is silent, in step with Settings and other windows. `button` shows only while it is, and ends it. */
export function createMute(button: HTMLButtonElement): Mute {
  let muted = false;
  const follow = (prefs: { muted: boolean }): void => {
    muted = prefs.muted;
    button.hidden = !muted;
  };
  const toggle = (): void => void savePrefs({ muted: !muted });
  void loadPrefs().then(follow);
  onPrefsChange(follow);
  button.addEventListener('click', toggle);
  return {
    get muted() {
      return muted;
    },
    toggle,
  };
}
