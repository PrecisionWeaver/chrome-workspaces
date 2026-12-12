const MIN_WIDTH = 160;
const MAX_WIDTH = 480;
export const DEFAULT_FILES_WIDTH = 240;

export interface DiffResizer {
  /** Sets the file column's width, kept within its limits, and returns the width used. */
  setWidth(width: number): number;
}

/**
 * The drag handle between the diff view's file column and the diff. The width is set on the layout as
 * `--diff-files-width`, remembered across sessions, and a double-click puts it back to the default.
 */
export function createDiffResizer(handle: HTMLElement, layout: HTMLElement): DiffResizer {
  const setWidth = (width: number): number => {
    const clamped = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(width)));
    layout.style.setProperty('--diff-files-width', `${clamped}px`);
    return clamped;
  };
  const save = (width: number): void => void chrome.storage.local.set({ diffFilesWidth: width });
  // The column starts at the layout's left edge, so the pointer's distance from it is the width.
  const widthAt = (clientX: number): number => clientX - layout.getBoundingClientRect().left;

  handle.addEventListener('pointerdown', (event) => {
    handle.setPointerCapture(event.pointerId);
    handle.classList.add('dragging');
  });
  handle.addEventListener('pointermove', (event) => {
    if (handle.hasPointerCapture(event.pointerId)) setWidth(widthAt(event.clientX));
  });
  handle.addEventListener('pointerup', (event) => {
    handle.releasePointerCapture(event.pointerId);
    handle.classList.remove('dragging');
    save(setWidth(widthAt(event.clientX)));
  });
  handle.addEventListener('dblclick', () => save(setWidth(DEFAULT_FILES_WIDTH)));

  void chrome.storage.local.get('diffFilesWidth').then(({ diffFilesWidth }) => {
    if (typeof diffFilesWidth === 'number') setWidth(diffFilesWidth);
  });
  return { setWidth };
}
