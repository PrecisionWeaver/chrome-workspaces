// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installChrome } from '../../testing/chrome-mock';
import { loadPanelHtml } from '../../testing/fixtures';
import { createDiffResizer } from './diff-resizer';

let fake: ReturnType<typeof installChrome>;
let handle: HTMLElement;
let layout: HTMLElement;
let captured: number | null;

const width = () => layout.style.getPropertyValue('--diff-files-width');
/** happy-dom has no pointer events; the handle gets just enough of the capture API for the resizer to drive. */
const pointer = (type: string, clientX: number) => {
  const event = new Event(type, { bubbles: true }) as Event & { pointerId: number; clientX: number };
  event.pointerId = 1;
  event.clientX = clientX;
  handle.dispatchEvent(event);
};

beforeEach(() => {
  fake = installChrome();
  loadPanelHtml();
  handle = document.getElementById('diff-files-resizer')!;
  layout = document.getElementById('diff-layout')!;
  // The layout sits 20px in from the panel's edge.
  layout.getBoundingClientRect = () => ({ left: 20 }) as DOMRect;
  captured = null;
  handle.setPointerCapture = (id: number) => void (captured = id);
  handle.releasePointerCapture = () => void (captured = null);
  handle.hasPointerCapture = (id: number) => captured === id;
});
afterEach(() => vi.unstubAllGlobals());

describe('setWidth', () => {
  it('sets the column’s width on the layout, rounded and kept within its limits', () => {
    const resizer = createDiffResizer(handle, layout);
    expect(resizer.setWidth(300.4)).toBe(300);
    expect(width()).toBe('300px');
    expect(resizer.setWidth(10)).toBe(160);
    expect(resizer.setWidth(9999)).toBe(480);
  });

  it('restores the width saved last time', async () => {
    fake.storage.local.diffFilesWidth = 320;
    createDiffResizer(handle, layout);
    await vi.waitFor(() => expect(width()).toBe('320px'));
  });
});

describe('dragging the handle', () => {
  it('follows the pointer, measured from the layout’s edge, only while it is held down', () => {
    createDiffResizer(handle, layout);
    pointer('pointermove', 300);
    expect(width()).toBe('');
    pointer('pointerdown', 0);
    expect(handle.classList.contains('dragging')).toBe(true);
    pointer('pointermove', 300);
    expect(width()).toBe('280px');
  });

  it('remembers the width where the pointer is let go, within limits', async () => {
    createDiffResizer(handle, layout);
    pointer('pointerdown', 0);
    pointer('pointerup', 900);
    expect(handle.classList.contains('dragging')).toBe(false);
    expect(captured).toBeNull();
    expect(width()).toBe('480px');
    await vi.waitFor(() => expect(fake.storage.local.diffFilesWidth).toBe(480));
    pointer('pointermove', 200);
    expect(width()).toBe('480px');
  });

  it('goes back to the default on a double-click, and remembers that too', async () => {
    const resizer = createDiffResizer(handle, layout);
    resizer.setWidth(400);
    handle.dispatchEvent(new Event('dblclick', { bubbles: true }));
    expect(width()).toBe('240px');
    await vi.waitFor(() => expect(fake.storage.local.diffFilesWidth).toBe(240));
  });
});
