import { isTextField } from './focus';
import { slide } from './motion';

export const SECTIONS = ['activity', 'git', 'files', 'reviews'] as const;
type Section = (typeof SECTIONS)[number];

/** The saved order, with any section it leaves out (or that came later) after the rest in the page's own order. */
export function sectionOrder(saved: unknown): Section[] {
  const known = Array.isArray(saved) ? saved.filter((name, at): name is Section => SECTIONS.includes(name) && saved.indexOf(name) === at) : [];
  return [...known, ...SECTIONS.filter((name) => !known.includes(name))];
}

/**
 * Lets the Activity, Source control, Files and Review requests sections be put in another order by dragging a header
 * onto another section: it is dropped before or after it by which half it is over. `Alt+↑` and `Alt+↓` with focus in a
 * section, outside a text box, move it one place, for the keyboard. The order is kept in `chrome.storage.local`.
 */
export function makeSectionsReorderable(): void {
  const node = (name: Section) => document.getElementById(name) as HTMLElement;
  const header = (name: Section) => node(name).querySelector<HTMLElement>('.section-header') as HTMLElement;
  let order: Section[] = [...SECTIONS];
  let dragged: Section | null = null;

  const place = (next: Section[], animate: boolean): void => {
    order = next;
    const redraw = () => {
      // After whatever comes before the first section (the list and New workspace), in the new order.
      const anchor = SECTIONS.map(node).find((section) => section.parentElement)?.parentElement as HTMLElement;
      for (const name of order) anchor.append(node(name));
    };
    if (animate) slide(node(order[0] as Section).parentElement as HTMLElement, redraw, { fresh: false });
    else redraw();
  };
  const move = (name: Section, to: number): void => {
    const next = order.filter((other) => other !== name);
    next.splice(Math.max(0, Math.min(to, next.length)), 0, name);
    if (next.join() === order.join()) return;
    place(next, true);
    void chrome.storage.local.set({ sectionOrder: next });
  };

  void chrome.storage.local.get('sectionOrder').then(({ sectionOrder: saved }) => place(sectionOrder(saved), false));

  for (const name of SECTIONS) {
    const section = node(name);
    const head = header(name);
    section.dataset.flip = `section:${name}`;
    head.title = 'Drag to move this section; Alt+↑ or Alt+↓ moves it from the keyboard';
    const clear = () => section.classList.remove('drop-before', 'drop-after');

    // By the header only, and not from one of its buttons, so a filter box's text can still be selected.
    head.addEventListener('pointerdown', (event) => {
      section.draggable = !(event.target as Element).closest('button, input, a, select, textarea');
    });
    head.addEventListener('pointerup', () => (section.draggable = false));
    section.addEventListener('keydown', (event) => {
      if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || isTextField(event.target)) return;
      event.preventDefault();
      move(name, order.indexOf(name) + (event.key === 'ArrowUp' ? -1 : 1));
      (event.target as HTMLElement).focus();
    });
    section.addEventListener('dragstart', (event) => {
      if (!section.draggable) return;
      dragged = name;
      section.classList.add('dragging');
      event.dataTransfer?.setData('text/plain', name);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    });
    section.addEventListener('dragover', (event) => {
      if (!dragged || dragged === name) return;
      event.preventDefault();
      const { top, height } = section.getBoundingClientRect();
      const after = event.clientY > top + height / 2;
      section.classList.toggle('drop-before', !after);
      section.classList.toggle('drop-after', after);
    });
    section.addEventListener('dragleave', (event) => {
      if (!section.contains(event.relatedTarget as Node | null)) clear();
    });
    section.addEventListener('drop', (event) => {
      event.preventDefault();
      const moving = dragged;
      const after = section.classList.contains('drop-after');
      clear();
      dragged = null;
      if (!moving || moving === name) return;
      const rest = order.filter((other) => other !== moving);
      move(moving, rest.indexOf(name) + (after ? 1 : 0));
    });
    // Fires after a drop, or alone when the drag is cancelled.
    section.addEventListener('dragend', () => {
      dragged = null;
      section.draggable = false;
      section.classList.remove('dragging');
      clear();
    });
  }
}
