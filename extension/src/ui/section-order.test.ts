// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installChrome } from '../../testing/chrome-mock';
import { flush } from '../../testing/flush';
import { makeSectionsReorderable, sectionOrder } from './section-order';

let fake: ReturnType<typeof installChrome>;

beforeEach(() => {
  fake = installChrome();
  document.body.innerHTML = `
    <nav id="list">
      <ul id="workspaces"></ul>
      <button id="new"></button>
      ${['activity', 'git', 'files', 'reviews']
        .map(
          (id) =>
            `<section id="${id}" class="section"><div class="section-header"><button class="${id}-toggle"></button><span>${id}</span></div><input /></section>`,
        )
        .join('')}
    </nav>`;
  // Each section is 100px tall, one under the other, so the half a drag is over can be told.
  for (const [at, section] of [...document.querySelectorAll<HTMLElement>('.section')].entries()) {
    section.getBoundingClientRect = () => ({ top: at * 100, height: 100, left: 0 }) as DOMRect;
  }
});
afterEach(() => vi.unstubAllGlobals());

const order = () => [...document.querySelectorAll('#list > *')].map((node) => node.id);
const sectionsInOrder = () => order().filter((id) => !['workspaces', 'new'].includes(id));
const section = (id: string) => document.getElementById(id)!;
const header = (id: string) => section(id).querySelector('.section-header')!;

const drag = (type: string, target: Element, clientY = 0) => {
  const event = new Event(type, { bubbles: true, cancelable: true }) as Event & { clientY: number; dataTransfer: null };
  event.clientY = clientY;
  event.dataTransfer = null;
  target.dispatchEvent(event);
};
/** Picks `from` up by its header's title and drops it at `clientY` over `onto`. */
const dragOnto = (from: string, onto: string, clientY: number) => {
  header(from)
    .querySelector('span')!
    .dispatchEvent(new Event('pointerdown', { bubbles: true }));
  drag('dragstart', section(from));
  drag('dragover', section(onto), clientY);
  drag('drop', section(onto), clientY);
  drag('dragend', section(from));
};
const altKey = (id: string, key: string) =>
  section(id)
    .querySelector('button')!
    .dispatchEvent(new KeyboardEvent('keydown', { key, altKey: true, bubbles: true, cancelable: true }));

describe('sectionOrder', () => {
  it('keeps the saved order and puts the sections it leaves out after it, in the page order', () => {
    expect(sectionOrder(['reviews', 'git'])).toEqual(['reviews', 'git', 'activity', 'files']);
  });

  it('drops what it does not know, repeats, and anything that is not a list', () => {
    expect(sectionOrder(['files', 'chat', 'files', 3])).toEqual(['files', 'activity', 'git', 'reviews']);
    expect(sectionOrder('files')).toEqual(['activity', 'git', 'files', 'reviews']);
    expect(sectionOrder(undefined)).toEqual(['activity', 'git', 'files', 'reviews']);
  });
});

describe('restoring', () => {
  it('puts the sections in the saved order, after the list and New workspace', async () => {
    fake.storage.local.sectionOrder = ['reviews', 'files'];
    makeSectionsReorderable();
    await flush();
    expect(order()).toEqual(['workspaces', 'new', 'reviews', 'files', 'activity', 'git']);
  });

  it('leaves the page order when nothing was saved', async () => {
    makeSectionsReorderable();
    await flush();
    expect(sectionsInOrder()).toEqual(['activity', 'git', 'files', 'reviews']);
  });
});

describe('dragging a header', () => {
  beforeEach(async () => {
    makeSectionsReorderable();
    await flush();
  });

  it('drops a section after the one it is over when over its lower half, and remembers the order', () => {
    dragOnto('activity', 'files', 260);
    expect(sectionsInOrder()).toEqual(['git', 'files', 'activity', 'reviews']);
    expect(fake.storage.local.sectionOrder).toEqual(['git', 'files', 'activity', 'reviews']);
  });

  it('drops a section before the one it is over when over its upper half', () => {
    dragOnto('reviews', 'git', 110);
    expect(sectionsInOrder()).toEqual(['activity', 'reviews', 'git', 'files']);
  });

  it('shows where it would land while over another section, and clears it on leaving', () => {
    header('activity')
      .querySelector('span')!
      .dispatchEvent(new Event('pointerdown', { bubbles: true }));
    drag('dragstart', section('activity'));
    expect(section('activity').classList.contains('dragging')).toBe(true);
    drag('dragover', section('files'), 210);
    expect(section('files').classList.contains('drop-before')).toBe(true);
    drag('dragover', section('files'), 290);
    expect(section('files').classList.contains('drop-after')).toBe(true);
    drag('dragleave', section('files'));
    expect(section('files').className).toBe('section');
    drag('dragend', section('activity'));
    expect(section('activity').classList.contains('dragging')).toBe(false);
    expect(section('activity').draggable).toBe(false);
  });

  it('does not start from a button in the header, so its buttons still click', () => {
    section('git')
      .querySelector('button')!
      .dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(section('git').draggable).toBe(false);
    header('git')
      .querySelector('span')!
      .dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(section('git').draggable).toBe(true);
  });

  it('ignores a drag that did not start from a header, such as text from a filter box', () => {
    drag('dragstart', section('activity'));
    drag('dragover', section('files'), 260);
    drag('drop', section('files'), 260);
    expect(sectionsInOrder()).toEqual(['activity', 'git', 'files', 'reviews']);
    expect(fake.storage.local.sectionOrder).toBeUndefined();
  });
});

describe('the keyboard', () => {
  beforeEach(async () => {
    makeSectionsReorderable();
    await flush();
  });

  it('moves a section one place with Alt+↑ and Alt+↓, and not past either end', () => {
    altKey('files', 'ArrowUp');
    expect(sectionsInOrder()).toEqual(['activity', 'files', 'git', 'reviews']);
    altKey('files', 'ArrowDown');
    altKey('files', 'ArrowDown');
    expect(sectionsInOrder()).toEqual(['activity', 'git', 'reviews', 'files']);
    altKey('files', 'ArrowDown');
    altKey('activity', 'ArrowUp');
    expect(sectionsInOrder()).toEqual(['activity', 'git', 'reviews', 'files']);
    expect(fake.storage.local.sectionOrder).toEqual(['activity', 'git', 'reviews', 'files']);
  });

  it('works from anywhere in the section but a text box, where Alt and an arrow move the caret', () => {
    section('files')
      .querySelector('input')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }));
    expect(sectionsInOrder()).toEqual(['activity', 'git', 'files', 'reviews']);
  });

  it('leaves the arrow keys alone without Alt', () => {
    section('files')
      .querySelector('button')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(sectionsInOrder()).toEqual(['activity', 'git', 'files', 'reviews']);
  });
});
