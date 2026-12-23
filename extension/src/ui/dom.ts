export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Whether a key event is ⌘ or Ctrl plus `key` and nothing else. */
export function isShortcut(event: KeyboardEvent, key: string): boolean {
  return (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === key;
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

export const SVG_NS = 'http://www.w3.org/2000/svg';

/** An SVG element with its attributes set, and its class when there is one. */
export function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, className = ''): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  if (className) node.setAttribute('class', className);
  return node;
}

/** Splits a leading slash command off a prompt, so cards can set the command apart. */
export function promptCard(text: string): Node[] {
  const match = text.match(/^(\/[\w:-]+)\s*(.*)$/s);
  if (!match) return [el('span', text, 'prompt-text')];
  const nodes: Node[] = [el('code', match[1], 'prompt-command')];
  if (match[2]) nodes.push(el('span', match[2].replace(/^-\s*/, ''), 'prompt-text'));
  return nodes;
}

/** The disclosure chevron: down when open, turned right when closed. The same icon as the section headers. */
export function caret(open: boolean): SVGSVGElement {
  const svg = icon('chevron-down');
  svg.classList.add('caret');
  svg.classList.toggle('open', open);
  return svg;
}

/** An icon from the sprite in panel.html, sized and coloured by the surrounding button. */
export function icon(name: string): SVGSVGElement {
  const node = svg('svg', {}, 'icon');
  node.append(svg('use', { href: `#i-${name}` }));
  return node;
}

/** A file or folder's icon from `shared/lib/file-icon.ts`, tinted by its tone through `data-tone`. */
export function fileIconEl(fileIcon: { icon: string; tone: string }): SVGSVGElement {
  const svg = icon(fileIcon.icon);
  svg.classList.add('file-icon');
  svg.dataset.tone = fileIcon.tone;
  return svg;
}

/**
 * Text shown at once while `node` is hovered, where a native tooltip waits about a second. Needs `installHoverTips`.
 * `target` is a selector for a descendant to sit the tip against instead of `node` itself, such as the filled part of a bar.
 */
export function hoverTip(node: HTMLElement | SVGElement, text: string, target?: string): void {
  node.dataset.tip = text;
  if (target) node.dataset.tipTarget = target;
}

/**
 * Shows the tip of whatever `[data-tip]` element is under the pointer, above it. One listener serves every tip, so
 * a view that re-renders under the pointer leaves nothing to undo; the next move picks up the new element.
 */
export function installHoverTips(): void {
  let tip: HTMLElement | null = null;
  const hide = (): void => {
    tip?.remove();
    tip = null;
  };
  document.addEventListener('mouseover', (event) => {
    const anchor = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-tip]') : null;
    hide();
    if (!anchor?.dataset.tip) return;
    tip = el('div', anchor.dataset.tip, 'hover-tip');
    document.body.append(tip);
    const box = (anchor.dataset.tipTarget ? anchor.querySelector(anchor.dataset.tipTarget) : null)?.getBoundingClientRect() ?? anchor.getBoundingClientRect();
    const left = Math.max(4, Math.min(box.left + box.width / 2 - tip.offsetWidth / 2, window.innerWidth - tip.offsetWidth - 4));
    // Above the element, or below it when there is no room.
    const above = box.top - tip.offsetHeight - 6;
    tip.style.left = `${left}px`;
    tip.style.top = `${above >= 4 ? above : box.bottom + 6}px`;
  });
  document.addEventListener('mouseleave', hide);
  document.addEventListener('scroll', hide, true);
}

export interface Arming {
  /** Whether `key` is waiting for its second click, so a redrawn button can show its confirming label. */
  isArmed(key: string): boolean;
  /** Records a click on `key`: the first arms it, and this returns whether the click was the confirming one. */
  click(key: string): boolean;
  /** Disarms everything, e.g. when the view moves to another workspace. */
  clear(): void;
}

/**
 * Buttons that ask twice. The armed state is kept here by key rather than on the button, because every view
 * redraws its buttons on each refresh, and a first click must survive that for the second one to land.
 * `rerender` is called when a key disarms by itself after `ms`, so the button shows its plain label again.
 */
export function createArming(rerender: () => void, ms: number): Arming {
  const armed = new Set<string>();
  return {
    isArmed: (key) => armed.has(key),
    click(key) {
      if (armed.delete(key)) return true;
      armed.add(key);
      setTimeout(() => {
        if (armed.delete(key)) rerender();
      }, ms);
      return false;
    },
    clear: () => armed.clear(),
  };
}

/**
 * Makes `button` ask twice: the first click arms `key` and shows the confirming look, the second runs `run`. `paint(armed)`
 * draws the button's label (and icon) for either state, and is called once now, from the arming already kept for `key`, so a
 * redrawn button comes back armed. The button carries the class `armed` while waiting and a `data-focus` of `key`, which
 * `keepFocus` uses to hand it keyboard focus back after a redraw. The click does not reach the row or card it sits in.
 */
export function confirmButton(arming: Arming, key: string, button: HTMLButtonElement, paint: (armed: boolean) => void, run: () => void): HTMLButtonElement {
  const draw = (armed: boolean): void => {
    button.classList.toggle('armed', armed);
    paint(armed);
  };
  button.type = 'button';
  button.dataset.focus = key;
  draw(arming.isArmed(key));
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    if (arming.click(key)) run();
    else draw(true);
  });
  return button;
}

/**
 * Wires a page's Back button to `close`, and Escape too while `isOpen` says the page is showing.
 * A page that leaves Escape to its terminal passes no `isOpen`.
 */
export function wireBack(buttonId: string, close: () => void, isOpen?: () => boolean): void {
  $<HTMLButtonElement>(buttonId).addEventListener('click', close);
  if (!isOpen) return;
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isOpen()) close();
  });
}
