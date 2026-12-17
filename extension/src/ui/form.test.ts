// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { button, checkbox, field, textInput } from './form';

describe('form builders', () => {
  it('makes a plain button that runs its action, a Settings button unless told otherwise', () => {
    const run = vi.fn();
    const node = button('Save', run);
    expect([node.type, node.className, node.textContent]).toEqual(['button', 'settings-btn', 'Save']);
    node.click();
    expect(run).toHaveBeenCalledOnce();
    expect(button('↑', run, 'settings-btn icon-btn-text').className).toBe('settings-btn icon-btn-text');
  });

  it('puts a control under its label, with a hint only when given one', () => {
    const input = document.createElement('input');
    const withHint = field('Folder', input, 'Where it starts.');
    expect([...withHint.children].map((child) => child.className || child.tagName)).toEqual(['config-label', 'INPUT', 'config-hint']);
    expect(withHint.textContent).toBe('FolderWhere it starts.');
    expect(field('Name', document.createElement('input')).querySelector('.config-hint')).toBeNull();
  });

  it('makes a text box that reports what is typed, without spellcheck or autocomplete', () => {
    const typed: string[] = [];
    const input = textInput('acme/app', 'a repo', (value) => typed.push(value));
    expect([input.type, input.value, input.placeholder, input.spellcheck, input.autocomplete]).toEqual(['text', 'acme/app', 'a repo', false, 'off']);
    input.value = 'acme/web';
    input.dispatchEvent(new Event('input'));
    expect(typed).toEqual(['acme/web']);
  });

  it('makes a labelled checkbox that reports each change', () => {
    const changes: boolean[] = [];
    const wrap = checkbox('Wait for me', true, (checked) => changes.push(checked));
    const input = wrap.querySelector('input')!;
    expect([wrap.className, wrap.textContent, input.checked]).toEqual(['loops-check', 'Wait for me', true]);
    input.checked = false;
    input.dispatchEvent(new Event('change'));
    expect(changes).toEqual([false]);
  });
});
