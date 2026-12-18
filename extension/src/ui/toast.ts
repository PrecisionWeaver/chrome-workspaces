import { el } from './dom';

/** `ok` for something done, `bad` for something that failed, `info` for anything else worth saying. */
export type ToastKind = 'ok' | 'bad' | 'info';

export interface ToastOptions {
  kind?: ToastKind;
  /** How long it stays, in ms; a failure stays longer than a success by default. */
  ms?: number;
}

const MAX = 3;
/** How far, in px, a toast has to be dragged sideways before letting go sends it away. */
export const SWIPE_PX = 60;
const LEAVE_MS = 150;
export const TOAST_MS: Record<ToastKind, number> = { ok: 5000, info: 6000, bad: 10_000 };

/** The stack at the foot of the panel, made the first time a toast is shown. */
function stack(): HTMLElement {
  const found = document.getElementById('toasts');
  if (found) return found;
  const made = el('div');
  made.id = 'toasts';
  made.setAttribute('aria-live', 'polite');
  document.body.append(made);
  return made;
}

/**
 * Says something happened, at the foot of the panel, whichever view is open: a save, a copy, a commit, a workspace
 * that could not be made. It goes by itself, sooner for a success than a failure, and waits while the pointer is
 * on it. Dragging it sideways far enough swipes it away. The same text again restarts the one already shown instead of stacking a copy, and at most three show at once.
 * What something is now (the helper not running, a list that could not be read) stays beside it, not here.
 */
export function toast(text: string, { kind = 'info', ms = TOAST_MS[kind] }: ToastOptions = {}): void {
  const host = stack();
  for (const old of host.querySelectorAll<HTMLElement>('.toast')) if (old.dataset.text === text) old.remove();
  const node = el('div', '', `toast ${kind}`);
  node.dataset.text = text;
  node.setAttribute('role', kind === 'bad' ? 'alert' : 'status');
  const close = el('button', '×', 'toast-close');
  close.type = 'button';
  close.setAttribute('aria-label', 'Dismiss');
  node.append(el('span', text, 'toast-text'), close);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const dismiss = () => {
    clearTimeout(timer);
    node.remove();
  };
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(dismiss, ms);
  };
  close.addEventListener('click', dismiss);
  node.addEventListener('mouseenter', () => clearTimeout(timer));
  node.addEventListener('mouseleave', arm);

  // A swipe: follows the pointer sideways, then leaves the way it was thrown if it went far enough, or springs back.
  let from: number | undefined;
  let dx = 0;
  node.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || (event.target as Element).closest('.toast-close')) return;
    from = event.clientX;
    dx = 0;
    clearTimeout(timer);
    node.setPointerCapture?.(event.pointerId);
    node.classList.add('dragging');
  });
  node.addEventListener('pointermove', (event) => {
    if (from === undefined) return;
    dx = event.clientX - from;
    node.style.transform = `translateX(${dx}px)`;
    node.style.opacity = String(Math.max(0.2, 1 - Math.abs(dx) / (SWIPE_PX * 3)));
  });
  const release = (event: PointerEvent) => {
    if (from === undefined) return;
    from = undefined;
    node.classList.remove('dragging');
    if (event.type === 'pointerup' && Math.abs(dx) >= SWIPE_PX) {
      node.style.transform = `translateX(${Math.sign(dx) * (node.offsetWidth + 24)}px)`;
      node.style.opacity = '0';
      timer = setTimeout(dismiss, LEAVE_MS);
      return;
    }
    node.style.transform = '';
    node.style.opacity = '';
    if (!node.matches(':hover')) arm();
  };
  node.addEventListener('pointerup', release);
  node.addEventListener('pointercancel', release);
  host.append(node);
  arm();
  // The oldest goes first when there are too many.
  const shown = host.querySelectorAll('.toast');
  for (let i = 0; i < shown.length - MAX; i++) shown[i].remove();
}
