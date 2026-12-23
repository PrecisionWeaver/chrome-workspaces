import { loadPrefs, onPrefsChange, savePrefs } from '../app/prefs';

export interface NotificationsToggle {
  readonly on: boolean;
  toggle(): void;
}

/** The bell in the list header: whether there are notifications at all, struck through while there are none, in step with Settings and other windows. */
export function createNotificationsToggle(button: HTMLButtonElement): NotificationsToggle {
  let on = true;
  const follow = (prefs: { notificationsOn: boolean }): void => {
    on = prefs.notificationsOn;
    button.setAttribute('aria-checked', String(on));
    button.title = on ? 'Notifications are on. Click to turn them off' : 'Notifications are off. Click to turn them on';
    button.querySelector('use')?.setAttribute('href', on ? '#i-bell' : '#i-bell-off');
  };
  const toggle = (): void => void savePrefs({ notificationsOn: !on });
  void loadPrefs().then(follow);
  onPrefsChange(follow);
  button.addEventListener('click', toggle);
  return {
    get on() {
      return on;
    },
    toggle,
  };
}
