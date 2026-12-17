import { el } from './dom';

/** A button that runs `run` on a click; a Settings button unless given another class. */
export function button(label: string, run: () => void, className = 'settings-btn'): HTMLButtonElement {
  const node = el('button', label, className);
  node.type = 'button';
  node.addEventListener('click', run);
  return node;
}

/** A control under its label, with a hint below it when there is one. */
export function field(label: string, control: HTMLElement, hint = ''): HTMLLabelElement {
  const wrap = el('label', '', 'config-field');
  wrap.append(el('span', label, 'config-label'), control);
  if (hint) wrap.append(el('span', hint, 'config-hint'));
  return wrap;
}

/** A one-line text box that reports each change; no spellcheck or autocomplete, since what is typed is names and paths. */
export function textInput(value: string, placeholder: string, onInput: (value: string) => void): HTMLInputElement {
  const input = el('input');
  input.type = 'text';
  input.value = value;
  input.placeholder = placeholder;
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.addEventListener('input', () => onInput(input.value));
  return input;
}

/** A checkbox with its label beside it. */
export function checkbox(label: string, checked: boolean, onChange: (checked: boolean) => void): HTMLLabelElement {
  const input = el('input');
  input.type = 'checkbox';
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  const wrap = el('label', '', 'loops-check');
  wrap.append(input, el('span', label));
  return wrap;
}
